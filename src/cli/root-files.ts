import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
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
 * A root file that is a link to another selected target's root file is that
 * target's to write: the two assistants read one block, the one the file's
 * real owner writes. One that leads outside the project is not written at all.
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

export type RootFileLink =
  /** Not a link, or a link to a file no other selected target writes: write it. */
  | { kind: 'own' }
  /** A link to `file`, the root file `ide` writes. */
  | { kind: 'shared'; file: string; ide: IdeChoice }
  /** A link that leads to `to`, outside the project. */
  | { kind: 'outside'; to: string }

/** What `path` is, as a root file `ides` are compiled into. */
export function rootFileLink(projectRoot: string, path: string, ides: readonly string[] | undefined): RootFileLink {
  try {
    if (!lstatSync(path).isSymbolicLink()) return { kind: 'own' }
  } catch {
    return { kind: 'own' }
  }
  let target: string
  try {
    target = realpathSync(path)
  } catch {
    // A dangling link: where the write would create the file.
    try {
      target = resolve(dirname(path), readlinkSync(path))
    } catch {
      return { kind: 'own' }
    }
  }
  let root = projectRoot
  try {
    root = realpathSync(projectRoot)
  } catch {
    // Compared as given.
  }
  const rel = relative(root, target)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return { kind: 'outside', to: target }
  const file = rel.split(sep).join('/')
  const owner = (ides ?? []).find((i) => ROOT_FILES[i as IdeChoice] === file) as IdeChoice | undefined
  return owner ? { kind: 'shared', file, ide: owner } : { kind: 'own' }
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
