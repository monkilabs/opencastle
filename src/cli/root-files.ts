import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { writeManagedBlock, type MergeResult } from './managed-block.js'
import type { CopyResults, IdeChoice } from './types.js'

/**
 * Root instruction files written through a symbolic link.
 *
 * `CLAUDE.md -> AGENTS.md` is a common way to keep one file for every
 * assistant, and nothing here looked at it. With Claude Code and Codex both
 * selected, `sync` wrote Claude Code's block through the link and then Codex's
 * over it in the same file, every run: "Updated 2 framework files" each time,
 * and `sync --check` failing for good, since it compiles each target apart and
 * expected both blocks in one file. A committed link that leaves the project
 * made `init` append to whatever it pointed at.
 *
 * When a link makes two selected targets' root files one file, whichever way
 * it points, one of them writes it: the one whose block is most complete
 * (`WRITER_ORDER`), so every assistant reading the file gets the whole of it.
 * One that leads outside the project is not written at all.
 */

/**
 * Each target's root instruction file, as its adapter declares it among its
 * `merged` paths. Opencode and Codex share AGENTS.md as one real file, which
 * `SHARED_ROOT_OWNERS` already handles. `root-files.test.ts` holds this to the
 * adapters.
 */
export const ROOT_FILES: Record<IdeChoice, string> = {
  vscode: '.github/copilot-instructions.md',
  cursor: '.cursorrules',
  windsurf: '.windsurfrules',
  'claude-code': 'CLAUDE.md',
  opencode: 'AGENTS.md',
  codex: 'AGENTS.md',
  antigravity: 'GEMINI.md',
}

/**
 * Who writes a file that several selected targets' root files are. The full
 * blocks first: AGENTS.md carries the instructions and the agent and skill
 * indexes, CLAUDE.md the instructions. Then those that point to a target's
 * rule folder. Last, those that point to another root file — GEMINI.md to
 * AGENTS.md, .cursorrules to CLAUDE.md — which, written into the very file
 * they name, would point to themselves.
 */
export const WRITER_ORDER: readonly string[] = [
  'AGENTS.md',
  'CLAUDE.md',
  '.github/copilot-instructions.md',
  '.windsurfrules',
  'GEMINI.md',
  '.cursorrules',
]

export type RootFileLink =
  /** No other selected target's root file is the same file, or this one writes it. */
  | { kind: 'own' }
  /** The same file as `file`, the root file `ide` writes: that one writes it. */
  | { kind: 'shared'; file: string; ide: IdeChoice }
  /** A link that leads to `to`, outside the project. */
  | { kind: 'outside'; to: string }

/**
 * The file a write to `path` lands in: through every link, to where a dangling
 * one would create it, or `path` itself when there is nothing there yet.
 */
function landsIn(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    // Not there, or a dangling link.
  }
  try {
    if (lstatSync(path).isSymbolicLink()) return resolve(dirname(path), readlinkSync(path))
  } catch {
    // Nothing there.
  }
  try {
    return join(realpathSync(dirname(path)), basename(path))
  } catch {
    return resolve(path)
  }
}

/** What `path` is, as a root file `ides` are compiled into. */
export function rootFileLink(projectRoot: string, path: string, ides: readonly string[] | undefined): RootFileLink {
  let isLink = false
  try {
    isLink = lstatSync(path).isSymbolicLink()
  } catch {
    // Not there yet: it can still be where another target's link leads.
  }
  const target = landsIn(path)
  if (isLink) {
    let root = projectRoot
    try {
      root = realpathSync(projectRoot)
    } catch {
      // Compared as given.
    }
    const rel = relative(root, target)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return { kind: 'outside', to: target }
  }
  // The selected targets' root files that are this same file, either way the
  // link points.
  const same = new Map<string, IdeChoice>()
  for (const ide of ides ?? []) {
    const file = ROOT_FILES[ide as IdeChoice]
    if (!file || same.has(file)) continue
    if (landsIn(join(projectRoot, file)) === target) same.set(file, ide as IdeChoice)
  }
  const mine = relative(projectRoot, path).split(sep).join('/')
  same.delete(mine)
  if (same.size === 0) return { kind: 'own' }
  const writer = WRITER_ORDER.find((file) => file === mine || same.has(file))
  if (!writer || writer === mine) return { kind: 'own' }
  return { kind: 'shared', file: writer, ide: same.get(writer)! }
}

/**
 * Write a target's root file block, unless the file is a link another
 * selected target writes or that leads outside the project. Null when nothing
 * was written; a link outside the project is named in `results.unreadable`.
 */
export async function writeRootBlock(
  projectRoot: string,
  path: string,
  body: string,
  ides: readonly string[] | undefined,
  results: CopyResults,
): Promise<MergeResult | null> {
  const link = rootFileLink(projectRoot, path, ides)
  if (link.kind === 'shared') return null
  if (link.kind === 'outside') {
    ;(results.unreadable ??= []).push(`${path}\u0000outside`)
    return null
  }
  return writeManagedBlock(path, body)
}
