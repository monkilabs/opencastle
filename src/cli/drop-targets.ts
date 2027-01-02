import { accessSync, constants, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmdirSync, rmSync, unlinkSync, type Stats } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path'
import { IDE_ADAPTERS } from './adapters/index.js'
import { filesUnderDir } from './adapters/single-file-base.js'
import { mergeStackIntoRepoInfo } from './detect.js'
import { skillFolders } from './foreign-skills.js'
import { resolveSources, materialize, hasErrors, cliVersionOf } from './layers.js'
import { LESSON_RULES, renderLessonsRule } from './lessons-rules.js'
import { readLessons } from './lessons.js'
import { priorTeam, priorIntegrations } from './lock.js'
import { stripManagedBlockFromFile } from './managed-block.js'
import { resolveManagedPaths, declaredManagedPaths, ownerOf, pruneEmptyDirs } from './managed-paths.js'
import { getMcpConfigRelPath, stripManagedMcpServers, retireLegacyMcpConfig, LEGACY_MCP_CONFIGS } from './mcp.js'
import { CLAUDE_SETTINGS, VSCODE_HOOK_FILE, memoryHookPaths, stripMemoryHooks } from './memory-hooks.js'
import { c } from './prompt.js'
import { resolveStack } from './stack-config.js'
import { normaliseEndings } from './sync-check.js'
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
 * drop now takes only the files the target's own compile writes with the
 * same text, compared as `sync --check` compares (line endings aside), and
 * found by compiling the target into a scratch directory. In a skills folder
 * an earlier release wrote, it takes only the skills OpenCastle still
 * compiles. Every other file stays and is named, a generated file edited by
 * hand among them; `init` makes the skills and agents among them the team's,
 * as it does in a kept target's folders.
 *
 * Outside its folders a target has a block in a root file, servers in an MCP
 * config, the lessons rule it loads and, for Claude Code and VS Code, the
 * memory hook. Each comes out as `remove` takes it out, so dropping a target
 * leaves the tree a fresh run for the others writes.
 *
 * Nothing is read, removed or rewritten through a link. A folder that is a
 * link loses the link, never what it points to, and is not walked; a path
 * that is absolute, holds `..` or goes through a link, as one the manifest
 * records may, is named and skipped.
 */
export interface DropPlan {
  /** The targets dropped. */
  ides: IdeChoice[]
  /** The dropped targets' folders that no kept target compiles into. */
  folders: string[]
  /** Skills folders an earlier release wrote, where no assistant is compiled for now. */
  legacy: string[]
  /** Folders that are links: the link goes, never what it points to. */
  links: string[]
  /** Paths left alone because they lead out of the project or through a link, with why. */
  skipped: Array<{ path: string; why: string }>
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
  return { ides: [], folders: [], legacy: [], links: [], skipped: [], remove: [], blocks: [], mcp: [], hooks: [], keep: [], edited: [], unknown: [] }
}

/** True when the plan deletes or strips anything. */
export function dropsAnything(plan: DropPlan): boolean {
  return plan.remove.length + plan.links.length + plan.blocks.length + plan.mcp.length + plan.hooks.length > 0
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

/**
 * Whether the file at `abs` holds what the compile wrote, compared as
 * `sync --check` compares a generated file: line endings aside, since Git
 * for Windows checks files out with CRLF. Not its leniency for a root file's
 * block, which would count a file with someone's text around our block as
 * ours to delete. False when it cannot be read.
 */
function sameAsGenerated(abs: string, bytes: Buffer): boolean {
  try {
    const actual = readFileSync(abs)
    return actual.equals(bytes) || normaliseEndings(actual.toString('utf8')) === normaliseEndings(bytes.toString('utf8'))
  } catch {
    return false
  }
}

/**
 * Why a drop may not touch `rel`, or null when it may. A path the manifest
 * records is data, and a link can lead anywhere: `../victim/AGENTS.md`, or a
 * `.codex` linked to a folder elsewhere, would have the drop delete or rewrite
 * files outside the project, and `CLAUDE.md -> AGENTS.md` would have it strip
 * the block another assistant reads. So the folder `rel` sits in must be where
 * its path says, with no link on the way; with `through`, `rel` itself too,
 * for a file that is rewritten rather than unlinked. A path is absolute by
 * Windows' rules too, wherever this runs: a manifest written there may say
 * `C:\…`, which would otherwise be read here as a name inside the project.
 */
export function offLimits(projectRoot: string, rel: string, through: boolean): string | null {
  const to = reach(projectRoot, rel, through)
  if (to.kind === 'link') return `goes through a link, to ${to.inside}`
  return to.kind === 'refused' ? to.why : null
}

/**
 * Why `remove` may not touch `rel`, or null when it may: `offLimits`, except
 * that a link which stays inside the project is followed. `init` writes through
 * one: with `CLAUDE.md -> AGENTS.md` OpenCastle's block is in AGENTS.md, and
 * with `.claude -> .ai/claude` its agents are in there. A drop leaves those, as
 * an assistant it keeps may read them. After a removal none does.
 *
 * Both the folder `rel` sits in and what it leads to must be in the project: a
 * link in a folder outside can lead back in, and deleting it is a write there.
 */
export function outsideProject(projectRoot: string, rel: string): string | null {
  for (const through of [false, true]) {
    const to = reach(projectRoot, rel, through)
    if (to.kind === 'refused') return to.why
  }
  return null
}

type Reach =
  /** Where its path says. */
  | { kind: 'here' }
  /** Through a link, at `inside`: another path in the project. */
  | { kind: 'link'; inside: string }
  /** Outside the project, or nowhere that can be told. */
  | { kind: 'refused'; why: string }

/** Where a write or a removal at `rel` would land. `through` as in `offLimits`. */
function reach(projectRoot: string, rel: string, through: boolean): Reach {
  const no = (why: string): Reach => ({ kind: 'refused', why })
  const clean = rel.replace(/[\\/]$/, '')
  if (isAbsolute(clean) || win32.isAbsolute(clean) || /^[A-Za-z]:/.test(clean) || clean.split(/[\\/]/).includes('..')) {
    return no('not a path inside the project')
  }
  let root: string
  try {
    root = realpathSync(projectRoot)
  } catch {
    return no('the project folder cannot be resolved')
  }
  const base = resolve(projectRoot)
  const full = resolve(base, clean)
  // `.` and an empty path, and `/` without its slash: the project itself.
  if (full === base) return no('not a path inside the project')
  let probe = through ? full : dirname(full)
  // The nearest part of it that is there. A dangling link is, and fails below.
  while (probe !== base && !isThere(probe)) probe = dirname(probe)
  let real: string
  try {
    real = realpathSync(probe)
  } catch {
    return no('a link that leads nowhere')
  }
  if (real === join(root, relative(base, probe))) return { kind: 'here' }
  const to = join(real, relative(probe, full))
  const inside = relative(root, to)
  if (inside.startsWith('..') || isAbsolute(inside)) return no(`leads outside the project, to ${to}`)
  return { kind: 'link', inside: inside.split(sep).join('/') }
}

function isThere(abs: string): boolean {
  try {
    lstatSync(abs)
    return true
  } catch {
    return false
  }
}

/** Remove the empty folders under `abs`, and `abs` if that empties it. Never through a link. */
function pruneEmptyTree(abs: string): void {
  let entries: import('node:fs').Dirent[]
  try {
    if (!lstatSync(abs).isDirectory()) return
    entries = readdirSync(abs, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) if (e.isDirectory()) pruneEmptyTree(join(abs, e.name))
  if (readdirSync(abs).length === 0) rmdirSync(abs)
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
  const skipped = new Map<string, string>()
  const lstat = (rel: string): Stats | null => {
    try {
      return lstatSync(resolve(projectRoot, rel.replace(/\/$/, '')))
    } catch {
      return null
    }
  }
  const allowed = (rel: string, through: boolean): boolean => {
    const why = offLimits(projectRoot, rel, through)
    if (why) skipped.set(rel, why)
    return !why
  }
  const consider = (rel: string, owns?: (_rel: string) => boolean): void => {
    if (owns && !owns(rel)) keep.add(rel)
    // OpenCastle writes no links into a folder; one there is someone's.
    else if (lstat(rel)?.isSymbolicLink()) keep.add(rel)
    else if (!ours) unknown.add(rel)
    else if (!ours.has(rel)) keep.add(rel)
    // A path the compile writes, holding something else: a person's edit,
    // and gone for good if this took it by its name.
    else if (sameAsGenerated(resolve(projectRoot, rel), ours.get(rel)!)) remove.add(rel)
    else edited.add(rel)
  }
  // Each folder is looked at, not followed: one that is a link loses the
  // link, and what it points to, inside the project or not, is never walked.
  for (const p of previous.framework) {
    if (kept.has(p) || legacyDirs.has(p) || !allowed(p, false)) continue
    const st = lstat(p)
    if (!st) continue
    if (st.isSymbolicLink()) {
      plan.links.push(p.replace(/\/$/, ''))
      continue
    }
    // A directory the target shares with the user, `.github/prompts/`, is
    // only partly the target's even among the files its compile could write.
    const owns = ownerOf(owners, p, projectRoot)
    if (st.isDirectory()) {
      const dir = p.endsWith('/') ? p : `${p}/`
      plan.folders.push(dir)
      for (const rel of filesUnderDir(resolve(projectRoot, dir))) consider(`${dir}${rel}`, owns)
    } else {
      consider(p, owns)
    }
  }
  // What an earlier release wrote where this one no longer does. A file is
  // known by its name. In a skills folder, `.codex/skills/`, only the skills
  // OpenCastle still compiles go: the same skill and file inside it as the
  // compile writes today, or the same text. Whether some release of the
  // assistant read that folder is not ours to assume, so a skill of
  // someone's own there stays.
  const skillsHome = skillFolders(adapters.flatMap(([, a]) => a.getManagedPaths().framework))
  const compiledTexts = new Set([...(ours?.values() ?? [])].map((b) => normaliseEndings(b.toString('utf8'))))
  const settle = (rel: string): void => {
    for (const set of [remove, keep, edited, unknown]) set.delete(rel)
  }
  for (const rel of legacy) {
    if (!allowed(rel, false)) continue
    const st = lstat(rel)
    if (!st) continue
    const clean = rel.replace(/\/$/, '')
    if (st.isSymbolicLink()) {
      settle(clean)
      plan.links.push(clean)
      continue
    }
    if (!st.isDirectory()) {
      settle(clean)
      remove.add(clean)
      continue
    }
    const dir = `${clean}/`
    plan.legacy.push(dir)
    for (const inner of filesUnderDir(resolve(projectRoot, dir))) {
      const path = `${dir}${inner}`
      settle(path)
      let text: string | null = null
      try {
        if (!lstat(path)?.isSymbolicLink()) text = normaliseEndings(readFileSync(resolve(projectRoot, path), 'utf8'))
      } catch {
        text = null
      }
      const ourSkill =
        ours !== null &&
        text !== null &&
        (skillsHome.some((home) => ours.has(`${home}/${inner}`)) || compiledTexts.has(text))
      ;(ourSkill ? remove : unknown).add(path)
    }
  }
  // The lessons rule sits outside the folders for Claude Code. Each target has
  // its own path, so no kept target reads the one a dropped target loads. It
  // is written from the lessons, so it is ours while it still matches them,
  // line endings aside as for every other file here.
  const { lessons } = readLessons(join(projectRoot, '.opencastle'))
  for (const id of dropped) {
    const rule = LESSON_RULES[id]?.path
    if (!rule || !allowed(rule, false)) continue
    const st = lstat(rule)
    if (!st) continue
    settle(rule)
    const text = renderLessonsRule(id, lessons)
    if (st.isSymbolicLink()) keep.add(rule)
    else if (text !== null && sameAsGenerated(resolve(projectRoot, rule), Buffer.from(text, 'utf8'))) remove.add(rule)
    else edited.add(rule)
  }
  plan.remove = [...remove].sort()
  plan.keep = [...keep].sort()
  plan.edited = [...edited].sort()
  plan.unknown = [...unknown].sort()

  // Co-owned root files lose only the block, and only where no kept target
  // still writes it: OpenCode and Codex share AGENTS.md. Rewritten in place,
  // so the file itself must resolve inside the project too.
  plan.blocks = previous.merged.filter((p) => !kept.has(p) && allowed(p, true) && lstat(p) !== null)
  for (const id of dropped) {
    for (const rel of [getMcpConfigRelPath(id), LEGACY_MCP_CONFIGS[id]]) {
      if (rel && lstat(rel) && !plan.mcp.includes(rel) && allowed(rel, true)) plan.mcp.push(rel)
    }
  }
  plan.hooks = memoryHookPaths(projectRoot, dropped).filter((rel) => allowed(rel, true))
  plan.skipped = [...skipped].map(([path, why]) => ({ path, why }))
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
  // Again here, though the plan leaves such paths out: what reaches a write
  // must not lead out of the project, whoever made the plan.
  const inside = (rel: string, through: boolean): boolean => {
    const why = offLimits(projectRoot, rel, through)
    if (why) problems.push(`${rel}: ${why}`)
    return !why
  }
  for (const rel of [...plan.remove, ...plan.links]) if (inside(rel, false)) check(rel, false)
  // A folder loses only the empty folders in it, but that is a write there too.
  for (const rel of [...plan.folders, ...plan.legacy]) inside(rel, false)
  for (const rel of [...plan.blocks, ...plan.mcp, ...plan.hooks]) {
    if (!inside(rel, true)) continue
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
  const there = (rel: string): boolean => {
    try {
      lstatSync(resolve(projectRoot, rel))
      return true
    } catch {
      return false
    }
  }
  // Files only, and a link as a link: `rm` without `recursive` unlinks a link
  // to a folder rather than following it.
  for (const rel of plan.remove) {
    if (!there(rel)) continue
    rmSync(resolve(projectRoot, rel), { force: true })
    gone(rel)
  }
  for (const rel of plan.links) {
    if (!there(rel) || !lstatSync(resolve(projectRoot, rel)).isSymbolicLink()) continue
    unlinkSync(resolve(projectRoot, rel))
    gone(rel)
  }
  for (const rel of plan.blocks) {
    if ((await stripManagedBlockFromFile(resolve(projectRoot, rel))) === 'deleted') gone(rel)
  }
  // As `remove` does it: the team's servers come out with the integrations',
  // and a config this install created goes once nothing of the user's is left.
  // Only the configs the plan names: one reached through a link is not.
  for (const id of plan.ides) {
    const rel = getMcpConfigRelPath(id)
    if (plan.mcp.includes(rel) && (await stripManagedMcpServers(projectRoot, id, createdConfigs.has(rel), ...priorTeam(projectRoot), priorIntegrations(projectRoot, rel))) === 'deleted') gone(rel)
    const legacy = LEGACY_MCP_CONFIGS[id]
    if (legacy && plan.mcp.includes(legacy) && (await retireLegacyMcpConfig(projectRoot, id, createdConfigs.has(legacy), ...priorTeam(projectRoot), priorIntegrations(projectRoot))) === 'deleted') gone(legacy)
    // Gone now, or already by a run that stopped before it wrote the manifest.
    for (const r of [rel, legacy]) {
      if (r && !existsSync(resolve(projectRoot, r))) createdConfigs.delete(r)
    }
  }
  // The user's own hooks in `.claude/settings.json` stay; the file goes only
  // when ours was all it held.
  const hooked = plan.ides.filter(
    (id) => (id === 'claude-code' && plan.hooks.includes(CLAUDE_SETTINGS)) || (id === 'vscode' && plan.hooks.includes(VSCODE_HOOK_FILE)),
  )
  for (const rel of stripMemoryHooks(projectRoot, hooked)) {
    if (!existsSync(resolve(projectRoot, rel))) gone(rel)
  }
  // After the MCP strip, not before: most targets keep their MCP config inside
  // the folder, which is not empty until it goes. A legacy skills folder may
  // keep folders its removed skills left empty; those go too. So do a dropped
  // target's: a run that stopped partway may have emptied a folder before it
  // pruned, and run again, it removes nothing there to name that folder.
  for (const rel of [...plan.folders, ...plan.legacy]) {
    pruneEmptyTree(resolve(projectRoot, rel))
    parents.add(dirname(resolve(projectRoot, rel.replace(/\/$/, ''))))
  }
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
  for (const rel of plan.links) lines.push(`    ${c.red('-')} ${rel}: ${c.dim('a link; only the link goes, not what it points to')}`)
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
  if (plan.skipped.length > 0) {
    lines.push(`  ${c.bold('Will not touch, as a link or the manifest points elsewhere:')}`)
    for (const { path, why: reason } of plan.skipped) lines.push(`    ${c.yellow('!')} ${path} ${c.dim(`(${reason})`)}`)
  }
  if (plan.compiledBy && plan.edited.length > 0) {
    lines.push(`  ${c.yellow('!')} OpenCastle ${plan.compiledBy} compiled this project, so a file can differ because of the release, not an edit.`)
    lines.push(`    ${c.dim('Run npx opencastle sync first, and the drop then removes only what is unchanged.')}`)
  }
  return lines
}
