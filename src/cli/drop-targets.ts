import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { IDE_ADAPTERS } from './adapters/index.js'
import { filesUnderDir } from './adapters/single-file-base.js'
import { mergeStackIntoRepoInfo } from './detect.js'
import { resolveSources, materialize, hasErrors } from './layers.js'
import { LESSON_RULES } from './lessons-rules.js'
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
 * drop now takes only the files the target's own compile writes, found by
 * compiling it into a scratch directory as `sync --check` does, and what an
 * earlier release wrote under a name this one no longer uses. Every other file
 * there stays and is named; `init` makes the skills and agents among them the
 * team's, as it does in a kept target's folders.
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
  /** Files those targets' compile writes, project-relative: deleted. */
  remove: string[]
  /** Root files that keep the user's text and lose OpenCastle's block. */
  blocks: string[]
  /** MCP configs that lose OpenCastle's servers; one it created goes once nothing else is left. */
  mcp: string[]
  /** Files holding a dropped target's memory hook. */
  hooks: string[]
  /** Files in the dropped folders that OpenCastle did not write: kept. */
  keep: string[]
}

/** A plan that drops nothing. */
export function noDrop(): DropPlan {
  return { ides: [], folders: [], remove: [], blocks: [], mcp: [], hooks: [], keep: [] }
}

/**
 * Every file the targets' compile writes, project-relative, compiled from the
 * project's sources into a scratch directory. Empty when the sources do not
 * resolve: then nothing is known to be ours, and everything stays.
 */
async function compiledFiles(
  pkgRoot: string,
  projectRoot: string,
  adapters: Array<[IdeChoice, IdeAdapter]>,
  existing: Manifest,
  repoInfo: RepoInfo,
): Promise<Set<string>> {
  const out = new Set<string>()
  // As the last compile ran: with the stack the manifest records, the dropped
  // targets still in it.
  const stack = resolveStack(existing)
  const info = mergeStackIntoRepoInfo(repoInfo, stack)
  const resolved = resolveSources({ pkgRoot, projectRoot, stack, repoInfo: info })
  if (hasErrors(resolved)) return out
  const source = materialize(resolved, pkgRoot, ...priorTeam(projectRoot))
  try {
    for (const [ide, adapter] of adapters) {
      const scratch = mkdtempSync(join(tmpdir(), `opencastle-drop-${ide}-`))
      try {
        await adapter.install(pkgRoot, scratch, stack, info, source)
        for (const rel of filesUnderDir(scratch)) out.add(rel)
      } finally {
        rmSync(scratch, { recursive: true, force: true })
      }
    }
  } finally {
    source.dispose()
  }
  return out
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
  const ours = await compiledFiles(pkgRoot, projectRoot, adapters, existing, repoInfo)
  const legacy = new Set(adapters.flatMap(([, a]) => a.getLegacyOutputs?.(projectRoot) ?? []))
  const owners = adapters.map(([, a]) => a)

  const remove = new Set<string>()
  const keep = new Set<string>()
  const consider = (rel: string, owns?: (_rel: string) => boolean): void => {
    if (owns && !owns(rel)) keep.add(rel)
    else if (ours.has(rel) || legacy.has(rel)) remove.add(rel)
    else keep.add(rel)
  }
  for (const p of previous.framework) {
    if (kept.has(p)) continue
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
  for (const rel of legacy) {
    if (!existsSync(resolve(projectRoot, rel))) continue
    remove.add(rel)
    keep.delete(rel)
  }
  // The lessons rule sits outside the folders for Claude Code. Each target has
  // its own path, so no kept target reads the one a dropped target loads.
  for (const id of dropped) {
    const rule = LESSON_RULES[id]?.path
    if (rule && existsSync(resolve(projectRoot, rule))) {
      remove.add(rule)
      keep.delete(rule)
    }
  }
  plan.remove = [...remove].sort()
  plan.keep = [...keep].sort()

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
 * Carry out a plan. `createdConfigs` is the manifest's record of the MCP
 * configs this install created; one deleted here leaves it, as `sync` does, or
 * the record names a file that is gone. Returns the paths deleted.
 */
export async function applyDrop(
  projectRoot: string,
  plan: DropPlan,
  createdConfigs: Set<string>,
): Promise<string[]> {
  const removed: string[] = []
  const parents = new Set<string>()
  const gone = (rel: string): void => {
    removed.push(rel)
    parents.add(dirname(resolve(projectRoot, rel)))
  }
  for (const rel of plan.remove) {
    rmSync(resolve(projectRoot, rel), { force: true })
    gone(rel)
  }
  for (const rel of plan.blocks) {
    if ((await stripManagedBlockFromFile(resolve(projectRoot, rel))) === 'deleted') gone(rel)
  }
  // As `remove` does it: the team's servers come out with the integrations',
  // and a config this install created goes once nothing of the user's is left.
  for (const id of plan.ides) {
    const rel = getMcpConfigRelPath(id)
    if ((await stripManagedMcpServers(projectRoot, id, createdConfigs.has(rel), ...priorTeam(projectRoot), priorIntegrations(projectRoot))) === 'deleted') {
      createdConfigs.delete(rel)
      gone(rel)
    }
    const legacy = LEGACY_MCP_CONFIGS[id]
    if (legacy && (await retireLegacyMcpConfig(projectRoot, id, createdConfigs.has(legacy), ...priorTeam(projectRoot), priorIntegrations(projectRoot))) === 'deleted') {
      createdConfigs.delete(legacy)
      gone(legacy)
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
 * The plan as `init` shows it before it asks, and in full under `--dry-run`:
 * what goes, what loses only OpenCastle's part, and every file that stays.
 * `adopted` maps a skill folder or agent file to where it becomes the team's.
 * Without `full`, files removed from one folder are counted, not listed.
 */
export function describeDrop(plan: DropPlan, why: string, adopted: ReadonlyMap<string, string>, full: boolean): string[] {
  if (plan.ides.length === 0) return []
  const lines: string[] = []
  const names = plan.ides.map((id) => IDE_LABELS[id] ?? id).join(', ')
  lines.push(`  ${c.bold(`Will remove what OpenCastle generated for ${names}`)} ${c.dim(`(${why})`)}`)
  const counted = new Map<string, number>()
  const single: string[] = []
  for (const rel of plan.remove) {
    const folder = full ? undefined : plan.folders.find((f) => rel.startsWith(f))
    if (folder) counted.set(folder, (counted.get(folder) ?? 0) + 1)
    else single.push(rel)
  }
  for (const [folder, n] of counted) lines.push(`    ${c.red('-')} ${folder}: ${c.dim(`${n} file${n === 1 ? '' : 's'}`)}`)
  for (const rel of single) lines.push(`    ${c.red('-')} ${rel}`)
  for (const rel of plan.blocks) lines.push(`    ${c.yellow('~')} ${rel}: ${c.dim("OpenCastle's block; the rest stays")}`)
  for (const rel of plan.mcp) lines.push(`    ${c.yellow('~')} ${rel}: ${c.dim("OpenCastle's MCP servers; yours stay")}`)
  for (const rel of plan.hooks) lines.push(`    ${c.yellow('~')} ${rel}: ${c.dim("OpenCastle's memory hook; yours stay")}`)
  if (lines.length === 1) lines.push(`    ${c.dim('nothing is left to remove')}`)
  if (plan.keep.length > 0) {
    const n = plan.keep.length
    lines.push(`  ${c.bold(`Will keep ${n} file${n === 1 ? '' : 's'} there that OpenCastle did not write:`)}`)
    for (const rel of plan.keep) {
      const into = [...adopted].find(([from]) => rel === from || rel.startsWith(`${from}/`))?.[1]
      lines.push(`    ${c.green('•')} ${rel}${into ? c.dim(`, and the team gets it as ${into}`) : ''}`)
    }
  }
  return lines
}
