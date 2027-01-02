import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { LESSONS_DIR } from './lessons.js'
import { memoryKey } from './memory-sources.js'

/**
 * Lessons somebody deleted, so that the memory they came from is not made into
 * the same file again when the next session ends.
 *
 * What each memory became is kept beside the runs, on the machine that has the
 * memory: `.opencastle/runs/` is never committed. A file that was written on
 * this branch and is gone was deleted; so was one whose deletion is in this
 * branch's history. One that is missing because another branch has it was not.
 */
const LEDGER = join('.opencastle', 'runs', 'promoted-memories.json')

type Ledger = Record<string, { file: string; branch: string }>

function git(projectRoot: string, ...args: string[]): string {
  try {
    return execFileSync('git', args, { cwd: projectRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}

export interface TurnedDown {
  /** Whether the lesson this memory once became was deleted here. */
  has(_memory: string): boolean
  /** Remember what a memory became. */
  note(_memory: string, _file: string): void
  save(): void
}

export function turnedDown(projectRoot: string): TurnedDown {
  let ledger: Ledger = {}
  try {
    const kept = JSON.parse(readFileSync(join(projectRoot, LEDGER), 'utf8')) as Ledger
    // By today's key: an earlier release wrote a path in one as it was.
    ledger = Object.fromEntries(Object.entries(kept).map(([memory, was]) => [memoryKey(memory), was]))
  } catch {
    // None yet, or not readable: nothing was turned down.
  }
  const branch = git(projectRoot, 'rev-parse', '--abbrev-ref', 'HEAD')
  let changed = false
  return {
    has(memory) {
      const was = ledger[memory]
      if (!was) return false
      const rel = `.opencastle/${LESSONS_DIR}/${was.file}`
      if (existsSync(join(projectRoot, rel))) return false
      return was.branch === branch || git(projectRoot, 'log', '-1', '--diff-filter=D', '--format=%h', '--', rel) !== ''
    },
    note(memory, file) {
      if (ledger[memory]?.file === file && ledger[memory].branch === branch) return
      ledger[memory] = { file, branch }
      changed = true
    },
    save() {
      if (!changed) return
      mkdirSync(dirname(join(projectRoot, LEDGER)), { recursive: true })
      writeFileSync(join(projectRoot, LEDGER), `${JSON.stringify(ledger, null, 2)}\n`)
    },
  }
}
