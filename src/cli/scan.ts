import { execFileSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { LESSONS_DIR, readLessons } from './lessons.js'
import { recordedIn, routeMemory } from './memory-routes.js'
import { mainCheckout, memoryKey, readRepositoryMemory, type MemoryCandidate, type MemorySource } from './memory-sources.js'
import { c } from './prompt.js'
import { turnedDown } from './turned-down.js'
import type { CliContext } from './types.js'

/**
 * `opencastle scan`: how much this machine's assistants remember about a
 * repository, and how much of it a teammate has.
 *
 * It is for somebody who has not set OpenCastle up, so it runs in any
 * repository, writes nothing and opens no connection. It prints numbers only: a
 * memory's text, title and file name are its owner's, and a screenshot of this
 * output is meant to be shared.
 */

const HELP = `
  npx opencastle scan [options]

  Count what the AI assistants on this machine remember about this repository,
  and how much of it has reached a teammate. Works before you set anything up:
  it writes nothing, sends nothing, and prints counts, never a memory's text.

  It reads Claude Code's auto memory, VS Code's repository memory (Copilot
  Chat), and the Codex memories whose directory is this repository. Cursor
  keeps its memories on its servers and Copilot Memory lives on GitHub, so
  neither can be counted.

  A memory has reached a teammate when it is a lesson on the branch your team
  pulls from: origin's default branch, as of your last fetch.

  Options:
    --json         Machine-readable output
    --help, -h     Show this help
`

/** What became of each memory. Every one is counted once, so the fields add up to `memories`. */
export interface Counts {
  memories: number
  /** A lesson on the branch the team pulls from. */
  reached: number
  /** A lesson on this machine, not on that branch yet. */
  onTheWay: number
  /** Could be a lesson, and is none. */
  couldBeShared: number
  /** Names another repository, and is no lesson there. */
  elsewhere: number
  /** About its owner, with what looks like a credential, or with nothing in it to share. */
  staysYours: number
  /** Was a lesson, and somebody deleted it. */
  turnedDown: number
}

export interface ScanReport extends Counts {
  repository: string
  /** Whether OpenCastle is set up here. */
  installed: boolean
  /** The branch `reached` was read from; absent when the repository has no origin. */
  teamBranch?: string
  assistants: Array<Counts & { assistant: string }>
}

const none = (): Counts => ({ memories: 0, reached: 0, onTheWay: 0, couldBeShared: 0, elsewhere: 0, staysYours: 0, turnedDown: 0 })

/** Reads only: a partial clone would fetch what it lacks, and some reads refresh the index. */
const READ_ONLY = { GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0' }

function git(cwd: string, ...args: string[]): string {
  try {
    const env = { ...process.env, ...READ_ONLY }
    return execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).trim()
  } catch {
    return ''
  }
}

/** origin's default branch as this checkout last saw it, or '' when there is none. */
function teamBranch(root: string): string {
  const head = git(root, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD')
  // A checkout made by `git init` and `git fetch` has no origin/HEAD.
  return [head, 'origin/main', 'origin/master'].find((ref) => ref && git(root, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`)) ?? ''
}

/** The names of the files in `dir`, inside the checkout at `root`, that are on the team's branch. */
function onTeamBranch(root: string, dir: string): Set<string> {
  const branch = teamBranch(root)
  if (!branch) return new Set()
  // Relative to `root`, which may be a folder inside its repository. `-z`: git
  // quotes a name that is not ASCII otherwise.
  const out = git(root, 'ls-tree', '--name-only', '-z', branch, '--', `${dir}/`)
  return new Set(out.split('\0').filter(Boolean).map((path) => basename(path)))
}

/** The folder to look from: the nearest with an `.opencastle/`, no higher than the repository's own, which is the default. */
function rootFrom(cwd: string): string {
  const top = git(cwd, 'rev-parse', '--show-toplevel') || cwd
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.opencastle'))) return dir
    if (dir === top || dir === dirname(dir)) return top
  }
}

/** Reads a repository's lessons once, however many memories are about it. */
function lessonFinder(): (_root: string, _memory: MemoryCandidate) => 'reached' | 'onTheWay' | null {
  const read = new Map<string, { bySource: Map<string, string>; shared: Set<string> }>()
  return (root, memory) => {
    let known = read.get(root)
    if (!known) {
      const { lessons } = readLessons(join(root, '.opencastle'))
      const sourced = lessons.flatMap((l) => (l.source ? [[memoryKey(l.source), l.file] as const] : []))
      known = { bySource: new Map(sourced), shared: sourced.length ? onTeamBranch(root, `.opencastle/${LESSONS_DIR}`) : new Set() }
      read.set(root, known)
    }
    const file = known.bySource.get(memoryKey(memory.source)) ?? (memory.before && known.bySource.get(memoryKey(memory.before)))
    if (!file) return null
    return known.shared.has(file) ? 'reached' : 'onTheWay'
  }
}

/**
 * The memory files a teammate has as they are, because a setting points Claude
 * Code's memory at a folder of the repository and the team commits it.
 */
function committed(source: MemorySource, projectRoot: string): Set<string> {
  const real = (path: string): string => (existsSync(path) ? realpathSync(path) : path)
  const inside = relative(real(projectRoot), real(source.where))
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) return new Set()
  return onTeamBranch(projectRoot, inside.split(sep).join('/'))
}

export function buildScan(cwd: string): ScanReport {
  const projectRoot = rootFrom(cwd)
  const lessonOf = lessonFinder()
  const declined = turnedDown(projectRoot)
  const byAssistant = new Map<string, Counts>()

  for (const source of readRepositoryMemory(projectRoot).sources) {
    const counts = byAssistant.get(source.assistant) ?? none()
    byAssistant.set(source.assistant, counts)
    const asTheyAre = committed(source, projectRoot)

    const became = (memory: MemoryCandidate): Exclude<keyof Counts, 'memories'> => {
      if (asTheyAre.has(memory.label)) return 'reached'
      const route = routeMemory(memory, projectRoot)
      if (route.kind === 'held') return 'elsewhere'
      const root = route.kind === 'there' ? route.root : projectRoot
      const lesson = lessonOf(root, recordedIn(root, memory, source.where, root === projectRoot))
      if (lesson) return lesson
      if (route.kind === 'there') return 'elsewhere'
      return declined.has(memoryKey(memory.source)) ? 'turnedDown' : 'couldBeShared'
    }
    for (const memory of source.candidates) counts[became(memory)]++
    for (const [label] of source.skipped) counts[asTheyAre.has(label) ? 'reached' : 'staysYours']++
    counts.memories += source.candidates.length + source.skipped.length
  }

  const assistants = [...byAssistant].filter(([, n]) => n.memories > 0).map(([assistant, n]) => ({ assistant, ...n }))
  const total = none()
  for (const n of assistants) for (const key of Object.keys(total) as Array<keyof Counts>) total[key] += n[key]
  const branch = teamBranch(projectRoot)
  return {
    repository: basename(mainCheckout(projectRoot)),
    installed: existsSync(join(projectRoot, '.opencastle')),
    ...(branch && { teamBranch: branch }),
    ...total,
    assistants,
  }
}

const memories = (n: number): string => (n === 1 ? '1 memory' : `${n} memories`)

/** What became of the memories no teammate has, for the lines under the headline. */
function rest(report: ScanReport): Array<[number, string]> {
  const { couldBeShared, onTheWay, elsewhere, staysYours, turnedDown, teamBranch: branch } = report
  const say = (n: number, one: string, more: string, then = ''): [number, string] => [n, (n === 1 ? one : more) + then]
  return [
    say(couldBeShared, 'could be shared', 'could be shared', ': what an assistant learned about the project'),
    say(onTheWay, 'is a lesson here', 'are lessons here', branch ? `, and not on ${branch} yet` : ', and the repository has no origin to share them'),
    say(elsewhere, 'names another repository', 'name another repository'),
    say(staysYours, 'stays yours', 'stay yours', ': about you, or with what looks like a credential, or empty'),
    say(turnedDown, 'was a lesson, until somebody deleted it', 'were lessons, until somebody deleted them'),
  ].filter(([n]) => n > 0)
}

/** One command, and what it does. */
function next(report: ScanReport): [string, string] | null {
  if (!report.installed) {
    return ['npx opencastle init --dry-run', report.memories > 0 ? 'Shows how a pull request would share them. It writes nothing either.' : 'Shows what OpenCastle would set up. It writes nothing either.']
  }
  if (report.couldBeShared > 0) return ['npx opencastle promote memory --dry-run', 'Lists them. Without --dry-run, it writes each as a lesson for your team to review.']
  if (report.onTheWay > 0) return ['git add .opencastle', 'Then open a pull request. When it is merged, your team has them.']
  return null
}

export default async function scan({ args }: CliContext): Promise<void> {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(HELP)
    return
  }
  const report = buildScan(process.cwd())
  if (args.includes('--json')) {
    console.log(JSON.stringify(report, null, 2))
    return
  }

  console.log(`\n  🏰 ${c.bold(`What the assistants on this machine remember about ${report.repository}`)}\n`)
  if (report.memories === 0) console.log('  Nothing yet: Claude Code, VS Code and Codex keep no memory of this repository here.')
  for (const a of report.assistants) {
    console.log(`  ${a.assistant} holds ${c.bold(memories(a.memories))} about this repo; ${c.bold(String(a.reached))} reached a teammate.`)
  }
  const lines = rest(report)
  if (lines.length > 0) console.log('')
  const width = Math.max(...lines.map(([n]) => String(n).length))
  for (const [n, what] of lines) console.log(`  ${String(n).padStart(width + 2)}  ${what}`)
  console.log(c.dim('\n  Nothing was written, and nothing left this machine.'))
  console.log(c.dim('  Not counted: Cursor and Copilot Memory, which keep theirs on a server.'))
  const step = next(report)
  if (step) console.log(`\n  Next: ${c.cyan(step[0])}\n        ${c.dim(step[1])}`)
  console.log('')
}
