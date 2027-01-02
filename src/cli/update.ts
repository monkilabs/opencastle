import { isAbsolute, resolve, relative, join, dirname } from 'node:path'
import { existsSync, lstatSync, rmSync } from 'node:fs'
import { readFile, mkdir, writeFile, unlink, copyFile, readdir, rmdir } from 'node:fs/promises'
import { readManifest, writeManifest, manifestMeaning, notSetUpHere } from './manifest.js'
import { multiselect, confirm, closePrompts, stdinIsExhausted, c } from './prompt.js'
import { isLegacyStack, migrateStackConfig, IDE_LABELS } from './types.js'
import { TECH_PLUGINS, TEAM_PLUGINS } from '../orchestrator/plugins/index.js'
import { IDE_ADAPTERS, VALID_IDES } from './adapters/index.js'
import { getOrchestratorRoot } from './copy.js'
import {
  updateSkillMatrixFile,
  resolveStack,
  getCustomizationsTransform,
  isEnvVarSatisfied, isPreselected, envFileTextFor, getIncludedMcpServers } from './stack-config.js'
import { rebuildMcpConfig, getMcpConfigRelPath, retireLegacyMcpConfig, LEGACY_MCP_CONFIGS } from './mcp.js'
import { updateGitignore, LOCAL_DIRS } from './gitignore.js'
import { resolveManagedPaths, REQUIRED_CUSTOMIZATIONS } from './managed-paths.js'
import { offLimits } from './drop-targets.js'
import { detectRepoInfo, mergeStackIntoRepoInfo, buildDetectedToolsSet } from './detect.js'
import type { CliContext, IdeChoice, TechTool, TeamTool, StackConfig } from './types.js'
import { UnreadableConfigError } from './types.js'
import { noteUnreadable, whyLeftAlone } from './unreadable-report.js'
import {
  resolveSources,
  materialize,
  hasErrors,
  usesTeamSources,
  formatIssues,
  requiredEnvVars,
  PROJECT_IDES_NOTE,
  type ResolvedSources,
} from './layers.js'
import type { TeamIssue } from './team-config.js'
import { buildCheckReport, type Drift } from './sync-check.js'
import { buildLock, writeLock, readLock, LOCK_REL, priorTeam, priorIntegrations } from './lock.js'
import { adoptForeignSkills, foreignSkills, skillFolders, adoptForeignAgents, foreignAgents, agentFolders } from './foreign-skills.js'
import { parseVersion, compareVersions } from './version-range.js'
import { COMMAND_NAMESPACE } from './command-namespace.js'
import { parseMcpConfigText } from './mcp-file.js'
import { lessonsRuleOverflow, lessonsRuleOverflowNotice, writeLessonRules } from './lessons-rules.js'
import { memoryHooksDrift } from './memory-hooks.js'
import { syncLessons, LESSONS_DIR, LESSONS_INDEX } from './lessons.js'

/** The config that replaced a legacy one, for the sentence that reports it. */
function configBesideLegacy(rel: string, ides: string[]): string {
  const ide = ides.find((i) => LEGACY_MCP_CONFIGS[i as IdeChoice] === rel)
  return ide ? getMcpConfigRelPath(ide as IdeChoice) : 'the assistant\'s own config'
}

/**
 * Said on every sync while it holds, up to date or not: the hook that writes
 * most lessons runs when a session ends, and what it prints reaches nobody.
 */
function reportLessonsRuleOverflow(projectRoot: string, ides: readonly string[]): void {
  const overflow = lessonsRuleOverflow(projectRoot, ides)
  if (!overflow) return
  const notice = lessonsRuleOverflowNotice(overflow)
  console.log(`  ${c.yellow('!')} ${notice.detail}`)
  console.log(`     ${c.dim(notice.fix)}`)
}

/** Print what is wrong with the team's sources, and that nothing was written. */
function reportTeamIssues(resolved: ResolvedSources): void {
  const errors = resolved.issues.filter((i) => i.level === 'error')
  console.error(
    `\n  ${c.red('✗')} The team's sources have ${errors.length} problem(s); nothing was compiled.\n`,
  )
  for (const line of formatIssues(errors)) console.error(`    ${line.startsWith('  ') ? c.dim(line) : line}`)
  console.error('')
}

const UPDATE_HELP = `
  npx opencastle update [options]

  Update framework files to the latest version while preserving
  your customizations in the .opencastle/ directory.

  Options:
    --dry-run         Preview what would be changed without writing files
    --force           Force update even if versions match
    --allow-downgrade Recompile with this OpenCastle, or an installed baseline,
                      even though a newer one compiled the project
    --reconfigure     Choose the tech and team tools again (the assistants
                      are chosen by opencastle init)
    --help, -h        Show this help
`

/**
 * Add back the `.opencastle/` files a working install cannot do without.
 *
 * Deliberately narrow. The first attempt restored every template and then ran
 * `bootstrapCustomizations` over the real project to prune the ones it did not
 * need — and bootstrap, written to run exactly once, renamed and deleted on
 * every sync, eating the user's own writing in the directory the drift checker
 * calls theirs. The second attempt moved that to a scratch copy, which was safe
 * but could not reproduce `init`'s pruning, so it handed back the seven
 * templates `init` had just removed.
 *
 * Templates are `init`'s business. What `sync` owes is the handful of files the
 * tool itself requires — the agent registry and the skill matrix, which a
 * pre-0.36 install never had, and whose absence made `doctor` fail while
 * prescribing this very command. Nothing that exists is touched.
 */
async function restoreMissingCustomizations(
  pkgRoot: string,
  projectRoot: string,
  stack: StackConfig,
  ides: string[],
): Promise<void> {
  const src = resolve(getOrchestratorRoot(pkgRoot), 'customizations')
  if (!existsSync(src)) return

  const transform = getCustomizationsTransform(stack)
  const restored: string[] = []
  for (const rel of REQUIRED_CUSTOMIZATIONS.map((r) => join(...r.split('/')))) {
    const from = resolve(src, rel)
    const to = resolve(projectRoot, '.opencastle', rel)
    if (!existsSync(from) || existsSync(to)) continue
    await mkdir(dirname(to), { recursive: true })
    const body = await readFile(from, 'utf8')
    const out = transform ? await transform(body, from) : body
    // A transform returning null means "do not install this file".
    if (out === null) continue
    await writeFile(to, out)
    restored.push(rel)
  }

  if (restored.length > 0) {
    console.log(`  ${c.green('+')} Restored ${restored.length} missing customization file(s)`)
    for (const ide of ides) await updateSkillMatrixFile(projectRoot, ide, stack)
  }
}

/** Each file a run is about to change, add or remove, by name: a count said nothing about whose they are. */
function describeDifferences(drift: readonly Drift[], most: number): string[] {
  const files = drift.filter((d) => !d.origin || d.origin === 'memory')
  const groups: Array<[string, string, Drift[]]> = [
    [c.yellow('~'), 'Changes, with any edit made in them lost', files.filter((d) => d.kind === 'changed' || d.kind === 'outdated')],
    [c.green('+'), 'Adds', files.filter((d) => d.kind === 'missing')],
    [c.red('-'), 'Removes', files.filter((d) => d.kind === 'extra')],
  ]
  return groups.flatMap(([sign, title, of]) => {
    const paths = [...new Set(of.map((d) => d.path))]
    if (paths.length === 0) return []
    return ['', `  ${title}:`, ...paths.slice(0, most).map((p) => `    ${sign} ${p}`), ...(paths.length > most ? [`    ${c.dim(`… and ${paths.length - most} more`)}`] : [])]
  })
}

export default async function update({
  pkgRoot,
  args,
}: CliContext): Promise<void> {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(UPDATE_HELP)
    return
  }

  const projectRoot = process.cwd()
  const manifest = await readManifest(projectRoot)
  if (!manifest) {
    console.error(
      `  ${c.red('✗')} ${notSetUpHere(projectRoot)}`
    )
    process.exit(1)
  }

  // Determine list of IDEs to update (support legacy single-IDE manifests)
  const recordedIdes = manifest.ides?.length ? manifest.ides : [manifest.ide]
  const invalidIdes = recordedIdes.filter((id) => !VALID_IDES.includes(id))
  // Skipped, not fatal. `sync --check` already filters these, so refusing to run
  // here meant the same manifest passed the check and could not be synced — and
  // an id we no longer recognise is a reason to compile the other six targets,
  // not to compile none of them.
  if (invalidIdes.length > 0) {
    console.log(
      `  ${c.yellow('!')} Skipping unknown target(s) "${invalidIdes.join(', ')}" from the manifest.`,
    )
  }
  const ides = recordedIdes.filter((id): id is string => Boolean(id) && VALID_IDES.includes(id))
  if (ides.length === 0) {
    console.error(
      `  ${c.red('✗')} No known targets in the manifest. Valid: ${VALID_IDES.join(', ')}`,
    )
    process.exit(1)
  }

  // Migrate legacy stack config if needed
  if (manifest.stack && isLegacyStack(manifest.stack)) {
    manifest.stack = migrateStackConfig(manifest.stack, manifest.ide)
    manifest.stack.ides = ides as IdeChoice[]
  }

  const pkg = JSON.parse(
    await readFile(resolve(pkgRoot, 'package.json'), 'utf8')
  ) as { version: string }

  // An older OpenCastle than the one that compiled the project would replace
  // newer output with older, and the next teammate's sync would put it back —
  // a pull request war nobody chose. Refused unless asked for by name: not by
  // `--force`, which the tool's own remedies prescribe for other reasons, and
  // which a teammate on an old CLI would otherwise run into a downgrade.
  {
    const mine = parseVersion(pkg.version)
    const theirs = parseVersion(manifest.version)
    if (mine && theirs && compareVersions(mine, theirs) < 0) {
      if (!args.includes('--allow-downgrade')) {
        console.error(
          `\n  ${c.red('✗')} This project was compiled by OpenCastle ${manifest.version}; this is ${pkg.version}.`,
        )
        console.error(`    ${c.dim('Syncing would replace newer generated files with older ones. Run the project\'s version —')}`)
        console.error(`    ${c.dim(`npx opencastle@${manifest.version} sync, or add it to devDependencies so everyone runs one —`)}`)
        console.error(`    ${c.dim('or pass --allow-downgrade to go back to this version on purpose.')}\n`)
        process.exit(1)
      }
      console.log(`  ${c.yellow('!')} Downgrading this project from OpenCastle ${manifest.version} to ${pkg.version}, as asked.`)
    }
  }

  // It moves files, so it comes after the refusals above: in a folder that
  // OpenCastle was never set up in, it emptied `.claude/customizations/` and
  // only then said so. `--dry-run` promises that no file was written. And it
  // comes before the team's sources are read, which it moves to `.opencastle/`.
  const isDryRun = args.includes('--dry-run') || args.includes('--dryRun')
  if (!isDryRun) await migrateCustomizationsDir(projectRoot)

  // Agent files kept as the team's below: the compile writes each under its
  // `.agent.md` name, so the sweep removes the original, already copied.
  const adoptedAgents = new Set<string>()
  /** What this run copied into `.opencastle/` before it asked, to take back when the answer is no. */
  const adoptedCopies: string[] = []
  // `ides` in the project's own config, which nothing reads. Printed with the
  // team's notes when this compiles, and on its own when nothing changed, or a
  // run that finds everything current never mentions it.
  let idesNote: TeamIssue | undefined
  // The team's sources, checked before anything is written. A baseline that is
  // not installed or a server the policy forbids is a compile error: better no
  // output than output that quietly leaves the team's standard out.
  {
    const early = resolveSources({
      pkgRoot,
      projectRoot,
      stack: resolveStack({ ...manifest, ides }),
      repoInfo: manifest.repoInfo,
    })
    if (hasErrors(early)) {
      reportTeamIssues(early)
      process.exit(1)
    }
    idesNote = early.issues.find((i) => i.message === PROJECT_IDES_NOTE)
    // A baseline older than the one the lock records is a node_modules from
    // before the bump, and compiling would quietly take the repository back to
    // it: the next commit downgrades the team's standard with nobody choosing
    // to. The guard above covers OpenCastle's own version only.
    const locked = readLock(projectRoot)?.layers ?? []
    for (const layer of early.layers) {
      if (layer.kind !== 'baseline' || !layer.version) continue
      const was = locked.find((l) => l.id === layer.id)?.version
      const now = parseVersion(layer.version)
      const then = was ? parseVersion(was) : null
      if (!now || !then || compareVersions(now, then) >= 0) continue
      if (args.includes('--allow-downgrade')) {
        console.log(`  ${c.yellow('!')} Downgrading ${layer.id} from ${was} to ${layer.version}, as asked.`)
        continue
      }
      console.error(`\n  ${c.red('✗')} ${layer.id} ${layer.version} is installed here; this project was compiled with ${was}.`)
      console.error(`    ${c.dim('Syncing would take the whole repository back to the older baseline. Install the dependencies again —')}`)
      console.error(`    ${c.dim('npm install, or your package manager\'s — or pass --allow-downgrade to go back on purpose.')}\n`)
      process.exit(1)
    }

    // Skills another tool wrote into a folder this compiles: made the team's
    // before anything is compiled, so this sync writes them for every assistant
    // instead of sweeping them (foreign-skills.ts).
    const framework = (await resolveManagedPaths({ ...manifest, ides })).framework
    const foreign = foreignSkills(projectRoot, skillFolders(framework), new Set(early.items.keys()))
    if (foreign.length > 0) {
      const dry = args.includes('--dry-run') || args.includes('--dryRun')
      if (!dry) {
        adoptForeignSkills(projectRoot, foreign)
        for (const s of foreign) adoptedCopies.push(resolve(projectRoot, '.opencastle', 'skills', s.name))
      }
      console.log(
        `  ${c.green('✓')} ${dry || !args.includes('--yes') ? 'Will keep' : 'Kept'} ${foreign.length} skill(s) another tool added, ` +
          `in .opencastle/skills/, so every assistant gets ${foreign.length === 1 ? 'it' : 'them'}:`,
      )
      for (const s of foreign) console.log(`     ${c.dim(`${s.from} → .opencastle/skills/${s.name}`)}`)
    }
    // Agents the same way: a subagent made with the assistant's own command
    // was deleted by the sweep below, with no copy anywhere.
    const agents = foreignAgents(projectRoot, agentFolders(framework), new Set(early.items.keys()))
    if (agents.length > 0) {
      const dry = args.includes('--dry-run') || args.includes('--dryRun')
      if (!dry) {
        adoptForeignAgents(projectRoot, agents)
        for (const a of agents) adoptedCopies.push(resolve(projectRoot, '.opencastle', 'agents', `${a.name}.agent.md`))
      }
      for (const a of agents) adoptedAgents.add(a.from)
      console.log(
        `  ${c.green('✓')} ${dry || !args.includes('--yes') ? 'Will keep' : 'Kept'} ${agents.length} agent(s) another tool added, ` +
          `in .opencastle/agents/, so every assistant gets ${agents.length === 1 ? 'it' : 'them'}:`,
      )
      for (const a of agents) console.log(`     ${c.dim(`${a.from} → .opencastle/agents/${a.name}.agent.md`)}`)
    }
  }

  // ── Recreate the local-only directories ─────────────────────────
  // Deliberately gitignored, so a fresh clone has none of them, and only `init`
  // used to create them: `doctor` failed on every clone and told the user to run
  // `sync`, which did not fix it. Done before the up-to-date short-circuit,
  // because a clean clone is precisely the case that short-circuits.
  if (!args.includes('--dry-run') && !args.includes('--dryRun')) {
    for (const dir of LOCAL_DIRS) {
      await mkdir(resolve(projectRoot, dir), { recursive: true })
    }
  }

  const dryRun = args.includes('--dry-run') || args.includes('--dryRun')
  const forceFlag = args.includes('--force')
  const reconfigureFlag = args.includes('--reconfigure')

  const isVersionBump = manifest.version !== pkg.version
  let wantsReconfigure = reconfigureFlag

  // Whether to recompile is a question about content, not about version numbers.
  // Sources change without a release — someone edits a skill, or edits a
  // generated file by hand — and gating on version equality meant `sync --check`
  // could report drift while `sync` insisted everything was up to date. Compare
  // against a fresh compile instead; recompiling is idempotent and cheap.
  // MCP entries only a person can fix. They do not make `sync` recompile, but
  // saying everything matches over them, while `sync --check` fails on them,
  // told the user the opposite of the check.
  let forAPerson = 0
  /** What differs from a fresh compile, for the plan below. Undefined when the comparison failed. */
  let differs: Drift[] | undefined
  const needsSync = await (async () => {
    try {
      differs = (await buildCheckReport(pkgRoot, projectRoot)).drift
    } catch {
      // Named or not, the work gets done; the errors below say what is wrong.
    }
    if (manifest.version !== pkg.version || forceFlag || reconfigureFlag) return true
    // A generated config that will not parse is work outstanding, and the drift
    // checker cannot see it: MCP configs are `customizable` paths, so they are
    // never compared. Without this the short-circuit fired, `sync` printed
    // "Everything matches its sources", `doctor` and `sync --check` agreed, and
    // the file stayed broken — while the message `init` prints about it says to
    // run `sync`. Only `--force` did anything, which is why every harness arm
    // that passed `--force` was green.
    for (const ide of ides) {
      const rel = getMcpConfigRelPath(ide as IdeChoice)
      const abs = resolve(projectRoot, rel)
      if (!existsSync(abs)) continue
      try {
        parseMcpConfigText(await readFile(abs, 'utf8'), rel)
      } catch {
        return true
      }
    }
    // A co-owned file in a state worth reporting is work outstanding too.
    // `needsSync` was purely a content-drift question, so every warning that
    // lives in the merge result — stale half, torn, damaged — was emitted by
    // the sync that first met it and never again: the second run printed
    // "Everything matches its sources" over the same file.
    try {
      const { resolveManagedPaths } = await import('./managed-paths.js')
      const { diagnoseManagedFile, carriesLegacyBody, stripManagedBlock } =
        await import('./managed-block.js')
      for (const rel of (await resolveManagedPaths(manifest)).merged) {
        const abs = resolve(projectRoot, rel)
        if (!existsSync(abs)) continue
        const text = await readFile(abs, 'utf8')
        if (diagnoseManagedFile(text).state !== 'clean') return true
        if (carriesLegacyBody(stripManagedBlock(text))) return true
      }
    } catch {
      return true
    }
    // The drift report also counts an MCP server entry still exactly as an
    // earlier release wrote it, whose default has since changed. `doctor`
    // prescribes this command for those — a package missing from npm, a remote
    // server Claude Code cannot load — so the short-circuit must see them.
    // If the comparison itself failed, err towards doing the work.
    if (!differs) return true
    forAPerson = differs.filter((d) => d.origin === 'mcp' && d.kind === 'unreducible').length
    // Not a broken MCP server only a person can fix: recompiling cannot clear
    // it, and doing so on every run rewrote the committed manifest for nothing.
    return differs.some((d) => !(d.origin === 'mcp' && d.kind === 'unreducible'))
  })()

  const assumeYes = args.includes('--yes')

  // Before the short-circuit, not after. `.opencastle/` is a customizable path,
  // so a missing skill matrix is not drift and `needsSync` is false — which left
  // `doctor` failing, prescribing this command, and this command reporting
  // health while doing nothing. `--force` fixed it, which is a flag the
  // diagnosis never named. The LOCAL_DIRS loop above was hoisted for exactly
  // this reason; these belong beside it.
  if (!dryRun) {
    const stackNow = resolveStack({ ...manifest, ides })
    await restoreMissingCustomizations(pkgRoot, projectRoot, stackNow, ides)
    const gitignoreOutcome = await updateGitignore(projectRoot)
    if (gitignoreOutcome !== 'unchanged') {
      console.log(`  ${c.green('✓')} Updated .gitignore ${c.dim('(generated config is committed)')}`)
    }
    // A collapse here removes ignore rules, and a rule silently dropped is a
    // secret committed. It used to happen with no backup and no output at all.
    if (gitignoreOutcome === 'repaired') {
      console.log(
        `  ${c.yellow('!')} Rewrote .gitignore's OpenCastle block and removed lines that were ` +
          `inside it; .gitignore.opencastle-backup holds what was there before.`,
      )
    }
  }

  if (!needsSync && !dryRun) {
    console.log(`  ${c.green('✓')} Everything matches its sources (v${pkg.version}).`)
    reportLessonsRuleOverflow(projectRoot, ides)
    if (idesNote) {
      for (const line of formatIssues([idesNote])) console.log(`  ${c.yellow(line)}`)
    }
    if (forAPerson > 0) {
      console.log(
        `  ${c.yellow('!')} ${forAPerson} MCP server entr${forAPerson === 1 ? 'y needs' : 'ies need'} fixing by hand, ` +
          `which sync cannot do — ${c.cyan('npx opencastle doctor')} names ${forAPerson === 1 ? 'it' : 'them'}.`,
      )
    }
    // `--yes` means "do not ask me anything". This one slipped the guard, so a CI
    // runner holding stdin open would block here on an up-to-date project, and
    // `add`, which routes through sync, asked twice for one instruction.
    // Nobody to ask: a CI job, or input that is not a terminal. The question
    // was printed anyway and answered with its default, a line of noise in
    // every log.
    if (assumeYes || !process.stdin.isTTY || (process.env.CI && process.env.CI !== 'false')) {
      closePrompts()
      return
    }
    wantsReconfigure = await confirm(
      'Would you like to change your stack selections?',
      false
    )
    if (!wantsReconfigure) {
      closePrompts()
      return
    }
  }

  // ── Detect repo info ────────────────────────────────────────────
  const repoInfo = await detectRepoInfo(projectRoot)

  // ── Reconfigure stack if requested ──────────────────────────────
  const oldStack = manifest.stack
  // Resolved, never undefined: the adapters read `undefined` as "include every
  // plugin", which is not what a manifest with no stack means, and is not what
  // the drift checker assumes either.
  let newStack: StackConfig = resolveStack({ ...manifest, ides })
  let stackChanged = false
  let addedTools: string[] = []
  let removedTools: string[] = []

  if (wantsReconfigure) {
    const detectedTools = buildDetectedToolsSet(repoInfo)

    const currentTech = new Set(oldStack?.techTools ?? [])
    const currentTeam = new Set(oldStack?.teamTools ?? [])

    console.log(`\n  ${c.bold('── Tech Tools ────────────────────────────────')}`)
    const techTools = await multiselect(
      'Which tools does your project use?',
      TECH_PLUGINS.map((p) => ({
        label: p.label,
        hint: p.hint,
        value: p.id,
        selected: oldStack
          ? currentTech.has(p.id as TechTool)
          : isPreselected(p, repoInfo) || detectedTools.has(p.id),
      }))
    )

    console.log(`  ${c.bold('── Team Tools ────────────────────────────────')}`)
    const teamTools = await multiselect(
      'Which team tools do you use?',
      TEAM_PLUGINS.map((p) => ({
        label: p.label,
        hint: p.hint,
        value: p.id,
        selected: oldStack
          ? currentTeam.has(p.id as TeamTool)
          : isPreselected(p, repoInfo) || detectedTools.has(p.id),
      }))
    )

    newStack = {
      ides: ides as IdeChoice[],
      techTools: techTools as TechTool[],
      teamTools: teamTools as TeamTool[],
    }

    // Compute diff
    const newTechSet = new Set(techTools)
    const newTeamSet = new Set(teamTools)
    const techChanged = !sameSet(currentTech as Set<string>, newTechSet)
    const teamChanged = !sameSet(currentTeam as Set<string>, newTeamSet)
    stackChanged = techChanged || teamChanged

    if (stackChanged) {
      const oldAll: string[] = [
        ...(oldStack?.techTools ?? []),
        ...(oldStack?.teamTools ?? []),
      ]
      const newAll: string[] = [...techTools, ...teamTools]
      addedTools = newAll.filter((t) => !oldAll.includes(t))
      removedTools = oldAll.filter((t) => !newAll.includes(t))
    }
  }

  // Nothing to do?
  if (!needsSync && !stackChanged) {
    console.log(`  No changes to apply.`)
    closePrompts()
    return
  }

  // ── Summary ─────────────────────────────────────────────────────
  const ideNames = ides
    .map((id) => IDE_LABELS[id as IdeChoice] ?? id)
    .join(', ')

  if (isVersionBump) {
    console.log(
      `\n  🏰 ${c.bold('OpenCastle')} ${dryRun ? 'dry-run' : 'sync'}: ${c.dim(`v${manifest.version}`)} → ${c.green(`v${pkg.version}`)}\n`
    )
  } else {
    console.log(
      `\n  🏰 ${c.bold('OpenCastle')} ${dryRun ? 'dry-run' : 'sync'} ${c.dim(`v${pkg.version}`)}\n`
    )
  }

  console.log(`  IDEs: ${c.cyan(ideNames)}`)

  if (stackChanged) {
    if (addedTools.length > 0) {
      console.log(`  ${c.green('+')} Adding: ${addedTools.join(', ')}`)
    }
    if (removedTools.length > 0) {
      console.log(`  ${c.red('−')} Removing: ${removedTools.join(', ')}`)
    }
  } else if (newStack) {
    if (newStack.techTools.length > 0) {
      console.log(`  Tech: ${c.green(newStack.techTools.join(', '))}`)
    }
    if (newStack.teamTools.length > 0) {
      console.log(`  Team: ${c.green(newStack.teamTools.join(', '))}`)
    }
  }

  if (needsSync) {
    // A statement about ownership, not a prediction about this run: the count
    // printed at the end says what actually changed, and announcing an
    // overwrite before a sync that rewrites nothing read as a contradiction.
    console.log(`  ${c.dim('Framework files are recompiled from source; edits there are replaced.')}`)
    console.log(`  ${c.dim('Customization files will be preserved.')}`)
    for (const line of describeDifferences(differs ?? [], dryRun ? Infinity : 12)) console.log(line)
  }
  console.log()

  // ── Dry run ─────────────────────────────────────────────────────
  if (dryRun) {
    // The resolved classification, not the stored one — a pre-0.36 manifest lists
    // CLAUDE.md under `framework`, so the dry run was previewing the very
    // mislabelling the rest of this command exists to correct.
    const preview = await resolveManagedPaths({ ...manifest, ides })
    console.log(`  ${c.dim('[dry-run]')} Folders and files it compiles into:\n`)
    for (const p of preview.framework) {
      console.log(`    ${c.yellow('↻')} ${p}`)
    }
    // Named here because they are deleted, not updated: commands an earlier
    // release wrote before the `oc:` namespace.
    const legacy: string[] = []
    for (const ide of ides) legacy.push(...((await IDE_ADAPTERS[ide]()).getLegacyOutputs?.(projectRoot) ?? []))
    if (legacy.length > 0) {
      console.log(`\n  ${c.dim('[dry-run]')} Files from before the oc: namespace that would be removed:\n`)
      for (const p of legacy) console.log(`    ${c.red('-')} ${p}`)
    }
    if (preview.merged.length > 0) {
      console.log(`\n  ${c.dim('[dry-run]')} Files where only the managed block changes:\n`)
      for (const p of preview.merged) {
        console.log(`    ${c.yellow('~')} ${p}`)
      }
    }
    console.log(
      `\n  ${c.dim('[dry-run]')} Customization files that would be preserved:\n`
    )
    for (const p of preview.customizable) {
      console.log(`    ${c.green('✓')} ${p}`)
    }
    if (stackChanged) {
      console.log()
      if (addedTools.length > 0) {
        console.log(
          `  ${c.dim('[dry-run]')} Skills to add: ${addedTools.join(', ')}`
        )
      }
      if (removedTools.length > 0) {
        console.log(
          `  ${c.dim('[dry-run]')} Skills to remove: ${removedTools.join(', ')}`
        )
      }
      console.log(`  ${c.dim('[dry-run]')} Skill matrix would be updated`)
      console.log(`  ${c.dim('[dry-run]')} MCP config would be rebuilt`)
    }
    console.log(`\n  ${c.dim('No files were written.')}\n`)
    closePrompts()
    return
  }

  // `opencastle add sentry` already said what to do. Asking again is a keystroke
  // charged for nothing.
  if (!assumeYes) {
    // `refuse`, like `init`'s overwrite question. This one is the mainline
    // question and it defaults to yes, so a script running `sync` with stdin
    // closed proceeded on an answer nobody gave — and the run swept a
    // hand-written file out of a framework directory with no backup. `--yes` is
    // the documented way to say yes without a terminal, and it is unaffected.
    const proceed = await confirm('Proceed?', true, 'refuse')
    if (!proceed) {
      // The copies above were made to compile from. "No" means that nothing
      // changes, so they go again; the originals were never touched.
      for (const copy of adoptedCopies) rmSync(copy, { recursive: true, force: true })
      const noAnswer = stdinIsExhausted()
      console.log(
        noAnswer
          ? '  Aborted — no answer, and this run would overwrite generated files.' +
              '\n  Re-run with --yes to proceed without being asked.'
          : '  Aborted.',
      )
      closePrompts()
      // Non-zero when nobody was there to answer. A person who types "n" chose
      // this outcome and 0 is right; a script with stdin closed did not choose
      // anything, and it got a success code for a sync that never happened —
      // the drift the run was launched to clear still there, and CI none the
      // wiser. The two cases print different sentences and now also differ in
      // the only thing automation reads.
      if (noAnswer) process.exit(1)
      return
    }
  }

  // ── Update each IDE ─────────────────────────────────────────────
  const hooksBefore = memoryHooksDrift(projectRoot, ides, pkg.version)
  // Generated config that exists but will not parse. Filled from two places —
  // the adapters' own scaffold step and the rebuild pass below — and reported
  // once at the end, because the user needs the filename either way.
  const unreadable: string[] = []
  let totalCopied = 0
  let totalCreated = 0
  const adoptedRoots: string[] = []
  const repairedRoots: string[] = []
  const damagedRoots: string[] = []
  const severedRoots: string[] = []
  const staleRoots: string[] = []
  const tornRoots: string[] = []
  const sweptFiles: string[] = []
  // The merged sources — OpenCastle's content, the baselines, the project's
  // own — resolved once more with the final stack, so a reconfigure is honoured.
  const resolved = resolveSources({ pkgRoot, projectRoot, stack: newStack, repoInfo })
  if (hasErrors(resolved)) {
    reportTeamIssues(resolved)
    closePrompts()
    process.exit(1)
  }
  // Deduplicated, and re-sorted by what the adapters declare today — two targets
  // that share AGENTS.md used to record it twice, and a manifest from before
  // root files were co-owned still files them under `framework`.
  const allManagedPaths = await resolveManagedPaths({ ...manifest, ides })
  const teamWritten = new Set<string>()
  const teamRemoved = new Set<string>()
  const upgradedServers = new Set<string>()
  // Which MCP configs exist before this sync writes any, so one it creates is
  // recorded as ours — as `init` records the ones it creates. A target whose
  // config moved (Codex, to `.codex/config.toml`) gets its new file here, and
  // without the record `remove` would strip it and leave an empty file behind.
  const mcpConfigsBefore = new Map(
    ides.map((ide) => {
      const rel = getMcpConfigRelPath(ide as IdeChoice)
      return [rel, existsSync(resolve(projectRoot, rel))] as const
    }),
  )
  const createdConfigs = new Set(manifest.createdConfigs ?? [])
  // The integration servers the last sync gave the project, read before this
  // one writes the lock: the only ones it may take out of an MCP config.
  const given = priorIntegrations(projectRoot)
  // Legacy MCP configs this sync took our servers out of: deleted, or kept for
  // what the user added to them.
  const legacyDeleted: string[] = []
  const legacyKept: string[] = []
  const removedServers = new Set<string>()
  let lockWritten = false
  let lockHeld = false
  const source = materialize(resolved, pkgRoot, ...priorTeam(projectRoot))
  try {
    for (const ide of ides) {
      const adapter = await IDE_ADAPTERS[ide]()
      // `repoInfo` matters here: `scaffoldMcpConfigInto` uses it to decide which
      // servers belong in the config. The parameter was threaded through all
      // three adapters and then not passed from the one place `sync` calls them,
      // so every sync scaffolded MCP as though the repository had been detected
      // as nothing at all — a property enforced everywhere except at the call.
      const results = await adapter.update(pkgRoot, projectRoot, newStack, repoInfo, source)
      totalCopied += results.copied.length
      totalCreated += results.created.length
      adoptedRoots.push(...(results.adopted ?? []))
      repairedRoots.push(...(results.repaired ?? []))
      damagedRoots.push(...(results.damagedRoots ?? []))
      severedRoots.push(...(results.severedRoots ?? []))
      staleRoots.push(...(results.staleRoots ?? []))
      tornRoots.push(...(results.tornRoots ?? []))
      sweptFiles.push(...(results.deleted ?? []))
      for (const key of results.mcpTeamWritten ?? []) teamWritten.add(key)
      for (const key of results.mcpTeamRemoved ?? []) teamRemoved.add(key)
      // The adapters skip a config they cannot parse instead of throwing; the
      // report below is the only place the user learns which file to fix.
      for (const file of results.unreadable ?? []) {
        noteUnreadable(unreadable, file)
      }
    }

    // The skill matrix and the MCP config are compiled output like everything else,
    // so they are regenerated whenever we recompile. Gating them on `stackChanged`
    // — a flag only ever set inside the interactive reconfigure branch — meant
    // `opencastle add supabase` edited the manifest, recompiled, and left the skill
    // matrix and MCP config describing the stack from before the pack was added.
    if (newStack) {
      for (const ide of ides) {
        for (const step of [
          () => updateSkillMatrixFile(projectRoot, ide, newStack),
          async () => {
            const outcome = await rebuildMcpConfig(projectRoot, ide as IdeChoice, newStack, repoInfo, source.mcp, priorIntegrations(projectRoot, getMcpConfigRelPath(ide as IdeChoice)))
            for (const key of outcome.upgraded) upgradedServers.add(key)
            for (const key of outcome.removed) removedServers.add(key)
            for (const key of outcome.teamWritten) teamWritten.add(key)
            for (const key of outcome.teamRemoved) teamRemoved.add(key)
          },
        ]) {
          try {
            await step()
          } catch (err) {
            if (!(err instanceof UnreadableConfigError)) throw err
            noteUnreadable(unreadable, err.reason === 'unparseable' ? err.file : `${err.file}\u0000${err.reason}`)
          }
        }
      }
    }

    // Configs an earlier release wrote where the assistant never reads them.
    // Taken back after the new config is written, so a failure there leaves
    // the servers in at least one place.
    const [priorKeys, priorInputs] = priorTeam(projectRoot)
    for (const ide of ides) {
      const rel = LEGACY_MCP_CONFIGS[ide as IdeChoice]
      if (!rel) continue
      const outcome = await retireLegacyMcpConfig(
        projectRoot,
        ide as IdeChoice,
        createdConfigs.has(rel),
        [...new Set([...Object.keys(source.mcp.servers), ...priorKeys])],
        priorInputs,
        // And the ones this sync just wrote into the config that replaces it.
        given && new Set([...given, ...getIncludedMcpServers(newStack, repoInfo)]),
      )
      if (outcome === 'deleted') {
        legacyDeleted.push(rel)
        createdConfigs.delete(rel)
      } else if (outcome === 'stripped') legacyKept.push(rel)
      else if (outcome === 'unreadable') noteUnreadable(unreadable, rel)
    }

    // What every assistant is now given, for review. Written last, from the
    // same source the targets were compiled from — and not at all while an MCP
    // config could not be read. The lock is how the next sync knows which team
    // servers to take back out; recording a retirement before every config has
    // had the server removed would leave it in the unreadable one for good,
    // with every check green.
    const mcpPaths = new Set(ides.map((i) => getMcpConfigRelPath(i as IdeChoice)))
    lockHeld = unreadable.some((u) => {
      const name = u.split('\u0000')[0]
      return mcpPaths.has((isAbsolute(name) ? relative(projectRoot, name) : name).replace(/\\/g, '/'))
    })
    if (!lockHeld) lockWritten = await writeLock(projectRoot, buildLock(source, { ides, stack: newStack, repoInfo }))
  } finally {
    source.dispose()
  }

  // ── Restore any missing .opencastle/ scaffolding ────────────────
  // Only what is *absent*. The first version of this called `copyDir` and then
  // `bootstrapCustomizations` directly against the project, which was wrong in a
  // way review caught and I had not: bootstrap was written to run once, and its
  // rename and prune steps are unconditional. Restoring `database-config.md`
  // handed bootstrap a template to rename, and the rename overwrote the user's
  // own `supabase-config.md` — on every sync, in the directory the drift checker
  // tells people is theirs.
  //
  // So the scaffolding is built somewhere else and only the missing files are
  // copied in. Nothing that already exists is read, written, renamed, or
  // deleted.

  // ── Rewrite the .gitignore block ────────────────────────────────
  // Not just an init-time concern. Releases before this one ignored every
  // generated path, so an existing install upgrades, keeps CLAUDE.md untracked,
  // and the `sync --check` job the README prescribes reports every generated
  // file as "never generated" on a clean checkout — with a suggested fix that
  // cannot fix it. The population that most needs the new block is the one that
  // never runs `init` again.

  // ── Lessons: one file each, and the index agents read compiled from them ──
  // Not compiled output of any target — agents read `.opencastle/` directly —
  // but compiled all the same, and `sync --check` holds it to its sources.
  const lessons = syncLessons(resolve(projectRoot, '.opencastle'))

  // ── The team's memory ───────────────────────────────────────────
  // Each target's compile wrote the lessons it loads and its memory hook;
  // what changed is the difference from before the targets ran. The lessons
  // rules follow the index just rebuilt above.
  writeLessonRules(projectRoot, ides)
  const hooksAfter = memoryHooksDrift(projectRoot, ides, pkg.version)

  // ── Update manifest ─────────────────────────────────────────────
  const before = manifestMeaning(manifest as unknown as Record<string, unknown>)
  manifest.version = pkg.version
  manifest.ides = ides
  manifest.managedPaths = allManagedPaths
  // After the compile above, which has removed any un-namespaced commands an
  // earlier release left: from here on the old names are free again.
  manifest.commandNamespace = COMMAND_NAMESPACE
  manifest.stack = newStack
  manifest.repoInfo = mergeStackIntoRepoInfo(repoInfo, newStack)
  for (const [rel, existed] of mcpConfigsBefore) {
    if (!existed && existsSync(resolve(projectRoot, rel))) createdConfigs.add(rel)
  }
  if (createdConfigs.size > 0 || manifest.createdConfigs) manifest.createdConfigs = [...createdConfigs]
  if (manifestMeaning(manifest as unknown as Record<string, unknown>) !== before) {
    manifest.updatedAt = new Date().toISOString()
    await writeManifest(projectRoot, manifest)
  }

  // ── Results ─────────────────────────────────────────────────────
  console.log(
    `\n  ${c.green('✓')} Updated ${c.bold(String(totalCopied))} framework files`
  )
  if (totalCreated > 0) {
    console.log(
      `  ${c.green('+')} Created ${c.bold(String(totalCreated))} new files`
    )
  }
  // A root file left alone for being a link out of the project says nothing
  // about the matrix or the MCP config.
  if (newStack && unreadable.every((u) => u.split('\u0000')[1] === 'outside')) {
    console.log(`  ${c.green('✓')} Updated skill matrix`)
    console.log(`  ${c.green('✓')} Rebuilt MCP config`)
  }
  // Said, because it changes a file the user commits: an entry we generated has
  // moved to a new default (a pinned version, a server that exists, a shape the
  // assistant can load), and the diff should not come as a surprise in review.
  if (upgradedServers.size > 0) {
    console.log(
      `  ${c.green('✓')} Moved ${upgradedServers.size} MCP server(s) to the current default: ` +
        [...upgradedServers].sort().join(', '),
    )
  }
  if (removedServers.size > 0) {
    console.log(
      `  ${c.yellow('-')} Removed ${removedServers.size} MCP server(s) this project's stack no longer includes: ` +
        [...removedServers].sort().join(', ') +
        c.dim(' (npx opencastle add <pack> brings one back)'),
    )
  }
  if (teamWritten.size > 0) {
    console.log(`  ${c.green('✓')} Wrote the team's MCP server(s) as defined: ${[...teamWritten].sort().join(', ')}`)
  }
  if (lessons.migrated > 0) {
    console.log(
      `  ${c.green('✓')} Moved ${lessons.migrated} lesson(s) from .opencastle/${LESSONS_INDEX} into .opencastle/${LESSONS_DIR}/, one file each` +
        (lessons.backup ? c.dim(` (the old file is kept as ${lessons.backup})`) : ''),
    )
  } else if (lessons.backup) {
    console.log(`  ${c.green('✓')} Replaced .opencastle/${LESSONS_INDEX} with an index of .opencastle/${LESSONS_DIR}/ ${c.dim(`(the old file is kept as ${lessons.backup})`)}`)
  }
  if (lessons.index === 'updated' && lessons.migrated === 0 && !lessons.backup) {
    console.log(`  ${c.green('✓')} Updated .opencastle/${LESSONS_INDEX} from .opencastle/${LESSONS_DIR}/`)
  }
  for (const before of hooksBefore) {
    if (hooksAfter.some((a) => a.path === before.path)) continue
    console.log(`  ${c.green('✓')} ${before.detail.includes('missing') || before.detail.startsWith('has no') ? 'Added' : 'Updated'} the memory hook in ${before.path}`)
  }
  for (const after of hooksAfter.filter((a) => a.unreadable)) {
    console.log(`  ${c.yellow('!')} ${after.path} is not valid JSON, so the memory hook was not added — fix it and run sync again`)
  }
  for (const problem of lessons.problems) {
    console.log(`  ${c.yellow('!')} Left .opencastle/${problem.split(' ')[0]} out of the lessons index — ${problem.slice(problem.indexOf(' ') + 1)}`)
  }
  reportLessonsRuleOverflow(projectRoot, ides)
  for (const rel of legacyDeleted) {
    console.log(`  ${c.yellow('-')} Removed ${rel}, which its assistant never read ${c.dim(`(its servers are now in ${configBesideLegacy(rel, ides)})`)}`)
  }
  for (const rel of legacyKept) {
    console.log(
      `  ${c.yellow('!')} Took OpenCastle's servers out of ${rel}, which its assistant never read. ` +
        `What is left there is yours — move it to ${configBesideLegacy(rel, ides)}.`,
    )
  }
  if (teamRemoved.size > 0) {
    console.log(
      `  ${c.yellow('-')} Removed ${teamRemoved.size} MCP server(s) the team's layers retired or replaced, or its policy does not allow: ` +
        [...teamRemoved].sort().join(', '),
    )
  }
  if (usesTeamSources(resolved)) {
    const baselines = resolved.layers.filter((l) => l.kind === 'baseline')
    const own = [...resolved.items.values()].filter((i) => i.layer !== 'opencastle').length
    console.log(
      `  ${c.green('✓')} Compiled ${baselines.length > 0 ? `${baselines.map((b) => `${b.id}${b.version ? ` ${b.version}` : ''}`).join(', ')} and ` : ''}` +
        `this project's own sources${own > 0 ? ` (${own} item${own === 1 ? '' : 's'})` : ''}`,
    )
  }
  if (lockWritten) {
    console.log(`  ${c.green('✓')} Updated ${LOCK_REL} ${c.dim('(npx opencastle review explains the change)')}`)
  }
  if (lockHeld) {
    console.log(`  ${c.yellow('!')} Left ${LOCK_REL} as it was until every MCP config can be read — fix the file named below and sync again.`)
  }
  // An integration the stack includes but the policy refuses is left out on
  // purpose; saying nothing made `add stripe` look like it had worked.
  if (resolved.blocked.size > 0) {
    console.log(`  ${c.yellow('-')} Left out ${resolved.blocked.size} MCP server(s):`)
    for (const [key, why] of [...resolved.blocked].sort(([a], [b]) => (a < b ? -1 : 1))) {
      console.log(`     ${key} ${c.dim(`— ${why}`)}`)
    }
  }
  const teamWarnings = resolved.issues.filter((i) => i.level === 'warning')
  if (teamWarnings.length > 0) {
    console.log(`\n  ${c.yellow('!')} ${teamWarnings.length} note(s) about the team's sources:`)
    for (const line of formatIssues(teamWarnings)) console.log(`    ${c.dim(line)}`)
  }
  for (const file of unreadable) {
    const [abs, why] = file.split('\u0000')
    // Reported project-relative, whichever layer recorded it. `copyDir` works in
    // absolute paths and the MCP scaffolder in relative ones, so the same report
    // mixed `/private/tmp/…/.github/prompts/x.md` with `.mcp.json`.
    const name = isAbsolute(abs) ? relative(projectRoot, abs) : abs
    console.log(
      `  ${c.yellow('!')} Left ${name} alone — ` +
        whyLeftAlone(name, why),
    )
    if (why !== 'outside') console.log(`     ${c.dim('Merge conflict? Fix the file and run sync again.')}`)
  }
  if (severedRoots.length > 0) {
    console.log(
      `\n  ${c.yellow('⚠')}  Nothing was written to ${new Set(severedRoots).size} file(s):\n`,
    )
    for (const p of [...new Set(severedRoots)]) {
      console.log(`     ${c.dim(relative(projectRoot, p))}`)
    }
    console.log(
      `     ${c.dim('An OpenCastle marker is there with no matching one, so the generated')}`,
    )
    console.log(
      `     ${c.dim('text beside it has nothing delimiting it. Restore the missing marker,')}`,
    )
    console.log(`     ${c.dim('or delete that text, and run sync again.')}`)
  }

  if (damagedRoots.length > 0) {
    // Two blocks and unpaired markers in one file. Reducing it means cutting,
    // and cutting here can sweep the user's own text into a block; so the tool
    // says what it sees and stops. `doctor` fails on this too.
    console.log(
      `\n  ${c.yellow('⚠')}  ${new Set(damagedRoots).size} file(s) hold more than one OpenCastle block and cannot be reduced safely:\n`,
    )
    for (const p of [...new Set(damagedRoots)]) {
      console.log(`     ${c.dim(relative(projectRoot, p))}`)
    }
    console.log(`     ${c.dim('Keep one start/end pair and delete the rest.')}`)
  }

  if (repairedRoots.length > 0) {
    // Not an adoption: nothing here came from an earlier release. The file held
    // two complete blocks — a merge that kept both sides, most often — and the
    // duplicate was removed so the assistant does not read two sets of rules.
    console.log(
      `\n  ${c.yellow('!')} Collapsed a duplicated block in ${repairedRoots.length} file(s); a .opencastle-backup is beside each:\n`,
    )
    for (const p of [...new Set(repairedRoots)]) {
      console.log(`     ${c.dim(relative(projectRoot, p))}`)
    }
  }

  if (adoptedRoots.length > 0) {
    // Loud, because this is the one place the tool replaces a file it did not
    // write in this run. It was generated by an older release, but anything
    // appended to it since goes with it.
    console.log(
      `\n  ${c.yellow('⚠')}  Replaced ${adoptedRoots.length} file(s) generated by an earlier version:\n`,
    )
    for (const p of adoptedRoots) {
      console.log(`     ${c.bold(relative(projectRoot, p))}`)
      console.log(`     ${c.dim('└')} ${c.dim(`previous contents kept as ${relative(projectRoot, p)}.opencastle-backup`)}\n`)
    }
  }
  // Anything the sweep removed that the recompile did not put back. `sync --check`
  // warns about these beforehand, but saying nothing at the moment of deletion
  // made the warning easy to miss — and the sweep is wider on this branch than
  // it was on main.
  const strays = [...new Set(sweptFiles)].filter(
    (rel) => !existsSync(resolve(projectRoot, rel)) && !adoptedAgents.has(rel),
  )
  if (strays.length > 0) {
    // Deliberately not "files that were not generated": most of these *were*
    // generated, by a release that still shipped them. The user cares that
    // something was deleted and what it was, not about our provenance test.
    console.log(`\n  ${c.yellow('!')} Removed ${strays.length} file(s) no longer produced by any source:\n`)
    for (const rel of strays.slice(0, 10)) console.log(`     ${c.dim(rel)}`)
    if (strays.length > 10) console.log(`     ${c.dim(`… and ${strays.length - 10} more`)}`)
  }

  if (tornRoots.length > 0) {
    console.log(
      `\n  ${c.yellow('⚠')}  ${new Set(tornRoots).size} file(s) carry an OpenCastle marker that opens no block:\n`,
    )
    for (const p of new Set(tornRoots)) {
      console.log(`     ${c.bold(relative(projectRoot, p))}`)
      console.log(
        `     ${c.dim('└')} ${c.dim('text beside it may be stale generated output; only you can tell. Run')} ${c.cyan('npx opencastle doctor')}\n`,
      )
    }
  }
  if (staleRoots.length > 0) {
    // We could not adopt these: the user's own writing comes first in the file,
    // so the older release's output is stranded above our block where it still
    // names agents and skills that no longer exist. The assistant reads both
    // halves, so silence here is worse than the mess.
    console.log(`\n  ${c.yellow('⚠')}  ${new Set(staleRoots).size} file(s) still contain output from an earlier version:\n`)
    for (const p of new Set(staleRoots)) {
      console.log(`     ${c.bold(relative(projectRoot, p))}`)
      console.log(
        `     ${c.dim('└')} ${c.dim('your own writing comes first, so it was not replaced. Delete everything')}`,
      )
      console.log(`     ${c.dim(' ')} ${c.dim('above the OpenCastle block that you did not write.')}\n`)
    }
  }

  // ── Env var notice ──────────────────────────────────────────────
  // Reported by what is actually missing rather than by what changed this run.
  // The old diff-against-previous-stack version was inside the `stackChanged`
  // gate, so `opencastle add sentry` never mentioned the token it now needs.
  if (newStack) {
    const envVars = requiredEnvVars(resolved, newStack, repoInfo)
    const missing = envVars.filter(({ envVar, server }) => !isEnvVarSatisfied(envVar, envFileTextFor(projectRoot, server)))
    if (missing.length > 0) {
      console.log(`\n  ${c.yellow('⚠')}  Environment variables still needed:\n`)
      for (const { envVar, hint } of missing) {
        console.log(`     ${c.bold(envVar)}`)
        console.log(`     ${c.dim('└')} ${c.dim(hint)}\n`)
      }
    }

    // Setup guides for newly added tools
    if (addedTools.includes('slack')) {
      console.log(
        `  ${c.cyan('📖')} Slack MCP requires a Slack App with a bot token.`
      )
      console.log(
        `     Setup guide: ${c.cyan('https://www.opencastle.dev/docs/plugins#slack')}\n`
      )
    }
  }

  // ── Reload window message ─────────────────────────────────────
  const needsReload = ides.filter((id) => ['vscode', 'cursor'].includes(id))
  if (needsReload.length > 0) {
    console.log()
    if (needsReload.includes('vscode')) {
      console.log(
        `  ${c.yellow('⟳')} Reload VS Code window (Cmd+Shift+P → "Developer: Reload Window") to pick up changes`
      )
    }
    if (needsReload.includes('cursor')) {
      console.log(
        `  ${c.yellow('⟳')} Reload Cursor window to pick up the updated rule files`
      )
    }
  }
  console.log()

  closePrompts()
}

/** Where releases before `.opencastle/` kept a project's own files, by assistant. */
const OLD_CUSTOMIZATIONS = ['.github/customizations', '.cursor/rules/customizations', '.claude/customizations', '.opencode/customizations']

/**
 * Move the files under `from` to `to`, and remove the folders that empties.
 *
 * A file goes only once `to` holds its content: copied there, or there already
 * byte for byte. Anything else stays where it is and is returned, as it may be
 * the only copy of what somebody wrote: a file whose place another one has
 * taken, or a folder where `to` has a file. So does anything that is a link on
 * either side, as the two may be one file, which would be found to be there
 * already and then deleted. File by file, not folder by folder, so that the next
 * sync finds only what stayed, and does not bring back a file the user has since
 * deleted from `to`.
 */
async function moveFiles(from: string, to: string): Promise<{ moved: number; left: string[] }> {
  let moved = 0
  const left: string[] = []
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = resolve(from, entry.name)
    const target = resolve(to, entry.name)
    const there = lstatSync(target, { throwIfNoEntry: false })
    if (entry.isDirectory() && (!there || there.isDirectory())) {
      const inner = await moveFiles(source, target)
      moved += inner.moved
      left.push(...inner.left)
      continue
    }
    const same = entry.isFile() && there?.isFile() && (await readFile(source)).equals(await readFile(target))
    if (!entry.isFile() || (there && !same)) {
      left.push(source)
      continue
    }
    if (!there) {
      await mkdir(to, { recursive: true })
      await copyFile(source, target)
    }
    await unlink(source)
    moved++
  }
  if (left.length === 0) await rmdir(from)
  return { moved, left }
}

async function migrateCustomizationsDir(projectRoot: string): Promise<void> {
  const oldManifestPath = resolve(projectRoot, '.opencastle.json')
  const newOpencastleDir = resolve(projectRoot, '.opencastle')
  const newManifestPath = resolve(newOpencastleDir, 'manifest.json')

  // Migrate manifest from flat location to .opencastle/manifest.json
  if (existsSync(oldManifestPath) && !existsSync(newManifestPath)) {
    await mkdir(newOpencastleDir, { recursive: true })
    const content = await readFile(oldManifestPath, 'utf8')
    await writeFile(newManifestPath, content)
    await unlink(oldManifestPath)
    console.log(`  ${c.green('✓')} Migrated manifest to .opencastle/manifest.json`)
  }

  // From every old location, not just the first: an empty `.github/customizations/`
  // must not shadow a populated `.claude/customizations/`. Where two hold a file
  // of one name, the earlier location's is moved and the other's stays.
  let moved = 0
  const left: string[] = []
  for (const rel of OLD_CUSTOMIZATIONS) {
    if (!existsSync(resolve(projectRoot, rel))) continue
    const link = offLimits(projectRoot, rel, true) ?? offLimits(projectRoot, '.opencastle', true)
    if (link) {
      console.log(`  ${c.yellow('!')} Did not move ${rel}/ to .opencastle/: one of them ${link}`)
      continue
    }
    const result = await moveFiles(resolve(projectRoot, rel), newOpencastleDir)
    moved += result.moved
    left.push(...result.left)
  }
  if (moved > 0) console.log(`  ${c.green('✓')} Migrated customizations to .opencastle/`)
  if (left.length > 0) {
    console.log(`  ${c.yellow('!')} Not moved to .opencastle/, which has something else of that name, or a link is in the way:`)
    for (const path of left) console.log(`      ${relative(projectRoot, path)}`)
    console.log(`     ${c.dim('Copy what you need from them into .opencastle/, then delete them.')}`)
  }
}

function sameSet(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false
  for (const item of a) {
    if (!b.has(item)) return false
  }
  return true
}
