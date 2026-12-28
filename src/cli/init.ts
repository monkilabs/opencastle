import { isAbsolute, join, resolve, relative } from 'node:path'
import { readFile } from 'node:fs/promises'
import { existsSync, unlinkSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { multiselect, confirm, closePrompts, wentUnanswered, c } from './prompt.js'
import { readManifest, writeManifest, createManifest, manifestMeaning, installAbove } from './manifest.js'
import { copyDir, getOrchestratorRoot } from './copy.js'
import { updateGitignore } from './gitignore.js'
import { getCustomizationsTransform, getIncludedMcpServers, isPreselected } from './stack-config.js'
import { containerKeyFor, getMcpConfigRelPath } from './mcp.js'
import { parseMcpConfigText } from './mcp-file.js'
import { getPluginsBySubCategory } from '../orchestrator/plugins/index.js'
import type { PluginConfig } from '../orchestrator/plugins/types.js'
import { detectRepoInfo, mergeStackIntoRepoInfo, formatRepoInfo, buildDetectedToolsSet, detectCurrentIde, detectAssistantConfigs } from './detect.js'
import { IDE_ADAPTERS } from './adapters/index.js'
import { filesUnderDir } from './adapters/single-file-base.js'
import { IDE_LABELS } from './types.js'
import type { CliContext, CopyResults, IdeChoice, TechTool, TeamTool, StackConfig } from './types.js'
import { bootstrapCustomizations } from './bootstrap.js'
import { stripManagedBlock } from './managed-block.js'
import { declaredManagedPaths } from './managed-paths.js'
import { noteUnreadable, whyLeftAlone } from './unreadable-report.js'
import { resolveSources, materialize, hasErrors, formatIssues, requiredEnvVars, PROJECT_IDES_NOTE } from './layers.js'
import { writeLessonRules, isLessonRule, LESSON_RULES } from './lessons-rules.js'
import { memoryHooksDrift, memoryHookCommand, CLAUDE_SETTINGS, VSCODE_HOOK_FILE } from './memory-hooks.js'
import { buildLock, writeLock, priorTeam, readLock } from './lock.js'
import { adoptForeignSkills, foreignSkills, skillFolders, adoptForeignAgents, foreignAgents, agentFolders, inTheWay, moveAside, type Fresh } from './foreign-skills.js'
import { isCompiledRule } from './own-rules.js'
import { parseVersion, compareVersions } from './version-range.js'
import { COMMAND_NAMESPACE } from './command-namespace.js'
import { parseIdesFlag, readTeamTargets, isIdeId } from './targets.js'
import { planDrop, applyDrop, checkDrop, describeDrop, keptFiles, noDrop } from './drop-targets.js'
import type { TeamIssue } from './team-config.js'

const INIT_HELP = `
  npx opencastle init [options]

  Set up this project: detects your stack and any assistant config you already
  have, shows what it will do, and asks once.

  Which assistants: the ones --ides names; else the ones .opencastle/manifest.json
  records, with any whose config has appeared since; else the "ides" of a
  baseline the project extends; else the ones whose config is in the project.

  Options:
    --ides <id,…>               Compile for exactly these assistants, with no
                                detection and no question about which. Replaces
                                the set the manifest records, so teammates and CI
                                get the same files. A target left out loses
                                what OpenCastle generated for it; other files
                                in its folders stay and are named. Ids: vscode,
                                cursor, claude-code, opencode, windsurf, codex,
                                antigravity
    --assistants <id,…>         The same as --ides. "copilot" and "claude" work too
    --customize, --reconfigure  Choose assistants and integrations by hand
    --yes, -y                   Accept the detected setup without asking
    --dry-run                   Show what it would write, and write nothing
    --nested                    Set up this folder although a folder above it is set up
    --allow-downgrade           Re-run with this OpenCastle even though a newer one
                                compiled the project
    --help, -h                  Show this help
`

/** Every plugin category, in the order the customize flow presents them. */
const CATEGORY_STEPS: Array<{ title: string; subCategories: string[]; target: 'tech' | 'team' }> = [
  { title: 'Frameworks', subCategories: ['framework'], target: 'tech' },
  { title: 'Databases', subCategories: ['database'], target: 'tech' },
  { title: 'CMS', subCategories: ['cms'], target: 'tech' },
  { title: 'Deployment', subCategories: ['deployment'], target: 'tech' },
  { title: 'Testing', subCategories: ['testing', 'e2e-testing'], target: 'tech' },
  { title: 'Build Tools', subCategories: ['codebase-tool'], target: 'tech' },
  { title: 'More Tools', subCategories: ['design', 'email', 'payments', 'observability', 'knowledge-management'], target: 'tech' },
  { title: 'Project Management', subCategories: ['task-management'], target: 'team' },
  { title: 'Code Hosting', subCategories: ['source-control'], target: 'team' },
  { title: 'Notifications', subCategories: ['notifications'], target: 'team' },
]

export interface Selection {
  ides: IdeChoice[]
  techTools: string[]
  teamTools: string[]
}

/**
 * Choose IDEs and integrations from what is already in the project.
 *
 * Any assistant with config present is a target — that is the whole pitch: you
 * keep what you have and gain the rest. Falls back to the IDE the CLI is running
 * from, then to VS Code. Integrations come from repo detection plus each
 * plugin's own default.
 */
export function detectSelection(
  projectRoot: string,
  repoInfo: Awaited<ReturnType<typeof detectRepoInfo>>,
  /**
   * What this project already had, when re-running over an install.
   *
   * Detection cannot rediscover a pack the user chose deliberately — `add sentry`
   * leaves nothing in the repository for `buildDetectedToolsSet` to find. Without
   * this, a second `init --yes` silently dropped every such pack: the skill was
   * deleted, the manifest forgot it, and its MCP server was orphaned in the
   * config with nothing reporting any of it.
   */
  existing?: { ides?: string[]; techTools?: string[]; teamTools?: string[] },
  /**
   * The targets, when `--ides` or a baseline already named them: nothing is
   * detected and nothing is added, or the same command would compile for
   * whatever config one checkout happened to have.
   */
  targets?: readonly IdeChoice[],
): Selection {
  let ides: string[]
  if (targets) {
    ides = [...targets]
  } else {
    const assistants = detectAssistantConfigs(projectRoot)
    ides = [...(existing?.ides ?? []), ...assistants.map((a) => a.ide)]
    if (ides.length === 0) {
      const current = detectCurrentIde()
      ides = [current ?? 'vscode']
    }
  }

  const detected = buildDetectedToolsSet(repoInfo)
  const kept = new Set([...(existing?.techTools ?? []), ...(existing?.teamTools ?? [])])
  const techTools: string[] = []
  const teamTools: string[] = []

  for (const step of CATEGORY_STEPS) {
    const plugins = step.subCategories.flatMap((sc) =>
      getPluginsBySubCategory(sc as PluginConfig['subCategory']),
    )
    for (const p of plugins) {
      if (!isPreselected(p, repoInfo) && !detected.has(p.id) && !kept.has(p.id)) continue
      if (p.category === 'team') teamTools.push(p.id)
      else techTools.push(p.id)
    }
  }

  return {
    ides: [...new Set(ides)] as Selection['ides'],
    techTools: [...new Set(techTools)],
    teamTools: [...new Set(teamTools)],
  }
}

/** The original category-by-category interrogation, behind --customize. */
async function promptSelection(
  repoInfo: Awaited<ReturnType<typeof detectRepoInfo>>,
  existingTools: Set<string>,
  currentIdes: Set<string> = new Set(),
  /** Given with `--ides`, which answers the first question. */
  targets?: readonly IdeChoice[],
): Promise<Selection> {
  const detectedIde = detectCurrentIde()
  // A multiselect, because this is the only screen that can add a second target
  // and the tool advertises it as such: init prints "Also used by your team?
  // opencastle init --customize", and status makes that the suggested next
  // command whenever it sees an unmanaged assistant. With a single-choice
  // picker, running it replaced the existing target instead of adding to it, the
  // old target's files were orphaned, and status went on suggesting the same
  // command — a loop that never converged.
  const selectedIdes = targets ? [...targets] : await multiselect(
    'Which assistants should this compile for?',
    (Object.keys(IDE_ADAPTERS) as IdeChoice[]).map((ide) => ({
      label: IDE_LABELS[ide],
      value: ide,
      ...((currentIdes.has(ide) || (currentIdes.size === 0 && detectedIde === ide)) && {
        selected: true,
      }),
    })),
  )
  if (selectedIdes.length === 0) {
    console.log(`\n  ${c.red('✗')} Pick at least one assistant.\n`)
    closePrompts()
    process.exit(1)
  }

  const detectedTools = buildDetectedToolsSet(repoInfo)
  const techTools: string[] = []
  const teamTools: string[] = []

  console.log(`  ${c.bold('── Stack ─────────────────────────────────────')}`)
  for (const step of CATEGORY_STEPS) {
    const plugins = step.subCategories.flatMap((sc) =>
      getPluginsBySubCategory(sc as PluginConfig['subCategory']),
    )
    if (plugins.length === 0) continue
    if (step.title === 'Project Management') {
      console.log(`  ${c.bold('── Team ──────────────────────────────────────')}`)
    }
    const selected = await multiselect(
      step.title,
      plugins.map((p) => ({
        label: p.label,
        hint: p.hint,
        value: p.id,
        ...((isPreselected(p, repoInfo) || detectedTools.has(p.id) || existingTools.has(p.id)) && { selected: true }),
      })),
    )
    for (const id of selected) {
      const plugin = plugins.find((p) => p.id === id)
      if (plugin?.category === 'team') teamTools.push(id)
      else techTools.push(id)
    }
  }

  return { ides: selectedIdes as IdeChoice[], techTools, teamTools }
}

/**
 * Every file `init` is about to write, with what is in it: before the one
 * question, and as the whole of a dry run. It listed the assistants and the
 * integrations only, so 60 files, a block in the user's CLAUDE.md and a hook
 * that runs a command on every laptop came as a surprise in the pull request.
 */
async function describeWrites(
  projectRoot: string,
  version: string,
  ides: readonly IdeChoice[],
  items: Iterable<string>,
  servers: ReadonlySet<string>,
  envVars: readonly string[],
): Promise<string[]> {
  const kinds = new Map<string, number>()
  for (const key of items) {
    const [kind, name] = key.split('/')
    // Part of every workflow, and no file of its own.
    if (name === 'shared-delivery-phase') continue
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1)
  }
  const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`
  const of = (dir: string): string => {
    if (/agents\/$/.test(dir)) return count(kinds.get('agents') ?? 0, 'agent')
    if (/skills\/$/.test(dir)) return count(kinds.get('skills') ?? 0, 'skill')
    const [prompts, workflows] = [kinds.get('prompts') ?? 0, kinds.get('workflows') ?? 0]
    if (/commands(\/oc)?\/$/.test(dir)) return `${count(prompts + workflows, 'command')}, such as /${COMMAND_NAMESPACE}:implement-feature`
    if (/prompts\/$/.test(dir)) return `${count(prompts, 'command')}, such as /${COMMAND_NAMESPACE}:implement-feature`
    if (/workflows\/$/.test(dir)) return count(workflows, 'workflow')
    return 'instructions and rules'
  }
  const rows = new Map<string, string>([['.opencastle/', 'the source of all of it, for you to edit: project facts, lessons, settings']])
  for (const ide of ides) {
    const managed = (await IDE_ADAPTERS[ide]()).getManagedPaths()
    for (const p of managed.merged ?? []) rows.set(p, existsSync(resolve(projectRoot, p)) ? 'a marked block below your own text, which stays as it is' : 'instructions every session loads')
    for (const p of managed.framework) if (p.endsWith('/')) rows.set(p, of(p))
    if (LESSON_RULES[ide]) rows.set(LESSON_RULES[ide].path, "the team's lessons, once there are any")
    const mcp = getMcpConfigRelPath(ide)
    rows.set(mcp, servers.size === 0 ? 'an empty list, for the MCP servers you add' : `${servers.size === 1 ? 'the MCP server' : 'the MCP servers'} ${[...servers].join(', ')}`)
    if (ide === 'claude-code') rows.set(CLAUDE_SETTINGS, `a hook: when a session ends, it runs "${memoryHookCommand(projectRoot, version)}"`)
    if (ide === 'vscode') rows.set(VSCODE_HOOK_FILE, `a hook: when an agent stops, it runs "${memoryHookCommand(projectRoot, version)}"`)
  }
  rows.set('.gitignore', 'the folders that stay on your machine')
  if (envVars.length > 0 && !isTrackedByGit(projectRoot, '.env')) rows.set('.env', `an empty line for ${envVars.join(', ')}, for you to fill in. Git ignores this file, and uninstall leaves it`)
  const width = Math.max(...[...rows.keys()].map((p) => p.length))
  const hasHook = ides.some((id) => id === 'claude-code' || id === 'vscode')
  return [
    `  ${c.bold('What it writes:')}`,
    ...[...rows].map(([p, what]) => `    ${c.green('+')} ${p.padEnd(width)}  ${c.dim(what)}`),
    '',
    ...(hasHook ? [`  ${c.dim('The hook turns what an agent learned about the project into a lesson, in a file here. It sends nothing anywhere.')}`] : []),
    `  ${c.dim('To undo it all later:')} ${c.cyan('npx opencastle uninstall')}`,
  ]
}

export default async function init({ pkgRoot, args }: CliContext): Promise<void> {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(INIT_HELP)
    return
  }

  // Before anything else, so a mistyped id writes nothing and asks nothing.
  const idesFlag = parseIdesFlag(args)
  if (idesFlag && 'error' in idesFlag) {
    console.error(`\n  ${c.red('✗')} ${idesFlag.error}\n`)
    closePrompts()
    process.exit(1)
  }
  const flagIdes = idesFlag?.ides

  const projectRoot = process.cwd()
  const dryRun = args.includes('--dry-run') || args.includes('--dryRun')
  const customize = args.includes('--customize') || args.includes('--reconfigure')
  const assumeYes = args.includes('--yes') || args.includes('-y')

  // The team's sources, before any question as well. A baseline that named an
  // id no adapter has, or did not resolve at all, stopped `init` only after it
  // had shown the plan and asked "Set this up?".
  const team = readTeamTargets(pkgRoot, projectRoot)
  if (team.issues.some((i) => i.level === 'error')) stopOnSources(team.issues)

  // Check for existing installation
  const existing = await readManifest(projectRoot)
  let isReinit = false
  const above = existing || args.includes('--nested') ? null : installAbove(projectRoot)
  if (above) {
    console.error(`\n  ${c.red('✗')} OpenCastle is set up already, in ${above}. Run it there: this folder is part of that project.`)
    console.error(`    ${c.dim('To give this folder a setup of its own as well, add --nested.')}\n`)
    closePrompts()
    process.exit(1)
  }
  if (existing) {
    if (!assumeYes) {
      const proceed = await confirm(
        `OpenCastle already installed (v${existing.version}). Re-initialize?`,
        false
      )
      if (!proceed) {
        console.log(`\n  Nothing changed. To see where you stand: ${c.cyan('npx opencastle')}. To compile again: ${c.cyan('npx opencastle sync')}.\n`)
        return
      }
    }
    isReinit = true
  }

  const pkg = JSON.parse(
    await readFile(resolve(pkgRoot, 'package.json'), 'utf8')
  ) as { version: string }

  console.log(`\n  🏰 ${c.bold('OpenCastle')} ${c.dim(`v${pkg.version}`)}`)
  console.log(`  ${c.dim('Compiles your AI assistant config for every assistant you use')}\n`)

  // The same guard `sync` has: re-running `init` over a project a newer
  // release compiled recompiles it with this one, and restamps the manifest.
  if (existing) {
    const mine = parseVersion(pkg.version)
    const theirs = parseVersion(existing.version)
    if (mine && theirs && compareVersions(mine, theirs) < 0 && !args.includes('--allow-downgrade')) {
      console.error(`  ${c.red('✗')} This project was compiled by OpenCastle ${existing.version}; this is ${pkg.version}.`)
      console.error(`    ${c.dim(`Run npx opencastle@${existing.version} — or pass --allow-downgrade to go back on purpose.`)}\n`)
      closePrompts()
      process.exit(1)
    }
  }

  // ── Detect ──────────────────────────────────────────────────────
  console.log(`  ${c.dim('Scanning repository…')}`)
  const repoInfo = await detectRepoInfo(projectRoot)
  const assistants = detectAssistantConfigs(projectRoot)

  const existingTools = new Set<string>()
  if (isReinit && existing?.stack) {
    for (const t of existing.stack.techTools ?? []) existingTools.add(t)
    for (const t of existing.stack.teamTools ?? []) existingTools.add(t)
  }

  // Which assistants, highest first: the flag, what the manifest records, a
  // baseline's `ides`, detection (targets.ts). A baseline is asked only when
  // the project has not chosen, so one adopted later changes no repository's
  // targets behind its back.
  const recordedIdes = existing?.stack?.ides ?? existing?.ides ?? (existing?.ide ? [existing.ide] : [])
  const fromBaseline = !flagIdes && recordedIdes.length === 0 ? team.targets : null
  const namedBy = flagIdes ? 'from --ides' : fromBaseline ? `named by ${fromBaseline.by}` : null
  // `ides` in the project's own config is read nowhere. `doctor` said so and
  // nothing else did, so it looked as if it worked.
  const idesNote = team.issues.find((i) => i.message === PROJECT_IDES_NOTE)

  // Detection over interrogation: propose a complete setup and ask once. The
  // full category-by-category selection is still available via --customize.
  let selection: Selection
  if (customize) {
    const summary = formatRepoInfo(repoInfo)
    if (summary) console.log(`  ${c.green('Detected:')}\n` + summary + '\n')
    console.log(`  ${c.bold('── IDEs ──────────────────────────────────────')}`)
    if (flagIdes) {
      console.log(`  ${c.dim(`${flagIdes.map((id) => IDE_LABELS[id]).join(', ')} (from --ides)`)}\n`)
    }
    const picked = existing?.ides ?? (existing?.ide ? [existing.ide] : [])
    selection = await promptSelection(
      repoInfo,
      existingTools,
      // A baseline's choice is where the picker starts, not the answer.
      new Set(picked.length > 0 ? picked : fromBaseline?.ides ?? assistants.map((a) => a.ide)),
      flagIdes,
    )
  } else {
    selection = detectSelection(
      projectRoot,
      repoInfo,
      existing?.stack ?? { ides: recordedIdes },
      flagIdes ?? fromBaseline?.ides,
    )
  }

  const ides = selection.ides

  // The compiled agents name their tools in this order. A re-run lists them as
  // the manifest already does, new ones after, or adding a target re-sorts the
  // list and rewrites every agent with the same tools.
  const keepOrder = (next: string[], before: readonly string[] = []): string[] => [
    ...before.filter((t) => next.includes(t)),
    ...next.filter((t) => !before.includes(t)),
  ]
  const techTools = keepOrder(selection.techTools, isReinit ? existing?.stack?.techTools : undefined)
  const teamTools = keepOrder(selection.teamTools, isReinit ? existing?.stack?.teamTools : undefined)

  const stack: StackConfig = {
    ides: ides as IdeChoice[],
    techTools: techTools as TechTool[],
    teamTools: teamTools as TeamTool[],
  }

  // ── Merge user choices into detected info ────────────────────
  const combinedRepoInfo = mergeStackIntoRepoInfo(repoInfo, stack)

  // The team's sources for this stack, before the plan is shown. A repository
  // that already carries `.opencastle/config.json` (a clone of a team project
  // being set up again) must compile to the same standard `sync` holds it to,
  // or refuse.
  let resolved = resolveSources({ pkgRoot, projectRoot, stack, repoInfo: combinedRepoInfo })
  if (hasErrors(resolved)) stopOnSources(resolved.issues)

  // Which previously-installed targets are being dropped: by membership, not
  // by comparing first elements. Adding Cursor to a Claude Code install asked
  // "Remove Claude Code files?" while Claude Code was still selected, which
  // reads as an offer to destroy the thing you just kept.
  const dropped = (isReinit ? recordedIdes : []).filter((id): id is IdeChoice => isIdeId(id) && !ides.includes(id))
  let drop = await planDrop({ pkgRoot, projectRoot, existing, dropped, keeping: ides, repoInfo })
  const dropWhy = flagIdes
    ? `--ides no longer names ${dropped.length === 1 ? 'it' : 'them'}`
    : `no longer selected`

  // Skills and agents another tool wrote where a target compiles them become
  // the team's first, so this compile writes them for every assistant instead
  // of leaving them for the next sync to sweep (foreign-skills.ts). The
  // folders of a dropped target too: what OpenCastle did not write there
  // stays, and the team gets the skills and agents among it.
  const keptFramework = (await declaredManagedPaths(ides)).framework
  // Into the folders of a target that no run compiled for, nothing of ours was
  // written yet, so what stands there is somebody's, whatever it is called.
  const compiledFor = [...new Set([...recordedIdes, ...(readLock(projectRoot)?.targets ?? [])])].filter(isIdeId)
  const written = new Set((await declaredManagedPaths(compiledFor)).framework.map((p) => p.replace(/\/$/, '')))
  const fresh: Fresh = {
    has: (folder) => !written.has(folder),
    source: (key) => {
      const item = resolved.items.get(key)
      // An integration's skill is one file, any other a folder.
      return item && (item.kind === 'skills' && !item.path.endsWith('.md') ? join(item.path, 'SKILL.md') : item.path)
    },
  }
  const findForeign = (framework: readonly string[]) => {
    const skills = foreignSkills(projectRoot, skillFolders(framework), new Set(resolved.items.keys()), fresh)
    const rules = framework.filter((p) => /(^|\/)(rules|instructions)\/?$/.test(p)).map((p) => p.replace(/\/$/, ''))
    return {
      skills,
      agents: foreignAgents(projectRoot, agentFolders(framework), new Set(resolved.items.keys()), fresh),
      moved: inTheWay(projectRoot, { rules, skills: skillFolders(framework) }, (rel, folder) => !isLessonRule(rel) && isCompiledRule(rel, folder, projectRoot), skills, fresh),
    }
  }
  let foreign = findForeign([...keptFramework, ...drop.folders])
  const adoptedAs = (): Map<string, string> => new Map([
    ...foreign.skills.map((f): [string, string] => [f.from, `.opencastle/skills/${f.name}/`]),
    ...foreign.agents.map((a): [string, string] => [a.from, `.opencastle/agents/${a.name}.agent.md`]),
    ...foreign.moved.map((m): [string, string] => [m.from, m.to]),
  ])
  /** Said before the question: these are the only files of somebody's that end up in another place. */
  const describeMoves = (): string[] => {
    const moves = [...adoptedAs()]
    if (moves.length === 0) return []
    const width = Math.max(...moves.map(([from]) => from.length))
    return ['', `  ${c.bold('Yours, and moves:')} ${c.dim('a skill or an agent to where every assistant gets it, a rule to a name of its own')}`, ...moves.map(([from, to]) => `    ${c.yellow('→')} ${from.padEnd(width)}  ${c.dim(`to ${to}`)}`)]
  }

  const writes = await describeWrites(projectRoot, pkg.version, ides, resolved.items.keys(), getIncludedMcpServers(stack, combinedRepoInfo), requiredEnvVars(resolved, stack, combinedRepoInfo).map((v) => v.envVar))
  /** Without a terminal nobody can answer, and silence is no consent to 60 files. */
  const stopUnanswered = (): never => {
    console.error(`\n  ${c.red('✗')} There is nobody to ask, so nothing was written. To accept this without being asked, add --yes.\n`)
    closePrompts()
    process.exit(1)
  }

  const ideNames = ides.map((id) => IDE_LABELS[id as IdeChoice]).join(', ')
  if (customize) {
    console.log(`\n  Installing for ${c.cyan(ideNames)}...`)
    if (techTools.length > 0) console.log(`  Tech: ${c.green(techTools.join(', '))}`)
    if (teamTools.length > 0) console.log(`  Team: ${c.green(teamTools.join(', '))}`)
    if (idesNote) printIdesNote(idesNote)
    console.log()
    for (const line of describeDrop(drop, dropWhy, adoptedAs(), dryRun)) console.log(line)
    if (!dryRun) for (const line of describeMoves()) console.log(line)
    if (dropped.length > 0 && !dryRun && flagIdes) {
      // `--ides` said which targets stay, so this asks about the plan, as the
      // default flow does: "no" leaves everything as it is. Asking only about
      // the removal, with "no" the default, left a dropped target's files in a
      // tree that a fresh clone running the same command would not have.
      if (!assumeYes && !(await confirm('Set this up?', true, 'refuse'))) {
        if (wentUnanswered()) stopUnanswered()
        console.log('\n  Aborted. Nothing was written.\n')
        closePrompts()
        return
      }
    } else if (dropped.length > 0 && !dryRun) {
      const labels = dropped.map((id) => IDE_LABELS[id]).join(', ')
      if (!(await confirm(`Remove ${labels} files from previous installation?`, false))) {
        drop = noDrop()
        foreign = findForeign(keptFramework)
      }
    }
  } else {
    console.log('')
    if (assistants.length > 0) {
      console.log(`  ${c.green('Found assistant config:')}`)
      for (const a of assistants) {
        console.log(`    ${c.dim('•')} ${a.label} ${c.dim(`(${a.paths.join(', ')})`)}`)
      }
      console.log('')
    }

    console.log(`  ${c.bold('Will compile for:')}${namedBy ? c.dim(` (${namedBy})`) : ''}`)
    for (const ide of ides) {
      const known = assistants.some((a) => a.ide === ide)
      console.log(`    ${c.green('→')} ${IDE_LABELS[ide]}${known ? '' : c.dim(' (new)')}`)
    }
    if (assistants.length === 0 && !namedBy && recordedIdes.length === 0) {
      console.log(`    ${c.dim('No assistant has any config here yet, so this is a guess. To choose:')} ${c.cyan('npx opencastle init --assistants claude-code')}`)
    }

    if (techTools.length > 0 || teamTools.length > 0) {
      console.log(`\n  ${c.bold('Integrations:')}`)
      console.log(`    ${c.green([...techTools, ...teamTools].join(', '))}`)
    } else {
      console.log(`\n  ${c.dim('No stack integrations detected.')}`)
    }
    // What a dropped target loses, before the one question that agrees to it.
    const dropLines = describeDrop(drop, dropWhy, adoptedAs(), dryRun)
    if (dropLines.length > 0) console.log('')
    for (const line of dropLines) console.log(line)
    if (idesNote) printIdesNote(idesNote)

    console.log('')
    for (const line of [...writes, ...describeMoves()]) console.log(line)
    if (!existsSync(resolve(projectRoot, '.git')) && !insideGit(projectRoot)) {
      console.log(`\n  ${c.yellow('!')} This folder is in no Git repository. These files are meant to be committed, so run git init first, or go to your project's folder.`)
    } else if (!existing && !existsSync(resolve(projectRoot, '.git'))) {
      console.log(`\n  ${c.yellow('!')} This is a folder inside of a repository. An assistant that is opened at the top won't load most of this, so usually OpenCastle is set up there.`)
    }
    console.log('')
    if (!assumeYes && !dryRun) {
      const ok = await confirm('Set this up?', true, 'refuse')
      if (!ok) {
        if (wentUnanswered()) stopUnanswered()
        console.log(`\n  Aborted. Nothing was written. Run ${c.cyan('npx opencastle init --customize')} to choose manually.\n`)
        closePrompts()
        return
      }
    }
  }

  // Sampled before anything is written: which co-owned MCP configs already
  // existed. Recorded in the manifest below so the uninstall knows which files
  // are ours to delete and which are the user's to leave alone.
  const mcpConfigsBefore = new Map<string, boolean>(
    ides.map((ide) => {
      const rel = getMcpConfigRelPath(ide as IdeChoice)
      return [rel, existsSync(resolve(projectRoot, rel))]
    }),
  )

  // ── Dry run ─────────────────────────────────────────────────────
  if (dryRun) {
    if (customize) for (const line of [...writes, ...describeMoves()]) console.log(line)
    console.log(`\n  ${c.dim('No files were written.')}\n`)
    closePrompts()
    return
  }

  // Before the first write: a drop that cannot finish does not start. One that
  // stopped halfway left the manifest listing targets half removed.
  const blocked = checkDrop(projectRoot, drop)
  if (blocked.length > 0) {
    console.error(`\n  ${c.red('✗')} Cannot remove the ${drop.ides.map((id) => IDE_LABELS[id]).join(', ')} files; nothing was written:\n`)
    for (const line of blocked) console.error(`    ${line}`)
    console.error(`\n    ${c.dim('Fix that, then run the same command again.')}\n`)
    closePrompts()
    process.exit(1)
  }

  // Sampled before anything is written to `.opencastle/`. Read after the scaffold
  // copy, this was true on every run including the first, so the project scan
  // never ran: no tech-stack table, no key commands, not even the project name.
  // Read after somebody's own agent had been moved in, the same happened to
  // every project that had one.
  const alreadyScaffolded = existsSync(resolve(projectRoot, '.opencastle', 'agents'))

  // What each MCP config held before a target's first compile stays its owner's.
  const ownServers: Record<string, string[]> = { ...existing?.ownServers }
  for (const ide of ides) {
    const rel = getMcpConfigRelPath(ide)
    if (compiledFor.includes(ide) || !existsSync(resolve(projectRoot, rel))) continue
    try {
      const servers = Object.keys((parseMcpConfigText(await readFile(resolve(projectRoot, rel), 'utf8'), rel)[containerKeyFor(ide)] ?? {}) as object)
      if (servers.length > 0) ownServers[rel] = [...new Set([...(ownServers[rel] ?? []), ...servers])].sort()
    } catch {
      // Unreadable: named by the compile, which leaves it alone.
    }
  }

  if (foreign.moved.length > 0) {
    moveAside(projectRoot, foreign.moved)
    for (const m of foreign.moved) console.log(`  ${c.green('✓')} Kept ${m.from} ${c.dim(`as ${m.to}`)}`)
  }
  if (foreign.skills.length > 0) {
    adoptForeignSkills(projectRoot, foreign.skills)
    const n = foreign.skills.length
    console.log(`  ${c.green('✓')} Kept ${n === 1 ? 'your skill' : `your ${n} skills`}, in .opencastle/skills/, so every assistant gets ${n === 1 ? 'it' : 'them'}:`)
    for (const f of foreign.skills) console.log(`     ${c.dim(`${f.from} → .opencastle/skills/${f.name}`)}`)
  }
  if (foreign.agents.length > 0) {
    adoptForeignAgents(projectRoot, foreign.agents)
    // One that has the file name of an agent of ours makes room, or the compile
    // leaves it there under our name, for the next sync to replace.
    for (const a of foreign.agents) {
      const name = /([^/]+)\.agent\.md$/.exec(a.from)?.[1]
      if (name && resolved.items.has(`agents/${name}`) && keptFramework.some((folder) => a.from.startsWith(folder))) unlinkSync(resolve(projectRoot, a.from))
    }
    const n = foreign.agents.length
    console.log(`  ${c.green('✓')} Kept ${n === 1 ? 'your agent' : `your ${n} agents`}, in .opencastle/agents/, so every assistant gets ${n === 1 ? 'it' : 'them'}:`)
    for (const a of foreign.agents) console.log(`     ${c.dim(`${a.from} → .opencastle/agents/${a.name}.agent.md`)}`)
  }
  if (foreign.skills.length > 0 || foreign.agents.length > 0) {
    resolved = resolveSources({ pkgRoot, projectRoot, stack, repoInfo: combinedRepoInfo })
    if (hasErrors(resolved)) stopOnSources(resolved.issues)
  }

  // ── Drop the targets left out ────────────────────────────────
  // Only what their compile writes, and their part of the files they share;
  // the targets that stay are recompiled in place by the adapters below, which
  // write before they sweep. This used to clear every previously installed
  // path, then every path of a dropped target, folders whole: re-running
  // `init` over a healthy install emptied the tree before writing a byte, and
  // dropping Cursor with `--ides` deleted the rules a person kept beside ours.
  //
  // Which co-owned configs this install created, less the ones the drop
  // deletes, as `sync` keeps the record (drop-targets.ts).
  const createdConfigs = new Set(existing?.createdConfigs ?? [])
  let removedByDrop: string[]
  try {
    removedByDrop = await applyDrop(projectRoot, drop, createdConfigs)
  } catch (err) {
    // The manifest is written last, so it still lists the dropped targets and
    // the same command picks up where this stopped.
    console.error(`\n  ${c.red('✗')} Removing the ${drop.ides.map((id) => IDE_LABELS[id]).join(', ')} files stopped: ${(err as Error).message}`)
    console.error(`    ${c.dim('Fix that, then run the same command again; it removes what is left.')}\n`)
    closePrompts()
    process.exit(1)
  }

  // ── Run adapters for each selected IDE ──────────────────────────
  // Files already in the directories the chosen targets generate. A target is
  // often detected *because* of one — `.cursor/rules/team.mdc` is what made
  // Cursor a target — and the directory is the target's own, so the next `sync`
  // removes it as output with no source. `init` said nothing about it; the
  // first anyone heard was `sync` naming a file it had just deleted.
  const inGeneratedDirs = new Set<string>()
  for (const ide of ides) {
    const adapter = await IDE_ADAPTERS[ide]()
    for (const dir of adapter.getManagedPaths().framework) {
      if (!dir.endsWith('/')) continue
      for (const rel of filesUnderDir(resolve(projectRoot, dir))) {
        // A prompt of yours beside ours in `.github/prompts/` stays; only what a
        // target claims is at risk.
        if (adapter.ownsFile && !adapter.ownsFile(`${dir}${rel}`, projectRoot)) continue
        // The lessons rule is ours, and written after the compile.
        if (isLessonRule(`${dir}${rel}`)) continue
        inGeneratedDirs.add(resolve(projectRoot, dir, rel))
      }
    }
  }
  const produced = new Set<string>()
  const removedByReinit: string[] = []
  const previousIdes = new Set<string>(existing?.ides ?? (existing?.ide ? [existing.ide] : []))
  // Skipped means "was already there", and with several targets sharing
  // `.agents/skills/` the second one found the first one's output: a fresh
  // seven-target install reported "Left 205 existing files untouched".
  const createdThisRun = new Set<string>()
  const leftAlone = new Set<string>()

  let totalCreated = 0
  let totalSkipped = 0
  const skippedPaths: string[] = []
  const allManagedPaths = { framework: [] as string[], customizable: [] as string[], merged: [] as string[] }
  const adoptedRoots: string[] = []
  const repairedRoots: string[] = []
  const damagedRoots: string[] = []
  const severedRoots: string[] = []
  const staleRoots: string[] = []
  const tornRoots: string[] = []
  // Generated config that exists but will not parse — a hand-written
  // `.vscode/mcp.json` with a `//` comment is legal JSONC to VS Code and does
  // this. Named at the end instead of aborting: the abort left the framework
  // tree written with no manifest beside it, and never said which file.
  const unreadable: string[] = []
  const failedTargets: Array<{ ide: string; message: string }> = []

  // ── Scaffold customizations to .opencastle/ ──────────────────────────────
  const custSrcDir = resolve(getOrchestratorRoot(pkgRoot), 'customizations')
  if (existsSync(custSrcDir)) {
    const custDestDir = resolve(projectRoot, '.opencastle')
    const custTransform = getCustomizationsTransform(stack)
    // Over an existing `.opencastle/`, the templates bootstrap prunes or renames
    // on the first run — `stack/`, the tracker config — stay as that run left
    // them. Copying them again put back every one it had removed: a project
    // with no CMS got `cms-config.md` and `sanity-config.md` on its second init.
    const prunedOnce = (rel: string) => rel === 'stack' || rel.startsWith('stack/') || rel === 'project/tracker-config.md'
    const sub = await copyDir(custSrcDir, custDestDir, {
      transform: custTransform,
      filter: (_name, srcPath) => !(alreadyScaffolded && prunedOnce(relative(custSrcDir, srcPath).split('\\').join('/'))),
    })
    totalCreated += sub.created.length
    totalSkipped += sub.skipped.length
  }

  // ── Project scan ────────────────────────────────────────────────
  // Bootstrap only on a first install. Its rename steps write over the target
  // unconditionally, so on a re-run they replaced the user's own
  // `stack/<provider>-config.md` with a blank template — the same hazard removed
  // from `sync` in an earlier round and left standing here, and newly reachable
  // without a prompt because `--yes` is new on this branch.
  console.log(`\n  ${c.dim('Configuring project...')}`)
  // Keyed off the directory, not the manifest. `isReinit` alone missed two
  // routes onto the destructive path — `remove --keep-files` (which drops only
  // the manifest, by design) and a manifest with merge-conflict markers, which
  // `readManifest` reports as "no install". Both then ran bootstrap's
  // unconditional renames over a populated `.opencastle/` and replaced the
  // user's own stack notes with a blank template. `alreadyScaffolded` is
  // sampled above, before the scaffold step supplies its own answer.
  const bootstrapResult = isReinit || alreadyScaffolded
    ? { populated: [], removed: [], renamed: [] }
    : await bootstrapCustomizations(projectRoot, combinedRepoInfo, stack)

  if (bootstrapResult.populated.length > 0) {
    console.log(`  ${c.green('✓')} Populated ${c.bold(String(bootstrapResult.populated.length))} config files`)
  }
  if (bootstrapResult.renamed.length > 0) {
    for (const r of bootstrapResult.renamed) {
      console.log(`  ${c.dim('→')} Renamed ${r}`)
    }
  }
  if (bootstrapResult.removed.length > 0) {
    console.log(`  ${c.dim('→')} Removed ${bootstrapResult.removed.length} unused template(s)`)
  }

  // Compiled after `.opencastle/` is written, not before: on a first install the
  // project's facts — `project.instructions.md`, which every assistant loads —
  // did not exist yet when the assistants' files were compiled, so the first
  // `sync --check` reported every root file as drifted.
  const scaffolded = resolveSources({ pkgRoot, projectRoot, stack, repoInfo: combinedRepoInfo })
  const source = materialize(hasErrors(scaffolded) ? resolved : scaffolded, pkgRoot, ...priorTeam(projectRoot))
  try {
    for (const ide of ides) {
      const adapter = await IDE_ADAPTERS[ide]()
      // Re-running over an existing install recompiles; a first install scaffolds.
      //
      // `install` is scaffold-once by contract, so re-init left every generated
      // file exactly as it found it — and then stamped the manifest with the
      // current version. The record said 0.36 while the tree was still 0.30. It
      // was recoverable, because `sync --check` compares content and not version
      // numbers, but a command that writes a version it did not compile is
      // asserting something it has not done.
      // One target failing must not abort the others, and must not abort the
      // manifest. The loop had no guard, and the manifest is written after it, so
      // a second target throwing — an unwritable `.github/copilot-instructions.md`
      // is enough — left the first target's 78 files on disk with no manifest at
      // all: the front door said "not set up", `sync` said to run `init`, `init`
      // failed the same way, and `remove --all` refused to uninstall what it had
      // just installed. Single-target installs write the root file first and so
      // throw before anything lands, which is why this only showed up with two.
      // An assistant added by `init --customize` is a first install for that
      // target. Recompiling it instead never wrote its MCP config — `update`
      // leaves that to `sync`, and `sync` found nothing to do — so the new
      // assistant ran with no servers while every check reported all clear.
      const compiledBefore = isReinit && previousIdes.has(ide)
      let results: CopyResults
      try {
        results = compiledBefore
          ? await adapter.update(pkgRoot, projectRoot, stack, combinedRepoInfo, source)
          : await adapter.install(pkgRoot, projectRoot, stack, combinedRepoInfo, source)
      } catch (err) {
        failedTargets.push({ ide, message: (err as Error).message })
        continue
      }
      totalCreated += results.created.length
      for (const p of results.skipped) {
        if (createdThisRun.has(resolve(projectRoot, p))) continue
        leftAlone.add(resolve(projectRoot, p))
        skippedPaths.push(p)
      }
      for (const p of results.created) createdThisRun.add(resolve(projectRoot, p))
      for (const abs of [...results.created, ...results.copied, ...results.skipped, ...(results.visited ?? [])]) {
        produced.add(resolve(projectRoot, abs))
      }
      removedByReinit.push(...(results.deleted ?? []))
      for (const file of results.unreadable ?? []) {
        noteUnreadable(unreadable, file)
      }

      adoptedRoots.push(...(results.adopted ?? []))
      repairedRoots.push(...(results.repaired ?? []))
      damagedRoots.push(...(results.damagedRoots ?? []))
      severedRoots.push(...(results.severedRoots ?? []))
      staleRoots.push(...(results.staleRoots ?? []))
      tornRoots.push(...(results.tornRoots ?? []))

      const managed = adapter.getManagedPaths()
      // Deduplicated like `merged` below: every target declares `.opencastle/`,
      // so a four-target manifest listed it four times and the first `sync`
      // rewrote the manifest to say it once.
      for (const f of managed.framework) {
        if (!allManagedPaths.framework.includes(f)) allManagedPaths.framework.push(f)
      }
      for (const f of managed.customizable) {
        if (!allManagedPaths.customizable.includes(f)) allManagedPaths.customizable.push(f)
      }
      // Deduplicated: opencode and codex share AGENTS.md, so a per-adapter push
      // listed it twice — "Merged into your existing …, AGENTS.md, AGENTS.md".
      for (const m of managed.merged ?? []) {
        if (!allManagedPaths.merged.includes(m)) allManagedPaths.merged.push(m)
      }
    }

    totalSkipped = leftAlone.size

    // If all files were skipped (orphaned install — no manifest but files exist).
    //
    // Or if a release before the `oc:` namespace left its commands here. The
    // namespaced files are new, so they count as created and "all skipped" no
    // longer holds for any install that old — its stale `/bug-fix` stayed beside
    // `/oc:bug-fix` and its agent bodies were never refreshed.
    const previousOutput: string[] = []
    if (!isReinit) {
      for (const ide of ides) {
        previousOutput.push(...((await IDE_ADAPTERS[ide]()).getLegacyOutputs?.(projectRoot) ?? []))
      }
    }
    if (((totalCreated === 0 && totalSkipped > 0) || previousOutput.length > 0) && !isReinit) {
      console.log(
        `  ${c.yellow('⚠')}  Found ${totalSkipped + previousOutput.length} existing files from a previous installation.`,
      )
      // `--yes` is documented as "accept the detected setup without asking", and
      // this was the one question it did not cover. On a TTY it still asked.
      // `refuse`, because the default here overwrites. A piped run that ran out of
      // answers before this question took the destructive branch in silence.
      const overwrite =
        assumeYes || (await confirm('Overwrite existing files?', true, 'refuse'))
      if (overwrite) {
        // Recompile in place rather than emptying the tree first.
        //
        // Deleting every framework path and re-installing was the old shape, and
        // it made `init` the one command that could destroy an install by
        // failing: an unwritable CLAUDE.md, met after 62 files had already been
        // unlinked, left the directories empty and the manifest claiming an
        // install. `update` writes the new output before sweeping what has no
        // source left, which is the same guarantee `sync` gives.
        totalCreated = 0
        totalSkipped = 0
        for (const ide of ides) {
          const adapter = await IDE_ADAPTERS[ide]()
          // Guarded like the main loop above, and for the same reason: this one
          // was not, so a re-entry over an orphaned install that failed on the
          // second target left 91 files on disk with no manifest and every
          // command dead-ended — the front door saying "not set up", `sync`
          // saying run `init`, `init` failing identically, `remove` refusing.
          let results: CopyResults
          try {
            results = await adapter.update(pkgRoot, projectRoot, stack, combinedRepoInfo, source)
          } catch (err) {
            failedTargets.push({ ide, message: (err as Error).message })
            continue
          }
          // `copied` too. Counting only `created` and `skipped` made this path
          // report "Created 0 files / Left 29 existing files untouched" over a
          // run that had just rewritten 78 of them — the summary asserting the
          // opposite of what happened, on the one path that exists to overwrite.
          totalCreated += results.created.length + results.copied.length
          totalSkipped += results.skipped.length
          for (const abs of [...results.created, ...results.copied, ...results.skipped, ...(results.visited ?? [])]) {
            produced.add(resolve(projectRoot, abs))
          }
          removedByReinit.push(...(results.deleted ?? []))
          for (const file of results.unreadable ?? []) {
            noteUnreadable(unreadable, file)
          }
        }
      }
    }

    // An agent of the user's compiles from `.opencastle/` now, under its own
    // name. Its original stayed beside the compiled one until the next sync
    // took it, so `sync --check` failed on the very install that made it.
    const keptAgentFolders = agentFolders(keptFramework)
    for (const a of foreign.agents) {
      const original = resolve(projectRoot, a.from)
      const folder = keptAgentFolders.find((f) => a.from.startsWith(`${f}/`))
      const compiled = folder && [...produced].some((p) => p !== original && relative(resolve(projectRoot, folder), p).startsWith(`${a.name}.`))
      if (compiled && !produced.has(original) && existsSync(original)) unlinkSync(original)
    }

    await writeLock(projectRoot, buildLock(source, { ides: ides as string[], stack, repoInfo: combinedRepoInfo }))
  } finally {
    source.dispose()
  }

  // ── Write manifest ──────────────────────────────────────────────
  const manifest = createManifest(pkg.version, ides[0], ides)
  manifest.managedPaths = allManagedPaths
  // Which co-owned configs this install brought into existence. The uninstall
  // cannot work it out later: a file holding only our servers looks the same
  // whether we wrote it or the user's copy was empty when we arrived, and
  // guessing deleted two committed files. `scaffoldMcpConfig` reports 'created'
  // for a merge into an existing file as well, so the answer has to come from
  // whether the path existed before the adapters ran.
  //
  // Merged with what a previous install recorded, never replaced. `init` over an
  // existing project finds the config already there and so records nothing — which
  // overwrote the true `[".mcp.json"]` with `[]` on the second run, and the
  // uninstall then left our own stub behind because it no longer knew the file was
  // ours. Found by the command matrix running `init` twice, not by a review round.
  //
  // Whether we created a file is a fact about the past. A later run cannot unlearn
  // it, and the only safe direction for the uninstall is to keep knowing.
  const createdNow = [...mcpConfigsBefore]
    .filter(([, existed]) => !existed)
    .map(([rel]) => rel)
    .filter((rel) => existsSync(resolve(projectRoot, rel)))
  manifest.createdConfigs = [...new Set([...createdConfigs, ...createdNow])]
  if (Object.keys(ownServers).length > 0) manifest.ownServers = ownServers
  // `installedAt` likewise: re-running `init` is a reconfigure, not a first
  // install, and resetting it threw away when the project actually adopted the tool.
  if (existing?.installedAt) manifest.installedAt = existing.installedAt
  manifest.stack = stack
  // Detected again now that the install exists, as `sync` will detect it. The
  // first detection ran before the MCP configs were written, so the record
  // differed from what the next sync saw and that sync rewrote the manifest —
  // a committed file changing on a run that changed nothing about the project.
  manifest.repoInfo = mergeStackIntoRepoInfo(await detectRepoInfo(projectRoot), stack)
  // Nothing it records changed: leave it, timestamp and all. A second `init`
  // rewrote `updatedAt`, a diff in a committed file from a run that changed
  // nothing — the same reason `sync` compares before it writes.
  if (!existing || manifestMeaning(manifest) !== manifestMeaning(existing)) {
    await writeManifest(projectRoot, manifest)
  }

  // ── Update .gitignore ───────────────────────────────────────────
  // Only local artefacts and .env; the generated config is meant to be committed.
  const envVars = requiredEnvVars(resolved, stack, combinedRepoInfo)
  const gitignoreResult = await updateGitignore(projectRoot)

  // ── The team's memory ───────────────────────────────────────────
  // Each target's compile wrote the lessons it loads and its memory hook.
  writeLessonRules(projectRoot, ides)
  const unreadableHook = memoryHooksDrift(projectRoot, ides, pkg.version).find((h) => h.unreadable)

  // ── Summary ─────────────────────────────────────────────────────
  console.log(`  ${c.green('✓')} Created ${c.bold(String(totalCreated))} files`)
  if (unreadableHook) {
    console.log(`  ${c.yellow('!')} ${unreadableHook.path} is not valid JSON, so the memory hook was not added — fix it and run npx opencastle sync`)
  }
  for (const { ide, message } of failedTargets) {
    console.log(`  ${c.red('✗')} ${IDE_LABELS[ide as IdeChoice] ?? ide} could not be installed:`)
    console.log(`     ${c.dim(message)}`)
    console.log(`     ${c.dim('Fix that, then run npx opencastle sync.')}`)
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
    // `--force` is not decoration. A plain `sync` short-circuits when nothing
    // has drifted, and the MCP config is a customizable path the drift checker
    // does not compare — so the servers were never added, and every command
    // reported the project healthy.
    //
    // The follow-up names what was actually skipped. This said "to add the MCP
    // servers" for every entry, and the list now also carries generated rule and
    // skill files, so a skipped `.cursor/rules/x.mdc` was explained in terms of a
    // feature that has nothing to do with it.
    if (why === 'outside') continue
    const isMcp = /(^|[/\\])(\.mcp\.json|mcp\.json|mcp_config\.json|opencode\.json|config\.toml)$/.test(name)
    console.log(
      `     ${c.dim(
        isMcp
          ? 'Fix the file, then run npx opencastle sync --force to add the MCP servers.'
          : 'Fix the file, then run npx opencastle sync --force to generate it.',
      )}`,
    )
  }
  if (gitignoreResult === 'created') {
    console.log(`  ${c.green('✓')} Created .gitignore with OpenCastle entries`)
  } else if (gitignoreResult === 'updated' || gitignoreResult === 'repaired') {
    console.log(`  ${c.green('✓')} Updated .gitignore with OpenCastle entries`)
  }
  if (gitignoreResult === 'repaired') {
      console.log(
        `  ${c.yellow('!')} Rewrote .gitignore's OpenCastle block and removed lines that were ` +
          `inside it; .gitignore.opencastle-backup holds what was there before.`,
      )
  }
  if (totalSkipped > 0) {
    const noun = totalSkipped === 1 ? 'file' : 'files'
    console.log(`  ${c.dim('→')} Left ${totalSkipped} existing ${noun} untouched`)
  }

  // Re-running `init` recompiles with `sync`'s sweep, and said nothing of what
  // the sweep removed; `sync` names every file.
  const removed = [...new Set(removedByReinit)].filter((rel) => !existsSync(resolve(projectRoot, rel)))
  if (removed.length > 0) {
    console.log(`\n  ${c.yellow('!')} Removed ${removed.length} file(s) no longer produced by any source:\n`)
    for (const rel of removed.slice(0, 10)) console.log(`     ${c.dim(rel)}`)
    if (removed.length > 10) console.log(`     ${c.dim(`… and ${removed.length - 10} more`)}`)
  }

  // What dropping a target took, and every file it left in the target's
  // folders, each with why it stayed: OpenCastle no longer compiles into them,
  // and what becomes of the files is a person's call.
  if (removedByDrop.length > 0) {
    const names = drop.ides.map((id) => IDE_LABELS[id]).join(', ')
    console.log(`\n  ${c.green('✓')} Removed ${removedByDrop.length} file(s) OpenCastle generated for ${names}:\n`)
    for (const rel of removedByDrop.slice(0, 10)) console.log(`     ${c.dim(rel)}`)
    if (removedByDrop.length > 10) console.log(`     ${c.dim(`… and ${removedByDrop.length - 10} more`)}`)
  }
  const keptByDrop = keptFiles(drop, adoptedAs()).filter(({ path }) => existsSync(resolve(projectRoot, path)))
  if (keptByDrop.length > 0) {
    const one = keptByDrop.length === 1
    console.log(
      `\n  ${c.yellow('!')} Kept ${keptByDrop.length} ${one ? 'file' : 'files'} in the ${drop.ides.map((id) => IDE_LABELS[id]).join(', ')} folders, which OpenCastle no longer compiles into:\n`,
    )
    for (const { path, why } of keptByDrop) console.log(`     ${c.bold(path)} ${c.dim(`(${why})`)}`)
    const copied = keptByDrop.some(({ why }) => why.includes('copied to'))
    console.log(`\n     ${c.dim(`OpenCastle leaves ${one ? 'it' : 'them'} as ${one ? 'it is' : 'they are'}.${copied ? ' The team compiles the copies in .opencastle/, so the originals can go.' : ''}`)}`)
  }
  if (drop.skipped.length > 0) {
    console.log(`\n  ${c.yellow('!')} Left alone, as a link or the manifest points elsewhere:\n`)
    for (const { path, why } of drop.skipped) console.log(`     ${c.bold(path)} ${c.dim(`(${why})`)}`)
  }

  // Files of the user's in a directory a target now owns. Left in place, so the
  // assistant keeps reading them today — but `sync` removes them, and
  // `sync --check` fails on them, so say so now rather than at the deletion.
  const theirs = [...inGeneratedDirs]
    .filter((abs) => !produced.has(abs) && existsSync(abs))
    .map((abs) => relative(projectRoot, abs).split('\\').join('/'))
  if (theirs.length > 0) {
    const one = theirs.length === 1
    const it = one ? 'it' : 'them'
    console.log(
      `\n  ${c.yellow('⚠')}  ${theirs.length} ${one ? 'file of yours is' : 'files of yours are'} in a directory OpenCastle generates:\n`,
    )
    for (const rel of theirs.slice(0, 10)) console.log(`     ${c.bold(rel)}`)
    if (theirs.length > 10) console.log(`     ${c.dim(`… and ${theirs.length - 10} more`)}`)
    console.log(`\n     ${c.dim(`The next sync removes ${it}; until then sync --check reports ${it}.`)}`)
    console.log(
      `     ${c.dim(`To keep ${it}, move ${it} into .opencastle/ (instructions/, skills/<name>/ or agents/),`)}`,
    )
    console.log(`     ${c.dim('and the next sync compiles it for every assistant.')}`)
  }

  // Name the root files that already existed and were merged rather than replaced.
  const mergedRoots: string[] = []
  for (const p of allManagedPaths.merged) {
    const abs = resolve(projectRoot, p)
    if (!existsSync(abs)) continue
    try {
      const text = await readFile(abs, 'utf8')
      if (stripManagedBlock(text).trim().length > 0) mergedRoots.push(p)
    } catch { /* not readable — nothing to claim */ }
  }
  // `sync` says both of these loudly; `init` said neither, so the one command
  // most likely to meet a pre-0.36 file was the one that replaced it in silence.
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
    console.log(`\n  ${c.yellow('⚠')}  Replaced ${adoptedRoots.length} file(s) generated by an earlier version:\n`)
    for (const p of new Set(adoptedRoots)) {
      const rel = relative(projectRoot, p)
      console.log(`     ${c.bold(rel)}`)
      console.log(`     ${c.dim('└')} ${c.dim(`previous contents kept as ${rel}.opencastle-backup`)}\n`)
    }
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
    console.log(`\n  ${c.yellow('⚠')}  ${new Set(staleRoots).size} file(s) still contain output from an earlier version:\n`)
    for (const p of new Set(staleRoots)) {
      console.log(`     ${c.bold(relative(projectRoot, p))}`)
      console.log(`     ${c.dim('└')} ${c.dim('your own writing comes first, so it was not replaced.')}\n`)
    }
  }

  if (mergedRoots.length > 0) {
    console.log(`  ${c.green('✓')} Merged into your existing ${mergedRoots.join(', ')}`)
    console.log(`    ${c.dim('your content is above the managed block and is never overwritten')}`)
  }

  // ── Env var notice + .env file generation ────────────────────
  const envCommitted = envVars.length > 0 && isTrackedByGit(projectRoot, '.env')
  if (envVars.length > 0) {
    console.log(`\n  ${c.yellow('⚠')}  Required environment variables for MCP servers:\n`)
    for (const { envVar, hint } of envVars) {
      console.log(`     ${c.bold(envVar)}`)
      console.log(`     ${c.dim('└')} ${c.dim(hint)}\n`)
    }

    // Offer to create .env if it doesn't exist
    const envPath = resolve(projectRoot, '.env')
    if (envCommitted) {
      // Some projects commit a `.env` of shared defaults. A placeholder there,
      // and the "commit what this wrote" below, is how a token gets pushed.
      console.log(`  ${c.yellow('⚠')}  .env is committed in this repository, so nothing was added to it — set these in your shell`)
    } else if (!dryRun && !existsSync(envPath)) {
      // `--yes` means every question, not most of them. This one blocked a TTY
      // run and any CI runner that keeps stdin open.
      const createEnv =
        assumeYes || (await confirm('Create a .env file with placeholders for these variables?', true))
      if (createEnv) {
        const { writeFile: writeEnvFile } = await import('node:fs/promises')
        const lines = envVars.map(({ envVar, hint }) => `# ${hint}\n${envVar}=\n`)
        await writeEnvFile(envPath, lines.join('\n') + '\n')
        console.log(`  ${c.green('✓')} Created .env with ${envVars.length} placeholder(s)`)
        console.log(`  ${c.dim('→')} Fill in the values, then reload your IDE\n`)
      }
    } else if (!dryRun && existsSync(envPath)) {
      // Check which vars are already in .env
      const envContent = await readFile(envPath, 'utf8')
      const missing = envVars.filter(({ envVar }) => !envContent.includes(envVar))
      if (missing.length > 0) {
        // `--yes` is documented as "accept the detected setup without asking",
        // and this was the one prompt that ignored it — so an interactive
        // `init --yes` still stopped, on a question that writes to .env.
        const appendEnv = assumeYes || (await confirm(`Append ${missing.length} missing variable(s) to .env?`, true))
        if (appendEnv) {
          const { appendFile } = await import('node:fs/promises')
          const lines = missing.map(({ envVar, hint }) => `# ${hint}\n${envVar}=\n`)
          await appendFile(envPath, '\n' + lines.join('\n'))
          console.log(`  ${c.green('✓')} Appended ${missing.length} placeholder(s) to .env`)
        }
      } else {
        console.log(`  ${c.green('✓')} All required variables found in .env`)
      }
    }
  }

  // ── OAuth setup guides ────────────────────────────────────────
  if (teamTools.includes('slack')) {
    console.log(`  ${c.cyan('📖')} Slack MCP requires a Slack App with a bot token.`)
    console.log(`     Setup guide: ${c.cyan('https://www.opencastle.dev/docs/plugins#slack')}\n`)
  }

  console.log(`\n  ${c.bold('Next steps:')}`)

  let step = 0
  // Reload window messages for relevant IDEs
  const RELOAD: Record<string, string> = {
    vscode: `${c.yellow('Reload VS Code window')} (Cmd+Shift+P → "Developer: Reload Window")`,
    cursor: `${c.yellow('Reload Cursor window')} to pick up the new rule files`,
    windsurf: `${c.yellow('Reload Windsurf window')} to pick up the new rule files`,
  }
  // One number per line. `step++` fired once for the whole group, so a
  // three-target install printed "1." three times and then "2.".
  for (const id of ides) {
    const line = RELOAD[id]
    if (!line) continue
    step++
    console.log(`  ${step}. ${line}`)
  }

  if (envVars.length > 0) {
    step++
    console.log(
      `  ${step}. Set the environment variable${envVars.length > 1 ? 's' : ''} listed above (${envCommitted ? 'in your shell — .env is committed here' : 'in .env or your shell'})`
    )
  }
  // The commands are namespaced, and a name nobody tells you is a name nobody
  // types. Only where `/oc:` is a slash command.
  const withCommands = ides.filter((id) => id === 'claude-code' || id === 'vscode')
  if (withCommands.length > 0) {
    step++
    const where = withCommands.map((id) => (id === 'vscode' ? 'Copilot Chat' : 'Claude Code')).join(' or ')
    console.log(
      `  ${step}. Type ${c.cyan(`/${COMMAND_NAMESPACE}:`)} in ${where} for OpenCastle's commands — ` +
        `${c.cyan(`/${COMMAND_NAMESPACE}:bootstrap-customizations`)} first on an existing codebase`,
    )
  }
  // Everything, not only `.opencastle/`: the generated config is committed on
  // purpose (the `.gitignore` block says so, and `doctor` checks it), and this
  // line was the one place that told people to commit the sources alone.
  step++
  console.log(`  ${step}. Commit what this wrote, .opencastle/ included — teammates get the same setup on clone`)
  step++
  console.log(`  ${step}. ${c.cyan('npx opencastle ci')} — fail a pull request whose generated config no longer matches`)

  // Name the assistants not yet being compiled for — the reason to come back.
  const configured = new Set(ides)
  const otherIdes = (Object.keys(IDE_ADAPTERS) as IdeChoice[]).filter((id) => !configured.has(id))
  if (otherIdes.length > 0) {
    console.log(`\n  ${c.dim('Also used by your team?')} ${c.cyan('npx opencastle init --customize')}`)
    console.log(`  ${c.dim(`compiles the same config for ${otherIdes.map((id) => IDE_LABELS[id]).join(', ')}`)}`)
  }
  console.log()

  closePrompts()

  // Non-zero when part of what was asked could not be done — and only then.
  //
  // `init` printed "✗ Cursor could not be installed" and exited 0, so a script read
  // success from an install missing a whole target. That is worth failing on.
  //
  // A config we could not *parse* is not. VS Code reads `mcp.json` as JSONC, so a
  // `//` comment in it is legal to the editor that owns the file and unparseable to
  // us; we name it, skip it, and install everything else. Exiting non-zero there
  // would make `init` fail permanently on a project that is not broken — which is
  // why CLAIM 5 asserts exit 0 for exactly that fixture, and why the first version
  // of this check was wrong.
  //
  // The list already carries which of the two it was: `unreadable` means we could
  // not read the file at all — a directory wearing its name, or permissions — and
  // that is a real gap in the install.
  const couldNotRead = unreadable.filter((e) => e.split('\u0000')[1] === 'unreadable')
  if (couldNotRead.length > 0 || failedTargets.length > 0) process.exit(1)
}

/** Name what is wrong with the team's sources, and stop before anything is written. */
function stopOnSources(issues: readonly TeamIssue[]): never {
  const errors = issues.filter((i) => i.level === 'error')
  console.error(`\n  ${c.red('✗')} The team's sources have ${errors.length} problem(s); nothing was written.\n`)
  for (const line of formatIssues(errors)) console.error(`    ${line}`)
  console.error('')
  closePrompts()
  process.exit(1)
}

function printIdesNote(note: TeamIssue): void {
  console.log('')
  for (const line of formatIssues([note])) console.log(`  ${c.yellow(line)}`)
}

/** Whether a folder is inside a Git repository. True when there is no git to ask. */
function insideGit(dir: string): boolean {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() === 'true'
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

/** Whether git tracks `rel` here. False outside a repository or without git. */
function isTrackedByGit(projectRoot: string, rel: string): boolean {
  try {
    execFileSync('git', ['-C', projectRoot, 'ls-files', '--error-unmatch', '--', rel], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
