import { resolve, relative, join, sep } from 'node:path'
import { mkdtempSync, rmSync, existsSync, statSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { readManifest } from './manifest.js'
import { IDE_ADAPTERS } from './adapters/index.js'
import { detectRepoInfo, mergeStackIntoRepoInfo } from './detect.js'
import { getMcpConfigRelPath, expectedTeamEntries, containerKeyFor } from './mcp.js'
import { parseMcpConfigText } from './mcp-file.js'
import { lessonsIndexDrift, LESSONS_INDEX } from './lessons.js'
import { isLessonRule, lessonRulesDrift } from './lessons-rules.js'
import { memoryHooksDrift } from './memory-hooks.js'
import { resolveStack, getIncludedMcpServers } from './stack-config.js'
import { auditMcpConfig, describeFindingUnder, remedyFor, isFailure, type TeamAuditContext } from './mcp-audit.js'
import { resolveSources, materialize, hasErrors, cliVersionOf, type CompileSource } from './layers.js'
import { parseVersion, compareVersions } from './version-range.js'
import { buildLock, serializeLock, LOCK_REL, priorTeam, priorIntegrations } from './lock.js'
import { pluginForServer } from '../orchestrator/plugins/index.js'
import { gitignoreNeedsRebuild } from './gitignore.js'
import {
  carriesLegacyBody,
  stripManagedBlock,
  hasManagedBlock,
  extractManagedBlock,
  countManagedBlocks,
  diagnoseManagedFile,
} from './managed-block.js'
import { c } from './prompt.js'
import { foreignSkills, skillFolders, foreignAgents, agentFolders } from './foreign-skills.js'
import { rootFileLink } from './root-files.js'
import { reportToGitHub, COMPARISON_FAILED } from './github-report.js'
import type { CliContext, IdeChoice, StackConfig } from './types.js'

/**
 * Drift detection for CI: compile to a scratch directory and compare.
 *
 * This is the check a compiler owes you. Generated assistant config drifts the
 * moment someone edits `.cursor/rules/foo.mdc` directly instead of the source,
 * or when the package is upgraded and nobody re-runs sync — and nothing tells
 * you, because a stale rule file still loads fine. Comparing against a fresh
 * compile is the only honest answer.
 */

/**
 * `outdated` is an MCP config holding a server entry still exactly as an
 * earlier release wrote it, whose default has since changed — a retired
 * package, an `@latest`, a shape the assistant cannot load. `sync` moves those
 * entries forward and leaves everything else in the file alone.
 *
 * `unreducible` is the state no command will change: a co-owned file holding
 * more than one block *and* a marker that pairs with nothing. It is drift, so
 * CI must fail — but the remedy is a person, and printing "Fix: opencastle
 * sync" beside it made the check permanently red on a command that by design
 * refuses to touch the file.
 */
export type DriftKind = 'missing' | 'changed' | 'extra' | 'unreducible' | 'outdated'

export interface Drift {
  ide: string
  path: string
  kind: DriftKind
  /**
   * Set on drift the MCP audit found. A broken server only a person can fix is
   * a reason for CI to fail, but not a reason for `sync` to recompile or for
   * the status line to say generated files are stale — neither is true of it.
   *
   * `team` is a problem in the team's own sources — a config that will not
   * parse, a baseline that is not installed, a policy the sources break. The
   * comparison cannot run until it is fixed, and `sync` refuses to compile.
   *
   * `foreign` is a skill or agent another tool wrote into a compiled folder, which
   * `sync` keeps by moving it into the team's sources (foreign-skills.ts).
   */
  origin?: 'mcp' | 'team' | 'version' | 'memory' | 'foreign'
  /** The classifier's own words, so the checker and `doctor` cannot diverge. */
  detail?: string
  /** What resolves it, per entry — these do not share a remedy. */
  fix?: string
}

export interface CheckReport {
  installed: boolean
  ides: string[]
  drift: Drift[]
  /** Files compared, for reporting scale. */
  checked: number
}

/** The plugin ids behind server keys, for an `opencastle add` line. */
function pluginIds(servers: string[]): string[] {
  return [...new Set(servers.flatMap((key) => pluginForServer(key)?.id ?? []))]
}

/** Every file under a directory, relative to it, sorted for stable output. */
function filesUnder(root: string): string[] {
  const out: string[] = []
  function walk(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name)
      if (entry.isDirectory()) walk(abs)
      // Anything that is not a directory, matching what the sweep collects. The
      // checker used `isFile()` and the adapters a bare `else`, so a symlink in
      // a framework directory was invisible to the check and deleted by the
      // sync — the one class the checker exists to warn about beforehand.
      else out.push(relative(root, abs).split(sep).join('/'))
    }
  }
  if (existsSync(root)) walk(root)
  return out.sort()
}

/**
 * Compare a generated file against a freshly compiled one.
 *
 * Root instruction files hold a managed block surrounded by the user's own
 * writing, and a clean compile has no user content — so comparing whole files
 * would report drift on every merged file forever. When both sides carry the
 * block, only the block is compared; the surrounding prose is the user's and is
 * none of the checker's business.
 */
function sameContent(freshPath: string, actualPath: string): boolean {
  try {
    const fresh = readFileSync(freshPath)
    const actual = readFileSync(actualPath)
    if (fresh.equals(actual)) return true

    const freshText = normaliseEndings(fresh.toString('utf8'))
    const actualText = normaliseEndings(actual.toString('utf8'))
    if (freshText === actualText) return true

    if (!hasManagedBlock(freshText)) return false

    // More than one block is drift even when the one we maintain is correct.
    // Comparing only the last let a duplicate — the shape a "keep both sides"
    // merge produces, now that generated config is committed — sit in the file
    // forever: the check was green, so `sync` short-circuited, so the collapse
    // that would have healed it never ran. The invariant has to be visible to
    // the command, not just enforced inside the writer.
    if (countManagedBlocks(actualText) !== countManagedBlocks(freshText)) return false



    const freshBlock = extractManagedBlock(freshText)
    const actualBlock = extractManagedBlock(actualText)
    return freshBlock !== null && freshBlock === actualBlock
  } catch {
    return false
  }
}

/**
 * Line endings are git's business, not the compiler's.
 *
 * Git for Windows defaults to `core.autocrlf=true`, so a checkout there converts
 * every committed file to CRLF while the compiler always writes LF. Byte
 * comparison therefore reported every single generated file as drifted, on every
 * run, with no way to make it pass. This is new exposure: until the generated
 * config was committed, git never touched it.
 */
export function normaliseEndings(text: string): string {
  return text.replace(/\r\n/g, '\n')
}

/**
 * Compare one managed path — a file or a directory tree — between the freshly
 * compiled output and the project.
 */
function comparePath(
  managedPath: string,
  freshRoot: string,
  projectRoot: string,
  ide: string,
  drift: Drift[],
  owns?: (_rel: string) => boolean,
): number {
  const fresh = resolve(freshRoot, managedPath)
  const actual = resolve(projectRoot, managedPath)

  // A path the compiler did not produce cannot have drifted.
  if (!existsSync(fresh)) return 0

  if (statSync(fresh).isDirectory()) {
    let checked = 0
    const generated = filesUnder(fresh)
    for (const rel of generated) {
      const f = join(fresh, rel)
      const a = join(actual, rel)
      const shown = `${managedPath.replace(/\/$/, '')}/${rel}`
      // The compile runs in an empty directory with no lessons, so its lessons
      // rule says there are none. The rule is held to the project's lessons
      // below, like the index; compared here, every project with a lesson
      // drifted after every sync.
      if (isLessonRule(shown)) continue
      checked++
      if (!existsSync(a)) {
        drift.push({ ide, path: shown, kind: 'missing' })
        continue
      }
      // Guarded like the merged-root branch below. `sameContent` catches its
      // own read failure and returns false, which turns "I could not read it"
      // into "it drifted" — so a directory wearing a generated file's name was
      // reported as an ordinary edit, `sync` was prescribed, `sync` exited 1 on
      // the same path, and `doctor` called the project healthy throughout.
      try {
        readFileSync(a)
      } catch (err) {
        drift.push({
          ide,
          path: shown,
          kind: 'unreducible',
          detail: `cannot be read — ${(err as Error).message}`,
          fix: 'fix the permissions or replace the path; this one needs a person',
        })
        continue
      }
      if (!sameContent(f, a)) drift.push({ ide, path: shown, kind: 'changed' })
    }
    // `update` deletes each framework directory before recompiling, so a file
    // someone dropped in by hand disappears on the next sync with no warning.
    // Reporting it as drift is the warning.
    const expected = new Set(generated)
    for (const rel of filesUnder(actual)) {
      if (expected.has(rel)) continue
      const shown = `${managedPath.replace(/\/$/, '')}/${rel}`
      // A file the target shares the directory with someone over — their own
      // prompt beside ours in `.github/prompts/` — is not drift.
      if (owns && !owns(shown)) continue
      // The lessons rule sits among compiled rules but is derived from the
      // lessons, and checked against them below.
      if (isLessonRule(shown)) continue
      drift.push({ ide, path: shown, kind: 'extra' })
    }
    return checked
  }

  if (!existsSync(actual)) {
    drift.push({ ide, path: managedPath, kind: 'missing' })
  } else if (!sameContent(fresh, actual)) {
    // Keyed on the state, not on `fixable`.
    //
    // `fixable` answers "can the *structure* be reduced". Using it to classify
    // *content* drift conflated two questions: a file with one block and one
    // stray marker is unreducible as a structure but its block resyncs
    // perfectly, so a stale body in it was reported as "no command will change
    // these" — and one `sync` changed it. Only a file the writer will not touch
    // at all belongs in that category.
    // A file we cannot read is drift only a person can clear, not a crash.
    let actualText: string
    try {
      actualText = readFileSync(actual, 'utf8')
    } catch (err) {
      drift.push({
        ide,
        path: managedPath,
        kind: 'unreducible',
        detail: `cannot be read — ${(err as Error).message}`,
        fix: 'fix the permissions or replace the file; this one needs a person',
      })
      return 1
    }
    const diagnosis = diagnoseManagedFile(actualText)
    drift.push({
      ide,
      path: managedPath,
      kind:
        diagnosis.state === 'unreducible' || diagnosis.state === 'severed'
          ? 'unreducible'
          : 'changed',
      ...((diagnosis.state === 'unreducible' || diagnosis.state === 'severed') && {
        detail: diagnosis.detail,
        fix: diagnosis.fix,
      }),
    })
  }
  return 1
}

export async function buildCheckReport(pkgRoot: string, projectRoot: string): Promise<CheckReport> {
  const manifest = await readManifest(projectRoot)
  if (!manifest) return { installed: false, ides: [], drift: [], checked: 0 }

  const ides = (manifest.ides?.length ? manifest.ides : [manifest.ide]).filter(
    (id): id is IdeChoice => id in IDE_ADAPTERS,
  )

  const stack: StackConfig = resolveStack({ ...manifest, ides })
  const repoInfo = manifest.repoInfo ?? mergeStackIntoRepoInfo(await detectRepoInfo(projectRoot), stack)

  // An older OpenCastle than the one that compiled the project cannot say
  // whether the project is right: its output is not the project's. Comparing
  // anyway reported every changed file and prescribed a `sync` that refuses.
  {
    const running = cliVersionOf(pkgRoot)
    const mine = parseVersion(running)
    const theirs = parseVersion(manifest.version)
    if (mine && theirs && compareVersions(mine, theirs) < 0) {
      return {
        installed: true,
        ides,
        checked: 0,
        drift: [
          {
            ide: 'all',
            path: '.opencastle/manifest.json',
            kind: 'unreducible',
            origin: 'version',
            detail: `compiled by OpenCastle ${manifest.version}; this is ${running}, so nothing was compared`,
            fix: `run the project's version — npx opencastle@${manifest.version} sync --check, or add opencastle to devDependencies`,
          },
        ],
      }
    }
  }

  // The team's layers, resolved exactly as `sync` resolves them. A problem in
  // them — a baseline not installed, a config that does not parse, a server
  // the policy forbids — means there is nothing to compare against: say that,
  // once, instead of reporting every generated file as drifted.
  const resolved = resolveSources({ pkgRoot, projectRoot, stack, repoInfo })
  if (hasErrors(resolved)) {
    return {
      installed: true,
      ides,
      checked: 0,
      drift: resolved.issues
        .filter((i) => i.level === 'error')
        .map((i) => ({
          ide: 'all',
          path: i.where,
          kind: 'unreducible' as const,
          detail: i.message,
          fix: i.fix ?? 'fix it, then run npx opencastle sync',
          origin: 'team' as const,
        })),
    }
  }
  const source = materialize(resolved, pkgRoot, ...priorTeam(projectRoot))
  try {
    return await compareProject(pkgRoot, projectRoot, ides, stack, repoInfo, source)
  } finally {
    source.dispose()
  }
}

async function compareProject(
  pkgRoot: string,
  projectRoot: string,
  ides: IdeChoice[],
  stack: StackConfig,
  repoInfo: ReturnType<typeof mergeStackIntoRepoInfo>,
  source: CompileSource,
): Promise<CheckReport> {
  const { resolved } = source
  const drift: Drift[] = []
  let checked = 0
  // The servers a rebuild keeps, so what the MCP audit predicts is what `sync` does.
  const included = getIncludedMcpServers(stack, repoInfo)

  for (const ide of ides) {
    const adapter = await IDE_ADAPTERS[ide]()
    const scratch = mkdtempSync(join(tmpdir(), `opencastle-check-${ide}-`))
    try {
      await adapter.install(pkgRoot, scratch, stack, repoInfo, source)
      // Framework and merged paths are compared. Customizable paths are the
      // user's by design — reporting those as drift would make the check useless.
      // Merged paths must be included or the root instruction file, the one file
      // most likely to be edited by hand, would be the only thing never checked.
      const managed = adapter.getManagedPaths()
      for (const managedPath of [...managed.framework, ...(managed.merged ?? [])]) {
        // A root file that is a link to another selected target's root file is
        // that target's to write and is compared there; one leading out of the
        // project is not written at all (root-files.ts).
        if (
          (managed.merged ?? []).includes(managedPath) &&
          rootFileLink(projectRoot, resolve(projectRoot, managedPath), ides).kind !== 'own'
        ) continue
        checked += comparePath(managedPath, scratch, projectRoot, ide, drift, adapter.ownsFile
          ? (rel) => adapter.ownsFile!(rel, projectRoot)
          : undefined)
      }
      // Output an earlier release left where this one no longer writes — a
      // stale `/bug-fix` beside `/oc:bug-fix`. The next sync removes it.
      for (const rel of adapter.getLegacyOutputs?.(projectRoot) ?? []) {
        const detail = 'written by a release before the oc: namespace'
        // A legacy prompt inside a compared directory is already reported.
        const seen = drift.find((d) => d.ide === ide && d.path === rel)
        if (seen) seen.detail = detail
        else drift.push({ ide, path: rel, kind: 'extra', detail })
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }

  // A skill another tool wrote into a compiled folder is not swept: `sync`
  // makes it the team's (foreign-skills.ts). Still drift, since the other
  // assistants lack it until then, but it is not "removed on the next sync".
  {
    const framework = (await Promise.all(ides.map(async (ide) => (await IDE_ADAPTERS[ide]()).getManagedPaths().framework))).flat()
    for (const skill of foreignSkills(projectRoot, skillFolders(framework), new Set(resolved.items.keys()))) {
      for (const d of drift) {
        if (d.kind !== 'extra' || (d.path !== skill.from && !d.path.startsWith(`${skill.from}/`))) continue
        d.origin = 'foreign'
        d.detail = `added by another tool — sync moves it into .opencastle/skills/${skill.name}/`
      }
    }
    for (const agent of foreignAgents(projectRoot, agentFolders(framework), new Set(resolved.items.keys()))) {
      for (const d of drift) {
        if (d.kind !== 'extra' || d.path !== agent.from) continue
        d.origin = 'foreign'
        d.detail = `added by another tool — sync moves it into .opencastle/agents/${agent.name}.agent.md`
      }
    }
  }

  // The lock: what every assistant is given, as `sync` would record it now.
  // Compared like any generated file, because it is one — a stale lock is a
  // review of something other than what was compiled.
  {
    const expected = serializeLock(buildLock(source, { ides, stack, repoInfo }))
    const abs = resolve(projectRoot, LOCK_REL)
    checked++
    if (!existsSync(abs)) {
      drift.push({ ide: 'all', path: LOCK_REL, kind: 'missing', detail: 'records what every assistant is given; sync writes it' })
    } else {
      let actual: string | null = null
      try {
        actual = normaliseEndings(readFileSync(abs, 'utf8'))
      } catch (err) {
        drift.push({
          ide: 'all',
          path: LOCK_REL,
          kind: 'unreducible',
          detail: `cannot be read — ${(err as Error).message}`,
          fix: 'fix the permissions or delete the file, then run npx opencastle sync; this one needs a person',
        })
      }
      if (actual !== null && actual !== expected) {
        drift.push({ ide: 'all', path: LOCK_REL, kind: 'changed', detail: 'does not match what the sources compile to' })
      }
    }
  }

  // A whole instruction set from an older release, sitting above our block.
  //
  // `sameContent` compares the block and finds it correct, so this passed the
  // documented CI gate while `doctor` failed on the same file — two full sets
  // of instructions the assistant reads, the stale one naming personas the
  // upgrade had just deleted. Reported here as needing a person, because only
  // they can tell where their own writing ends.
  {
    const manifestForRoots = await readManifest(projectRoot)
    if (manifestForRoots) {
      const { resolveManagedPaths } = await import('./managed-paths.js')
      for (const rel of (await resolveManagedPaths(manifestForRoots)).merged) {
        const abs = resolve(projectRoot, rel)
        if (!existsSync(abs)) continue
        let text: string
        try {
          text = readFileSync(abs, 'utf8')
        } catch {
          continue
        }
        // Only when the structure is otherwise clean, which is how `doctor`
        // asks it. A torn file's residue is *this* release's body orphaned by a
        // missing end marker, not an older release's — reporting it here called
        // it "from an older OpenCastle release" and re-flagged a state the torn
        // diagnosis already owns.
        // Structural damage first, so the gate sees the states `doctor` fails
        // on. `comparePath` only ever classifies a file whose *content* it has
        // already found to differ, so a torn root file with a perfectly correct
        // block passed CI while `doctor` exited 1 naming it — the same hole
        // that was closed for `.gitignore` one file over.
        // `unreducible` only — two blocks the tool will not reduce, which is
        // real harm the assistant reads. A lone stray marker is *not* gated
        // here: the commonest way to get one is a file documenting the
        // convention, and failing CI on that would be a red the user could
        // only clear by deleting their own documentation. `doctor` warns and
        // names it, which is the right weight for something that breaks
        // nothing.
        const diagnosis = diagnoseManagedFile(text)
        // `severed` too: nothing will be written to that file until a person
        // acts, so CI must not pass over it. `torn` stays out — an intact block
        // beside a documented marker breaks nothing.
        if (diagnosis.state === 'unreducible' || diagnosis.state === 'severed') {
          if (!drift.some((d) => d.path === rel)) {
            drift.push({
              ide: 'all',
              path: rel,
              kind: 'unreducible',
              detail: diagnosis.detail,
              fix: diagnosis.fix,
            })
          }
          continue
        }
        if (diagnosis.state !== 'clean') continue
        if (!carriesLegacyBody(stripManagedBlock(text))) continue
        if (drift.some((d) => d.path === rel)) continue
        drift.push({
          ide: 'all',
          path: rel,
          kind: 'unreducible',
          detail: 'contains a whole instruction set from an older OpenCastle release,' +
            ' above the managed block',
          fix: 'delete the generated text above the OpenCastle block — it is superseded,' +
            ' and only you can tell where your own writing ends',
        })
      }
    }
  }

  // `.gitignore`, through the one function every surface reads.
  //
  // This section used to reproduce the diagnosis itself — a content comparison
  // here, a structural one there, an `unreducible` arm, a `severed` arm — and
  // each piece disagreed with `doctor` in a different way. Our block there is a
  // constant, so every difference is fixed by rebuilding it and there is
  // nothing a person has to resolve: one question, one answer, ordinary drift.
  {
    const gi = resolve(projectRoot, '.gitignore')
    const inGitRepo = existsSync(resolve(projectRoot, '.git'))
    if (inGitRepo) {
      if (!existsSync(gi)) {
        drift.push({
          ide: 'all',
          path: '.gitignore',
          kind: 'missing',
          detail: '.env and the run artefacts are not ignored without it',
        })
      } else {
        try {
          const why = gitignoreNeedsRebuild(readFileSync(gi, 'utf8'))
          if (why) drift.push({ ide: 'all', path: '.gitignore', kind: 'changed', detail: why })
        } catch (err) {
          drift.push({
            ide: 'all',
            path: '.gitignore',
            kind: 'unreducible',
            detail: `cannot be read — ${(err as Error).message}`,
            fix: 'fix the permissions or replace the file; this one needs a person',
          })
        }
      }
    }
  }

  // The MCP configs, which `doctor` opens and parses and this gate did not.
  // A `.mcp.json` that is a directory left `doctor` red and CI green — the same
  // split closed for `.gitignore`, on the other customizable path.
  {
    const seen = new Set<string>()
    const definedIn = Object.fromEntries([...resolved.servers.values()].map((s) => [s.key, s.where]))
    const teamFor = (ide: IdeChoice): TeamAuditContext => ({
      expected: expectedTeamEntries(source.mcp, ide),
      definedIn,
      retired: source.mcp.retired,
      blocked: resolved.blocked,
      policy: resolved.policy,
    })
    for (const ide of ides) {
      const rel = getMcpConfigRelPath(ide as IdeChoice)
      if (seen.has(rel)) continue
      seen.add(rel)
      const abs = resolve(projectRoot, rel)
      const team = teamFor(ide)
      // `existsSync` is false both for a file that is absent and for one whose
      // parent we cannot read, and only the first is a reason to skip. Asking
      // for the stat separates them: an error here is a fault to report, not an
      // absence to pass over. This is the twin of the skill-matrix guard below.
      if (!existsSync(abs)) {
        try {
          statSync(abs)
        } catch (err) {
          const e = err as { code?: string }
          if (e.code === 'EACCES' || e.code === 'EPERM') {
            drift.push({
              ide,
              path: rel,
              kind: 'unreducible',
              detail: `cannot be read — ${(err as Error).message}`,
              fix: `fix the permissions on ${rel}, then run npx opencastle sync; this one needs a person`,
            })
            continue
          }
        }
        // No config is fine until the team defines servers every assistant
        // should have: then the file is output `sync` owes.
        const owed = Object.keys(team.expected)
        if (owed.length > 0) {
          drift.push({ ide, path: rel, kind: 'outdated', detail: `the team's servers sync writes: ${owed.join(', ')}`, fix: 'npx opencastle sync', origin: 'mcp' })
        }
        continue
      }
      let parsed: unknown
      try {
        parsed = parseMcpConfigText(readFileSync(abs, 'utf8'), rel)
      } catch (err) {
        drift.push({
          ide,
          path: rel,
          kind: 'unreducible',
          detail: `cannot be read — ${(err as Error).message}`,
          fix: `fix or delete ${rel}, then run npx opencastle sync; this one needs a person`,
        })
        continue
      }
      // What the servers in it launch, read by the same audit `doctor` runs, so
      // the two cannot disagree: `doctor` failed on a remote server Claude Code
      // never loads while this reported every file matching its source, and CI —
      // the one place a team would see it — stayed green.
      const audit = auditMcpConfig(parsed, ide as IdeChoice, included, team, priorIntegrations(projectRoot, rel))
      // Everything `sync` would change in the file, in one entry: entries it
      // moves forward, and plugin servers the stack dropped, which it deletes.
      // Leaving the second out let `doctor` say "sync removes it" while this
      // passed and `sync` short-circuited — a remedy that did nothing.
      const teamKeys = new Set(Object.keys(team.expected))
      const container = (parsed as Record<string, unknown> | null)?.[containerKeyFor(ide as IdeChoice)]
      const present = new Set(container && typeof container === 'object' ? Object.keys(container as object) : [])
      const pluginOutdated = audit.outdated.filter((k) => !teamKeys.has(k))
      const teamMissing = audit.outdated.filter((k) => teamKeys.has(k) && !present.has(k))
      const teamDiffers = audit.outdated.filter((k) => teamKeys.has(k) && present.has(k))
      const changes = [
        pluginOutdated.length > 0 ? `still an earlier OpenCastle default: ${pluginOutdated.join(', ')}` : '',
        teamMissing.length > 0 ? `missing the team's servers, which sync adds: ${teamMissing.join(', ')}` : '',
        teamDiffers.length > 0 ? `not as the team config defines them, so sync writes: ${teamDiffers.join(', ')}` : '',
        audit.removed.length > 0
          ? `not in this project's stack, so sync removes: ${audit.removed.join(', ')} ` +
            `(npx opencastle add ${pluginIds(audit.removed).join(' ')} keeps them)`
          : '',
        audit.blockedByPolicy.length > 0
          ? `sync removes ${audit.blockedByPolicy
              .map((k) => `${k} (${resolved.blocked.get(k) ?? resolved.blocked.get(pluginForServer(k)?.mcpServerKey ?? k) ?? "refused by the team's MCP policy"})`)
              .join(', ')}`
          : '',
        audit.retired.length > 0 ? `no longer defined by any team layer, so sync removes: ${audit.retired.join(', ')}` : '',
      ].filter(Boolean)
      if (changes.length > 0) {
        drift.push({ ide, path: rel, kind: 'outdated', detail: changes.join('; '), fix: 'npx opencastle sync', origin: 'mcp' })
      }
      // Failures `sync` will not clear — an entry someone edited, or their own.
      // Unpinned ones are warnings in `doctor` and are not drift here either.
      const stuck = audit.findings.filter((f) => isFailure(f, resolved.policy) && f.sync === 'keeps')
      if (stuck.length > 0) {
        drift.push({
          ide,
          path: rel,
          kind: 'unreducible',
          detail: stuck.map((f) => describeFindingUnder(f, resolved.policy)).join('; '),
          fix: remedyFor(stuck, rel),
          origin: 'mcp',
        })
      }
    }
  }

  // The skill matrix — the third customizable path, and the third instance of
  // this same split. `doctor` opens and parses it; the gate never did.
  //
  // Not gated on `existsSync`, which is the mistake the guard above still makes.
  // `existsSync` is false for a file inside a directory we cannot read, so
  // `chmod 000 .opencastle/agents` skipped the check entirely and the gate
  // printed "✓ 79 generated files match their sources" over a tree where `sync`,
  // `init` and `doctor`'s own remedy all exit 1. A green CI on a broken install.
  {
    const holder = resolve(projectRoot, '.opencastle', 'agents')
    const matrix = resolve(holder, 'skill-matrix.json')
    let unreadableHolder: Error | null = null
    if (existsSync(holder)) {
      try {
        readdirSync(holder)
      } catch (err) {
        unreadableHolder = err as Error
      }
    }
    if (unreadableHolder) {
      drift.push({
        ide: 'all',
        path: '.opencastle/agents/',
        kind: 'unreducible',
        detail: `cannot be read — ${unreadableHolder.message}`,
        fix: 'fix the permissions on .opencastle/agents/, then run npx opencastle sync; this one needs a person',
      })
    } else if (existsSync(matrix)) {
      try {
        JSON.parse(readFileSync(matrix, 'utf8'))
      } catch (err) {
        drift.push({
          ide: 'all',
          path: '.opencastle/agents/skill-matrix.json',
          kind: 'unreducible',
          detail: `cannot be read — ${(err as Error).message}`,
          fix: 'fix or delete the file, then run npx opencastle sync; this one needs a person',
        })
      }
    }
  }

  // The lessons index, compiled from `.opencastle/lessons/` by `sync`. Two
  // branches that each add a lesson merge cleanly; the index they both touched
  // is what this catches, and `sync` rebuilds it.
  {
    const why = lessonsIndexDrift(resolve(projectRoot, '.opencastle'))
    if (why) drift.push({ ide: 'all', path: `.opencastle/${LESSONS_INDEX}`, kind: 'outdated', detail: why, fix: 'npx opencastle sync' })
  }

  // The team's memory: the lessons rule each assistant loads, derived from the
  // lessons like the index, and the hook that shares what agents remember.
  for (const d of lessonRulesDrift(projectRoot, ides)) {
    drift.push({ ide: d.ide, path: d.path, kind: 'outdated', detail: d.detail, fix: 'npx opencastle sync', origin: 'memory' })
  }
  for (const d of memoryHooksDrift(projectRoot, ides, cliVersionOf(pkgRoot))) {
    drift.push(
      d.unreadable
        ? { ide: d.ide, path: d.path, kind: 'unreducible', detail: d.detail, fix: 'fix the JSON, then run npx opencastle sync; this one needs a person', origin: 'memory' }
        : { ide: d.ide, path: d.path, kind: 'outdated', detail: d.detail, fix: 'npx opencastle sync', origin: 'memory' },
    )
  }

  // A manifest that parses but names no target this release knows is not a
  // clean project — `sync` exits 1 on it. Reporting "0 generated files match
  // their sources across 0 targets" is an assertion that cannot fail, and it
  // turned the drift gate into a silent pass over an install with 78 files on
  // disk.
  if (ides.length === 0) {
    drift.push({
      ide: 'all',
      path: '.opencastle/manifest.json',
      kind: 'unreducible',
      detail: 'names no target this release recognises, so nothing could be compared',
      fix: 'fix the "ides" field, or re-run npx opencastle init; this one needs a person',
    })
  }

  return { installed: true, ides, drift, checked }
}

function render(report: CheckReport): void {
  if (!report.installed) {
    console.error(`\n  ${c.red('✗')} No OpenCastle installation found here.`)
    console.error(`  ${c.dim('Run')} ${c.cyan('npx opencastle init')} ${c.dim('first.')}\n`)
    return
  }

  if (report.drift.length === 0) {
    console.log(
      `\n  ${c.green('✓')} ${report.checked} generated file${report.checked === 1 ? '' : 's'} ` +
        `match their sources across ${report.ides.length} target${report.ides.length === 1 ? '' : 's'}.\n`,
    )
    return
  }

  const missing = report.drift.filter((d) => d.kind === 'missing')
  const changed = report.drift.filter((d) => d.kind === 'changed')
  const extra = report.drift.filter((d) => d.kind === 'extra')
  const outdated = report.drift.filter((d) => d.kind === 'outdated')
  const unreducible = report.drift.filter((d) => d.kind === 'unreducible')

  // A broken MCP server nobody generated is not a file that "differs from its
  // source"; say what it is when it is all there is.
  const mcpOnly = report.drift.every((d) => d.origin === 'mcp' && d.kind === 'unreducible')
  const teamOnly = report.drift.every((d) => d.origin === 'team')
  const olderCli = report.drift.some((d) => d.origin === 'version')
  console.log(
    olderCli
      ? `\n  ${c.red('✗')} This OpenCastle is older than the one that compiled the project.\n`
      : teamOnly
      ? `\n  ${c.red('✗')} The team's sources have ${report.drift.length} problem(s), so nothing could be compared.\n`
      : mcpOnly
        ? `\n  ${c.red('✗')} ${report.drift.length} MCP config(s) have a server only a person can fix.\n`
        : `\n  ${c.red('✗')} ${report.drift.length} file(s) differ from their sources.\n`,
  )

  // The lock is not edited by anyone; when it differs, the sources moved and
  // nobody has synced. Filed under "edited in place" it told people they had
  // an edit to lose.
  //
  // The lessons index is the same kind of thing: compiled from
  // `.opencastle/lessons/` and stale until `sync` runs. It was filed under "MCP
  // servers sync would change", which it has nothing to do with.
  const lessonsIndex = `.opencastle/${LESSONS_INDEX}`
  // The lessons each assistant loads follow the index; the memory hook is
  // neither a source nor an MCP server, and says so.
  const lockDrift = [
    ...[...changed, ...missing].filter((d) => d.path === LOCK_REL),
    ...outdated.filter((d) => d.path === lessonsIndex || isLessonRule(d.path)),
  ]
  const hookDrift = outdated.filter((d) => d.origin === 'memory' && !isLessonRule(d.path))
  const outdatedMcp = outdated.filter((d) => d.path !== lessonsIndex && d.origin !== 'memory')
  const changedFiles = changed.filter((d) => d.path !== LOCK_REL)
  const missingFiles = missing.filter((d) => d.path !== LOCK_REL)
  if (lockDrift.length > 0) {
    console.log(`  ${c.bold('Sources changed since the last sync')}`)
    for (const d of lockDrift) console.log(`    ${c.yellow('~')} ${d.path} ${c.dim(`(${d.detail ?? d.kind})`)}`)
    console.log('')
  }
  if (changedFiles.length > 0) {
    console.log(`  ${c.bold('Differs from a fresh compile')} ${c.dim('(an edit here is lost on the next sync — make it in .opencastle/)')}`)
    for (const d of changedFiles) console.log(`    ${c.yellow('~')} ${d.path} ${c.dim(`(${d.ide})`)}`)
    console.log('')
  }
  if (missingFiles.length > 0) {
    console.log(`  ${c.bold('Never generated')}`)
    for (const d of missingFiles) console.log(`    ${c.red('-')} ${d.path} ${c.dim(`(${d.ide})`)}`)
    console.log('')
  }
  const kept = extra.filter((d) => d.origin === 'foreign')
  const swept = extra.filter((d) => d.origin !== 'foreign')
  if (kept.length > 0) {
    console.log(`  ${c.bold('Skills and agents another tool added')} ${c.dim('(the next sync keeps them: moved into .opencastle/ and compiled for every assistant)')}`)
    for (const d of kept) console.log(`    ${c.green('+')} ${d.path} ${c.dim(`(${d.ide})`)}`)
    console.log('')
  }
  if (swept.length > 0) {
    console.log(`  ${c.bold('Not produced by any source')} ${c.dim('(removed on the next sync)')}`)
    for (const d of swept) console.log(`    ${c.red('+')} ${d.path} ${c.dim(`(${d.ide}${d.detail ? ` — ${d.detail}` : ''})`)}`)
    console.log('')
  }

  if (hookDrift.length > 0) {
    console.log(`  ${c.bold('The memory hook')} ${c.dim('(it shares what agents remember about the project when a session ends)')}`)
    for (const d of hookDrift) console.log(`    ${c.yellow('~')} ${d.path} ${c.dim(`(${d.detail})`)}`)
    console.log('')
  }

  if (outdatedMcp.length > 0) {
    console.log(
      `  ${c.bold('MCP servers sync would change')} ${c.dim('(integration defaults move forward, team servers are written as defined; entries you added or edited stay yours)')}`,
    )
    for (const d of outdatedMcp) {
      console.log(`    ${c.yellow('~')} ${d.path} ${c.dim(`(${d.ide})`)}`)
      if (d.detail) console.log(`      ${c.dim(d.detail)}`)
    }
    console.log('')
  }

  if (unreducible.length > 0) {
    console.log(`  ${c.bold('Needs a person')} ${c.dim('(no command will change these)')}`)
    // The classifier's sentence, not a second one written here. The hard-coded
    // line said "more than one block" about files that had exactly one, while
    // `doctor` — reading the same classifier — described them correctly.
    // Per entry, including the remedy. A single trailing sentence was printed
    // for every state here — "keep one start/end pair" over a file whose
    // problem was a superseded instruction set — which is the same hard-coded
    // wording that told users a file held more than one block when it held one.
    for (const d of unreducible) {
      console.log(`    ${c.red('!')} ${d.path} ${c.dim(`(${d.ide})`)}`)
      if (d.detail) console.log(`      ${c.dim(d.detail)}`)
      if (d.fix) console.log(`      ${c.dim(`→ ${d.fix}`)}`)
    }
    console.log('')
  }

  // Only when something here is actually fixable by it. `sync` was printed
  // unconditionally, so a file the writer refuses to touch produced a red check
  // recommending the command that refuses — CI red forever on a no-op.
  if (report.drift.length > unreducible.length && unreducible.length > 0) {
    // Both kinds: `sync` alone may not clear the rest — the lock, for one, is
    // held back while an MCP config cannot be read.
    console.log(`  ${c.bold('Fix:')} ${c.dim('the ones that need a person first, then')} ${c.cyan('npx opencastle sync')}`)
    console.log(`  ${c.dim('To keep an edit, move it into .opencastle/ instead — that directory is yours.')}\n`)
  } else if (report.drift.length > unreducible.length) {
    console.log(`  ${c.bold('Fix:')} ${c.cyan('npx opencastle sync')}`)
    console.log(`  ${c.dim('To keep an edit, move it into .opencastle/ instead — that directory is yours.')}\n`)
  } else {
    console.log(`  ${c.bold('Fix:')} ${c.dim('by hand — see above, then run')} ${c.cyan('npx opencastle doctor')}\n`)
  }
}

/** Exits non-zero on drift so CI fails. */
export async function runCheck({ pkgRoot, args }: CliContext): Promise<void> {
  let report: CheckReport
  try {
    report = await buildCheckReport(pkgRoot, process.cwd())
  } catch (err) {
    // A comparison that could not run is a finding, reported like any other —
    // and reported as one only a person can clear, because `sync` fails on the
    // same path. The bare exception that used to come out here exited 1 with no
    // verdict, no remedy, and (with `--json`) no JSON at all, so a CI consumer
    // got a parse error instead of a report.
    const failure: CheckReport = {
      installed: true,
      ides: [],
      checked: 0,
      drift: [
        {
          ide: 'all',
          path: (err as Error).message,
          kind: 'unreducible',
          detail: COMPARISON_FAILED,
          fix: 'fix the path named above, then run npx opencastle sync; this one needs a person',
        },
      ],
    }
    if (args.includes('--json')) console.log(JSON.stringify(failure, null, 2))
    else render(failure)
    reportToGitHub(failure, process.cwd(), { json: args.includes('--json') })
    process.exit(1)
  }

  if (args.includes('--json')) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    render(report)
  }
  // On GitHub Actions only: annotations on the files in the pull request, and a
  // table on the run's summary page. Everywhere else this is a no-op.
  reportToGitHub(report, process.cwd(), { json: args.includes('--json') })

  if (!report.installed || report.drift.length > 0) process.exit(1)
}
