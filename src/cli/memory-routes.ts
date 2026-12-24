import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { LESSON_RULES, manifestIdes } from './lessons-rules.js'
import { LESSONS_DIR, LESSONS_INDEX, isCompiledIndex } from './lessons.js'
import { claudeMemoryDir, inStore, mainCheckout, readRepositoryMemory, tilde, type MemoryCandidate } from './memory-sources.js'

/**
 * Which repository a memory is about, and so whose lesson it becomes.
 *
 * An assistant files a memory under the folder its session started in, and a
 * session often works in more than one repository: the memories one project
 * collected this way were mostly about its neighbours, and each became a
 * lesson its agents loaded before every task, while the repository it was
 * about never saw it.
 *
 * So a memory can name its repository, in its frontmatter, and only that field
 * is believed. Its prose names other repositories all the time without being
 * about them. The name is looked up in one place, the folder this repository's
 * checkout is in, and never followed as a path: a memory is text an agent
 * wrote, and must not choose where on the disk OpenCastle writes. Whatever
 * cannot be placed for certain is held back, with the reason.
 */

export type MemoryRoute =
  /** About the repository `promote` runs in. */
  | { kind: 'here' }
  /** About another one, whose checkout is at `root`. */
  | { kind: 'there'; repository: string; root: string }
  /** About another one that a lesson cannot be written to. */
  | { kind: 'held'; repository: string; why: string }

/** `api`, or `acme/api`. Never a path: a second slash, `~`, `.` and `..` do not match. */
const REPOSITORY = /^(?:(?!\.{1,2}\/)([\w.-]+)\/)?(?!\.{1,2}$)([\w.-]+)$/

function realOf(path: string): string {
  try {
    return realpathSync.native(path)
  } catch {
    return path
  }
}

/** Lower case, as hosts compare them. */
interface Origin {
  owner: string
  name: string
}

const origins = new Map<string, Origin | null>()

/** The owner and name in a checkout's `origin`, or null when it has none. */
function originOf(root: string): Origin | null {
  const known = origins.get(root)
  if (known !== undefined) return known
  let origin: Origin | null = null
  try {
    const url = execFileSync('git', ['-C', root, 'config', '--get', 'remote.origin.url'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    const m = /(?:^|[/:\\])(?:([^/:\\]+)[/\\])?([^/:\\]+?)(?:\.git)?[/\\]*$/.exec(url)
    if (m) origin = { owner: m[1]?.toLowerCase() ?? '', name: m[2].toLowerCase() }
  } catch {
    // No origin, or not a git repository: known by its folder alone.
  }
  origins.set(root, origin)
  return origin
}

const sameOrigin = (a: Origin | null, b: Origin | null): boolean => a !== null && b !== null && a.owner === b.owner && a.name === b.name

/** True when some part of `rel` inside `root` is a link, wherever it points. */
export function throughLink(root: string, rel: string): boolean {
  let at = root
  return rel.split('/').some((part) => {
    at = join(at, part)
    return lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink() ?? false
  })
}

/** For a checkout OpenCastle does not write to by itself: a person can, from inside it. */
const BY_HAND = 'run npx opencastle promote memory --from <this memory file> there'

/** Why a lesson cannot be written into the checkout at `root`, or null when it can. */
function notReady(root: string): string | null {
  const at = tilde(root)
  if (!existsSync(join(root, '.opencastle', 'manifest.json'))) return `${at} is not set up with OpenCastle, so it keeps no lessons`
  // Everything a new lesson rewrites: the lesson, the index and each
  // assistant's rule. A link among them would carry the write somewhere else.
  const rules = manifestIdes(root).flatMap((ide) => (Object.hasOwn(LESSON_RULES, ide) ? [LESSON_RULES[ide].path] : []))
  const linked = [`.opencastle/${LESSONS_DIR}`, `.opencastle/${LESSONS_INDEX}`, ...rules].find((rel) => throughLink(root, rel))
  if (linked) return `${linked} in ${at} is, or is inside, a link, which is not followed into another repository: ${BY_HAND}`
  const index = join(root, '.opencastle', LESSONS_INDEX)
  if (existsSync(index) && !isCompiledIndex(readFileSync(index, 'utf8'))) {
    return `${at} still keeps its lessons in one file: run npx opencastle sync there first`
  }
  return null
}

/** Where a memory belongs, seen from the repository at `projectRoot`. Never throws. */
export function routeMemory(memory: Pick<MemoryCandidate, 'repository'>, projectRoot: string): MemoryRoute {
  const { repository } = memory
  if (!repository) return { kind: 'here' }
  const named = REPOSITORY.exec(repository)
  if (!named) {
    // Quoted, because it is printed: nothing has been checked about what it holds.
    const shown = JSON.stringify(repository.slice(0, 80))
    return { kind: 'held', repository: shown, why: 'that is not the name of one repository: write its folder’s name, such as api, or owner/api' }
  }
  try {
    const place = findCheckout(named[1]?.toLowerCase(), named[2], projectRoot)
    if ('why' in place) return { kind: 'held', repository, why: place.why }
    return place.root === null ? { kind: 'here' } : { kind: 'there', repository, root: place.root }
  } catch (err) {
    return { kind: 'held', repository, why: (err as Error).message }
  }
}

/** The checkout a name stands for: `root` is null for this repository's own. */
function findCheckout(owner: string | undefined, name: string, projectRoot: string): { root: string | null } | { why: string } {
  const own = realOf(mainCheckout(projectRoot))
  const isNamed = (origin: Origin | null): boolean => origin?.name === name.toLowerCase() && (!owner || origin.owner === owner)
  const ownByOrigin = isNamed(originOf(own))

  const dir = join(dirname(own), name)
  const at = tilde(dir)
  const entry = lstatSync(dir, { throwIfNoEntry: false })
  if (!entry) return ownByOrigin ? { root: null } : { why: `there is no ${at}: if its checkout is somewhere else, ${BY_HAND}` }
  const found = realOf(dir)
  const main = realOf(mainCheckout(found))
  const origin = originOf(main)
  const otherOwner = { why: `${at} is ${origin ? `a checkout of ${origin.owner}/${origin.name}` : 'a checkout with no origin'}, not of ${owner}/${name}` }

  // This checkout's own folder, a worktree of it beside it, or a second clone.
  if (main === own || sameOrigin(origin, originOf(own))) return !owner || ownByOrigin ? { root: null } : otherOwner
  if (ownByOrigin) return owner ? { root: null } : { why: `both this repository and ${at} go by that name: write it as owner/${name}` }
  if (entry.isSymbolicLink()) return { why: `${at} is a link, which is not followed into another repository: ${BY_HAND}` }
  if (owner && !isNamed(origin)) return otherOwner
  if (main !== found) return { why: `${at} is part of ${tilde(main)}: name that repository instead` }
  const why = notReady(found)
  return why ? { why } : { root: found }
}

/**
 * The memory as a lesson of the repository at `root` records it.
 *
 * A lesson is found again by its source, `<assistant>-memory:<file>`, which
 * says nothing of whose store the file is in. That was enough while each
 * repository read only its own. Now one can be given a `build.md` from a
 * neighbour's store beside the `build.md` of its own, and the two would take
 * turns rewriting one lesson; so a memory from any other store carries that
 * store's id.
 */
export function recordedIn(root: string, memory: MemoryCandidate, store: string, ownStore: boolean): MemoryCandidate {
  if (!memory.repository || ownStore || realOf(store) === realOf(claudeMemoryDir(root))) return memory
  return { ...memory, source: inStore(memory.source, realOf(store)), before: memory.source }
}

/**
 * This machine's memories that are not lessons yet: those about this
 * repository, by assistant, and how many about another are held back.
 */
export function unsharedMemory(projectRoot: string, promoted: Set<string>): { here: Array<{ assistant: string; count: number }>; held: number } {
  const counts = new Map<string, number>()
  let held = 0
  for (const s of readRepositoryMemory(projectRoot).sources) {
    for (const memory of s.candidates) {
      const { kind } = routeMemory(memory, projectRoot)
      if (kind === 'held') held++
      if (kind === 'here' && !promoted.has(memory.source)) counts.set(s.assistant, (counts.get(s.assistant) ?? 0) + 1)
    }
  }
  return { here: [...counts].map(([assistant, count]) => ({ assistant, count })), held }
}
