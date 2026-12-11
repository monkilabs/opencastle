import { accessSync, constants, existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { IDE_ADAPTERS } from './adapters/index.js'
import { filesUnderDir } from './adapters/single-file-base.js'
import { mergeStackIntoRepoInfo } from './detect.js'
import { resolveSources, materialize, hasErrors, cliVersionOf } from './layers.js'
import { LESSON_RULES, lessonRulesDrift } from './lessons-rules.js'
import { priorTeam, priorIntegrations } from './lock.js'
import { stripManagedBlockFromFile } from './managed-block.js'
import { resolveManagedPaths, declaredManagedPaths, ownerOf, pruneEmptyDirs } from './managed-paths.js'
import { getMcpConfigRelPath, stripManagedMcpServers, retireLegacyMcpConfig, LEGACY_MCP_CONFIGS } from './mcp.js'
import { memoryHookPaths, stripMemoryHooks } from './memory-hooks.js'
import { c } from './prompt.js'
import { resolveStack } from './stack-config.js'
import { IDE_LABELS } from './types.js'
import type { IdeAdapter, IdeChoice, Manifest, RepoInfo } from './types.js'

/**
 * What `init` takes out when the assistants it compiles for shrink, and what
 * it leaves.
 *
 * A dropped target's folders are not only OpenCastle's. Another tool writes
 * skills into `.agents/skills/`, a person keeps a rule in `.cursor/rules/`,
 * Claude Code's `/agents` saves a subagent in `.claude/agents/`. Removing the
 * folders whole deleted all of that, and with `--ides` nobody was asked. A
 * drop now takes only the files the target's own compile writes, byte for
 * byte, found by compiling it into a scratch directory as `sync --check` does,
 * and what an earlier release wrote where this one no longer writes. Every
 * other file there stays and is named, a generated file edited by hand among
 * them; `init` makes the skills and agents among them the team's, as it does
 * in a kept target's folders.
 *
 * Outside its folders a target has a block in a root file, servers in an MCP
 * config, the lessons rule it loads and, for Claude Code and VS Code, the
 * memory hook. Each comes out as `remove` takes it out, so dropping a target
 * leaves the tree a fresh run for the others writes.
 */
export interface DropPlan {
  /** The targets dropped. */
  ides: IdeChoice[]
  /** The dropped targets' folders that no kept target compiles into. */
  folders: string[]
  /** Folders an earlier release wrote and no release reads: removed whole, as `sync` removes them. */
  legacy: string[]
  /** Files those targets' compile writes, unchanged, project-relative: deleted. */
  remove: string[]
  /** Root files that keep the user's text and lose OpenCastle's block. */
  blocks: string[]
  /** MCP configs that lose OpenCastle's servers; one it created goes once nothing else is left. */
  mcp: string[]
  /** Files holding a dropped target's memory hook. */
  hooks: string[]
  /** Files in the dropped folders that OpenCastle did not write: kept. */
  keep: string[]
  /** Files at a path the compile writes, with other content: edited by hand, so kept. */
  edited: string[]
  /** Files nothing could be said of, because the previous sources do not compile: kept. */
  unknown: string[]
  /** Why the previous sources did not compile, when they did not. */
  unresolved?: string
  /** The release that compiled the project, when it is not this one. */
  compiledBy?: string
}

/** A plan that drops nothing. */
export function noDrop(): DropPlan {
  return { ides: [], folders: [], legacy: [], remove: [], blocks: [], mcp: [], hooks: [], keep: [], edited: [], unknown: [] }
}

/** True when the plan deletes or strips anything. */
export function dropsAnything(plan: DropPlan): boolean {
  return plan.remove.length + plan.legacy.length + plan.blocks.length + plan.mcp.length + plan.hooks.length > 0
}

/**
 * Every file the targets' compile writes, project-relative, with its bytes,
 * compiled from the project's sources into a scratch directory. A reason
 * instead when the sources do not resolve or the compile fails: then nothing
 * is known to be ours.
 */
async function compiledFiles(
  pkgRoot: string,
  projectRoot: string,
  adapters: Array<[IdeChoice, IdeAdapter]>,
  existing: Manifest,
  repoInfo: RepoInfo,
): Promise<{ files: Map<string, Buffer> } | { why: string }> {
  const files = new Map<string, Buffer>()
  // As the last compile ran: with the stack the manifest records, the dropped
  // targets still in it.
  const stack = resolveStack(existing)
  const info = mergeStackIntoRepoInfo(repoInfo, stack)
  const resolved = resolveSources({ pkgRoot, projectRoot, stack, repoInfo: info })
  if (hasErrors(resolved)) {
    const first = resolved.issues.find((i) => i.level === 'error')
    return { why: first ? `${first.where}: ${first.message}` : 'they have errors' }
  }
  const source = materialize(resolved, pkgRoot, ...priorTeam(projectRoot))
  try {
    for (const [ide, adapter] of adapters) {
      const scratch = mkdtempSync(join(tmpdir(), `opencastle-drop-${ide}-`))
      try {
        await adapter.install(pkgRoot, scratch, stack, info, source)
        for (const rel of filesUnderDir(scratch)) files.set(rel, readFileSync(join(scratch, rel)))
      } catch (err) {
        return { why: `compiling ${IDE_LABELS[ide] ?? ide} failed: ${(err as Error).message}` }
      } finally {
        rmSync(scratch, { recursive: true, force: true })
      }
    }
  } finally {
    source.dispose()
  }
  return { files }
}

/** Whether the file at `abs` holds exactly `bytes`. False when it cannot be read. */
function sameBytes(abs: string, bytes: Buffer): boolean {
  try {
    return readFileSync(abs).equals(bytes)
  } catch {
    return false
  }
}

/** What dropping `dropped` would remove, strip and keep. Writes nothing. */
export async function planDrop(opts: {
  pkgRoot: string
  projectRoot: string
  existing: Manifest | null
  dropped: readonly IdeChoice[]
  keeping: readonly IdeChoice[]
  repoInfo: RepoInfo
}): Promise<DropPlan> {
  const { pkgRoot, projectRoot, existing, dropped, keeping, repoInfo } = opts
  if (!existing || dropped.length === 0) return noDrop()
  const plan: DropPlan = { ...noDrop(), ides: [...dropped] }
  if (existing.version !== cliVersionOf(pkgRoot)) plan.compiledBy = existing.version

  const adapters: Array<[IdeChoice, IdeAdapter]> = []
  for (const id of dropped) {
    const load = IDE_ADAPTERS[id]
    if (load) adapters.push([id, await load()])
  }
  // `previous` is resolved against the manifest, so a path an old release
  // recorded is still looked at. `kept` is what the surviving adapters declare
  // today: the manifest records every target's paths, so reading it there put
  // the dropped target's folders on both sides and nothing was ever dropped.
  const previous = await resolveManagedPaths({ ...existing, ide: dropped[0], ides: [...dropped] })
  const staying = await declaredManagedPaths([...keeping])
  const kept = new Set([...staying.framework, ...(staying.merged ?? [])])
  const compiled = await compiledFiles(pkgRoot, projectRoot, adapters, existing, repoInfo)
  if ('why' in compiled) plan.unresolved = compiled.why
  const ours = 'files' in compiled ? compiled.files : null
  // Files, and folders such as `.codex/skills/` that a release before
  // `.agents/skills/` wrote and no assistant reads.
  const legacy = adapters.flatMap(([, a]) => a.getLegacyOutputs?.(projectRoot) ?? [])
  const legacyDirs = new Set(legacy.filter((rel) => rel.endsWith('/')))
  const owners = adapters.map(([, a]) => a)

  const remove = new Set<string>()
  const keep = new Set<string>()
  const edited = new Set<string>()
  const unknown = new Set<string>()
  const consider = (rel: string, owns?: (_rel: string) => boolean): void => {
    if (owns && !owns(rel)) keep.add(rel)
    else if (!ours) unknown.add(rel)
    else if (!ours.has(rel)) keep.add(rel)
    // A path the compile writes, holding something else: a person's edit,
    // and gone for good if this took it by its name.
    else if (sameBytes(resolve(projectRoot, rel), ours.get(rel)!)) remove.add(rel)
    else edited.add(rel)
  }
  for (const p of previous.framework) {
    if (kept.has(p) || legacyDirs.has(p)) continue
    // A directory the target shares with the user, `.github/prompts/`, is
    // only partly the target's even among the files its compile could write.
    const owns = ownerOf(owners, p, projectRoot)
    if (p.endsWith('/')) {
      if (!existsSync(resolve(projectRoot, p))) continue
      plan.folders.push(p)
      for (const rel of filesUnderDir(resolve(projectRoot, p))) consider(`${p}${rel}`, owns)
    } else if (existsSync(resolve(projectRoot, p))) {
      consider(p, owns)
    }
  }
  // Earlier output goes whole, as `sync` sweeps it. Each file is listed, so
  // the plan and `--dry-run` show what is in a folder before it goes.
  for (const rel of legacy) {
    const abs = resolve(projectRoot, rel)
    if (!existsSync(abs)) continue
    const files = rel.endsWith('/') ? filesUnderDir(abs).map((f) => `${rel}${f}`) : [rel]
    if (rel.endsWith('/')) plan.legacy.push(rel)
    for (const f of files) {
      remove.add(f)
      for (const set of [keep, edited, unknown]) set.delete(f)
    }
  }
  // The lessons rule sits outside the folders for Claude Code. Each target has
  // its own path, so no kept target reads the one a dropped target loads. It
  // is written from the lessons, so it is ours while it still matches them.
  const drifted = new Set(lessonRulesDrift(projectRoot, dropped).map((d) => d.path))
  for (const id of dropped) {
    const rule = LESSON_RULES[id]?.path
    if (!rule || !existsSync(resolve(projectRoot, rule))) continue
    for (const set of [remove, keep, edited, unknown]) set.delete(rule)
    ;(drifted.has(rule) ? edited : remove).add(rule)
  }
  plan.remove = [...remove].sort()
  plan.keep = [...keep].sort()
  plan.edited = [...edited].sort()
  plan.unknown = [...unknown].sort()

  // Co-owned root files lose only the block, and only where no kept target
  // still writes it: OpenCode and Codex share AGENTS.md.
  plan.blocks = previous.merged.filter((p) => !kept.has(p) && existsSync(resolve(projectRoot, p)))
  for (const id of dropped) {
    for (const rel of [getMcpConfigRelPath(id), LEGACY_MCP_CONFIGS[id]]) {
      if (rel && existsSync(resolve(projectRoot, rel)) && !plan.mcp.includes(rel)) plan.mcp.push(rel)
    }
  }
  plan.hooks = memoryHookPaths(projectRoot, dropped)
  return plan
}

/**
 * Every path the plan would change that cannot be changed, with why. Checked
 * before anything goes, so a drop that cannot finish does not start: one that
 * stopped halfway left the manifest listing targets half removed.
 */
export function checkDrop(projectRoot: string, plan: DropPlan): string[] {
  const problems: string[] = []
  const writable = (abs: string): boolean => {
    try {
      accessSync(abs, constants.W_OK)
      return true
    } catch {
      return false
    }
  }
  const check = (rel: string, folder: boolean): void => {
    const abs = resolve(projectRoot, rel)
    let stat
    try {
      stat = lstatSync(abs)
    } catch {
      return
    }
    if (!folder && stat.isDirectory()) problems.push(`${rel} is a folder where a file was expected`)
    else if (!writable(dirname(abs))) problems.push(`${rel}: its folder is not writable`)
    else if (folder && !writable(abs)) problems.push(`${rel}: not writable`)
  }
  for (const rel of plan.legacy) check(rel, true)
  for (const rel of plan.remove) check(rel, false)
  for (const rel of [...plan.blocks, ...plan.mcp, ...plan.hooks]) {
    check(rel, false)
    if (existsSync(resolve(projectRoot, rel)) && !writable(resolve(projectRoot, rel))) problems.push(`${rel}: not writable`)
  }
  return [...new Set(problems)]
}

/**
 * Carry out a plan. `createdConfigs` is the manifest's record of the MCP
 * configs this install created; a dropped target's config that is gone leaves
 * it, as `sync` keeps it, or the record names a file that no longer exists.
 * Safe to run again over a drop that stopped partway: the plan is made from
 * what is on disk, and a file already gone is skipped. Returns the paths
 * deleted.
 */
export async function applyDrop(
  projectRoot: string,
  plan: DropPlan,
  createdConfigs: Set<string>,
): Promise<string[]> {
  const problems = checkDrop(projectRoot, plan)
  if (problems.length > 0) throw new Error(`nothing was removed; ${problems.join('; ')}`)
  const removed: string[] = []
  const parents = new Set<string>()
  const gone = (rel: string): void => {
    removed.push(rel)
    parents.add(dirname(resolve(projectRoot, rel.replace(/\/$/, ''))))
  }
  for (const rel of plan.remove) {
    if (!existsSync(resolve(projectRoot, rel))) continue
    rmSync(resolve(projectRoot, rel), { force: true, recursive: rel.endsWith('/') })
    gone(rel)
  }
  // Whatever a legacy folder still holds once its files are gone: empty
  // folders, which `sync` would take with it.
  for (const rel of plan.legacy) {
    rmSync(resolve(projectRoot, rel), { force: true, recursive: true })
    parents.add(dirname(resolve(projectRoot, rel.replace(/\/$/, ''))))
  }
  for (const rel of plan.blocks) {
    if ((await stripManagedBlockFromFile(resolve(projectRoot, rel))) === 'deleted') gone(rel)
  }
  // As `remove` does it: the team's servers come out with the integrations',
  // and a config this install created goes once nothing of the user's is left.
  for (const id of plan.ides) {
    const rel = getMcpConfigRelPath(id)
    if ((await stripManagedMcpServers(projectRoot, id, createdConfigs.has(rel), ...priorTeam(projectRoot), priorIntegrations(projectRoot))) === 'deleted') gone(rel)
    const legacy = LEGACY_MCP_CONFIGS[id]
    if (legacy && (await retireLegacyMcpConfig(projectRoot, id, createdConfigs.has(legacy), ...priorTeam(projectRoot), priorIntegrations(projectRoot))) === 'deleted') gone(legacy)
    // Gone now, or already by a run that stopped before it wrote the manifest.
    for (const r of [rel, legacy]) {
      if (r && !existsSync(resolve(projectRoot, r))) createdConfigs.delete(r)
    }
  }
  // The user's own hooks in `.claude/settings.json` stay; the file goes only
  // when ours was all it held.
  for (const rel of stripMemoryHooks(projectRoot, plan.ides)) {
    if (!existsSync(resolve(projectRoot, rel))) gone(rel)
  }
  // After the MCP strip, not before: most targets keep their MCP config inside
  // the folder, which is not empty until it goes.
  pruneEmptyDirs(parents, projectRoot)
  return removed
}

/**
 * Each file a drop leaves in the dropped folders, with why. `adopted` maps a
 * skill folder or agent file to where the team now has it.
 */
export function keptFiles(plan: DropPlan, adopted: ReadonlyMap<string, string>): Array<{ path: string; why: string }> {
  const copied = (rel: string): string | undefined =>
    [...adopted].find(([from]) => rel === from || rel.startsWith(`${from}/`))?.[1]
  return [
    ...plan.keep.map((path) => {
      const into = copied(path)
      return { path, why: into ? `not written by OpenCastle; copied to ${into} for every assistant` : 'not written by OpenCastle' }
    }),
    ...plan.edited.map((path) => ({ path, why: 'differs from what OpenCastle generated' })),
    ...plan.unknown.map((path) => ({ path, why: 'not known to be OpenCastle\'s' })),
  ].sort((a, b) => a.path.localeCompare(b.path))
}

/**
 * The plan as `init` shows it before it asks, and in full under `--dry-run`:
 * what goes, what loses only OpenCastle's part, and every file that stays.
 * Without `full`, files removed from one folder are counted, not listed.
 */
export function describeDrop(plan: DropPlan, why: string, adopted: ReadonlyMap<string, string>, full: boolean): string[] {
  if (plan.ides.length === 0) return []
  const lines: string[] = []
  const names = plan.ides.map((id) => IDE_LABELS[id] ?? id).join(', ')
  lines.push(`  ${c.bold(`Will remove what OpenCastle generated for ${names}`)} ${c.dim(`(${why})`)}`)
  const counted = new Map<string, number>()
  const single: string[] = []
  const groups = [...plan.legacy, ...plan.folders]
  for (const rel of plan.remove) {
    const folder = full ? undefined : groups.find((f) => rel.startsWith(f))
    if (folder) counted.set(folder, (counted.get(folder) ?? 0) + 1)
    else single.push(rel)
  }
  for (const [folder, n] of counted) {
    const old = plan.legacy.includes(folder) ? ', written by an earlier release' : ''
    lines.push(`    ${c.red('-')} ${folder}: ${c.dim(`${n} file${n === 1 ? '' : 's'}${old}`)}`)
  }
  for (const rel of single) lines.push(`    ${c.red('-')} ${rel}`)
  for (const rel of plan.blocks) lines.push(`    ${c.yellow('~')} ${rel}: ${c.dim("OpenCastle's block; the rest stays")}`)
  for (const rel of plan.mcp) lines.push(`    ${c.yellow('~')} ${rel}: ${c.dim("OpenCastle's MCP servers; yours stay")}`)
  for (const rel of plan.hooks) lines.push(`    ${c.yellow('~')} ${rel}: ${c.dim("OpenCastle's memory hook; yours stay")}`)
  if (lines.length === 1) lines.push(`    ${c.dim('nothing is left to remove')}`)
  if (plan.unresolved) {
    lines.push(`  ${c.yellow('!')} The sources this project was last compiled from do not compile (${plan.unresolved}),`)
    lines.push(`    ${c.dim("so OpenCastle cannot tell its files from yours in these folders and removes none of them.")}`)
  }
  const kept = keptFiles(plan, adopted)
  if (kept.length > 0) {
    const n = kept.length
    lines.push(`  ${c.bold(`Will keep ${n} file${n === 1 ? '' : 's'} there:`)}`)
    for (const { path, why: reason } of kept) lines.push(`    ${c.green('•')} ${path} ${c.dim(`(${reason})`)}`)
  }
  if (plan.compiledBy && plan.edited.length > 0) {
    lines.push(`  ${c.yellow('!')} OpenCastle ${plan.compiledBy} compiled this project, so a file can differ because of the release, not an edit.`)
    lines.push(`    ${c.dim('Run npx opencastle sync first, and the drop then removes only what is unchanged.')}`)
  }
  return lines
}
