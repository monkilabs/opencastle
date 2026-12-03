/**
 * The engine against real git repositories, with stub agents.
 *
 * Each test here reproduces a way the old engine lost or misreported work —
 * see the audit in the convoy rework — and checks the history it leaves behind,
 * not only the statuses it records.
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir, hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createConvoyEngine, defaultBranchName, shortConvoyId, type ConvoyEngineOptions } from './engine.js'
import { createConvoyStore } from './store.js'
import { createWorktreeManager, ensureRootWorktree, listAllWorktrees, type WorktreeManager } from './worktree.js'
import { _resetAllowlistCache, _setAllowlistConfigPath } from './gates.js'
import type { AgentAdapter, ExecuteOptions, ExecuteResult, Task, TaskSpec } from './spec-types.js'

let repo: string

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
}

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'convoy-git-')))
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 't')
  writeFileSync(join(repo, 'README.md'), '# proj\n')
  writeFileSync(join(repo, '.gitignore'), '.opencastle/\n')
  git('add', '-A')
  git('commit', '-qm', 'init')
  _setAllowlistConfigPath('/nonexistent/secret-scan-config.yml')
  _resetAllowlistCache()
})

afterEach(() => {
  rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

type Behaviour = (task: Task, options: ExecuteOptions) => Promise<ExecuteResult> | ExecuteResult

/** An agent that runs `behaviour` in the worktree it is given. */
function stubAdapter(behaviour: Behaviour, name = 'stub'): AgentAdapter & { execute: ReturnType<typeof vi.fn>; kill: ReturnType<typeof vi.fn> } {
  return {
    name,
    isAvailable: vi.fn().mockResolvedValue(true),
    execute: vi.fn(async (task: Task, options: ExecuteOptions = {}) => behaviour(task, options)),
    kill: vi.fn(),
  } as unknown as AgentAdapter & { execute: ReturnType<typeof vi.fn>; kill: ReturnType<typeof vi.fn> }
}

/** Writes `<task id>.txt` in its worktree, or whatever the task names. */
const writesOwnFile: Behaviour = (task, options) => {
  writeFileSync(join(options.cwd!, `${task.id}.txt`), `${task.id}\n`)
  return { success: true, output: 'done', exitCode: 0 }
}

function spec(tasks: Array<Partial<Task> & { id: string }>, extra: Partial<TaskSpec> = {}): TaskSpec {
  return {
    name: 'Git Convoy',
    concurrency: 2,
    on_failure: 'continue',
    adapter: 'stub',
    defaults: { review: 'none' },
    tasks: tasks.map((t) => ({
      prompt: `Do ${t.id}`,
      agent: 'developer',
      timeout: '30s',
      depends_on: [],
      files: [],
      description: t.id,
      max_retries: 0,
      ...t,
    })),
    ...extra,
  }
}

function engine(opts: Partial<ConvoyEngineOptions> & Pick<ConvoyEngineOptions, 'spec' | 'adapter'>) {
  return createConvoyEngine({
    specYaml: 'name: git-convoy',
    basePath: repo,
    handleSignals: false,
    output: { write: () => true, isTTY: false },
    ...opts,
  })
}

/**
 * Wait until the run's own log says `taskId` was merged.
 *
 * The conflict tests need one task to merge before the other finishes. A fixed
 * sleep did that on an idle machine and not under load: the first task's
 * commit and merge outran the sleep, the order flipped, and the task with no
 * retry left took the conflict instead.
 */
async function mergedFirst(taskId: string): Promise<void> {
  const dir = join(repo, '.opencastle', 'logs', 'convoys')
  const merged = (): boolean => {
    if (!existsSync(dir)) return false
    return readdirSync(dir).some((f) =>
      readFileSync(join(dir, f), 'utf8').split('\n').some((line) => line.includes('"type":"task_merged"') && line.includes(`"task_id":"${taskId}"`)))
  }
  for (let i = 0; i < 400 && !merged(); i++) await new Promise((r) => setTimeout(r, 25))
  if (!merged()) throw new Error(`${taskId} was never merged`)
}

/** Every task that did not finish, and why: the message a failing assertion should carry. */
function whyNotDone(convoyId: string): string {
  const store = createConvoyStore(join(repo, '.opencastle', 'convoy.db'))
  try {
    return store.getTasksByConvoy(convoyId)
      .filter((t) => t.status !== 'done')
      .map((t) => `${t.id}: ${t.status} — ${String(t.output ?? '').slice(0, 600)}`)
      .join('\n')
  } finally {
    store.close()
  }
}

function filesOn(branch: string): string[] {
  return git('ls-tree', '--name-only', '-r', branch).split('\n').filter(Boolean).sort()
}

describe('work lands on a branch of its own', () => {
  it('keeps every one of 8 parallel tasks, and leaves the user’s checkout alone', async () => {
    const before = git('rev-parse', 'HEAD')
    const tasks = Array.from({ length: 8 }, (_, i) => ({ id: `t${i + 1}`, files: [`t${i + 1}.txt`] }))
    const result = await engine({ spec: spec(tasks, { concurrency: 8 }), adapter: stubAdapter(writesOwnFile) }).run()

    expect(result.status, whyNotDone(result.convoyId)).toBe('done')
    expect(result.summary.done).toBe(8)
    expect(result.branch).toBe(defaultBranchName('Git Convoy', result.convoyId))
    expect(result.baseRef).toBe('main')
    // All eight on the branch…
    expect(filesOn(result.branch!)).toEqual(['.gitignore', 'README.md', ...tasks.map((t) => `t${t.id.slice(1)}.txt`)].sort())
    // …and none of it in the user's checkout, which is where it was, clean.
    expect(git('rev-parse', 'HEAD')).toBe(before)
    expect(git('rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')
    expect(git('status', '--porcelain')).toBe('')
    // The integration worktree is gone; the branch is the result.
    expect((await listAllWorktrees(repo)).map((w) => w.path)).toEqual([repo])
  })

  it('refuses to merge into the branch the user has checked out', async () => {
    const adapter = stubAdapter(writesOwnFile)
    await expect(engine({ spec: spec([{ id: 'a' }], { branch: 'main' }), adapter }).run()).rejects.toThrow(/checked out/)
    expect(adapter.execute).not.toHaveBeenCalled()
  })

  it('refuses a caller-supplied checkout that is the user’s own', async () => {
    // The pipeline passes `_convoyWorktreeDir: null`, meaning "merge in
    // basePath"; with no pipeline branch, basePath was the user's checkout.
    const adapter = stubAdapter(writesOwnFile)
    await expect(engine({ spec: spec([{ id: 'a' }]), adapter, _convoyWorktreeDir: null }).run())
      .rejects.toThrow(/Refusing to merge convoy work into/)
    expect(adapter.execute).not.toHaveBeenCalled()
  })

  it('writes the event log to the main repository, never into a worktree it removes', async () => {
    const result = await engine({ spec: spec([{ id: 'a', files: ['a.txt'] }]), adapter: stubAdapter(writesOwnFile) }).run()
    expect(result.logPath).toBe(join(repo, '.opencastle', 'logs', 'convoys', `${result.convoyId}.ndjson`))
    const lines = readFileSync(result.logPath!, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { type: string })
    expect(lines.map((l) => l.type)).toContain('task_merged')
    expect(lines.map((l) => l.type)).toContain('convoy_finished')
  })
})

describe('the change is committed before anything checks it', () => {
  it('secret_scan sees an uncommitted file the agent wrote', async () => {
    // Gates diffed base..HEAD before anything was committed, so a secret the
    // agent left uncommitted was never scanned.
    const token = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789AB'
    const adapter = stubAdapter((_task, options) => {
      writeFileSync(join(options.cwd!, 'config.ts'), `export const token = "${token}"\n`)
      return { success: true, output: 'done', exitCode: 0 }
    })
    const result = await engine({
      spec: spec([{ id: 'leaky', files: ['config.ts'] }], { defaults: { review: 'none', built_in_gates: { secret_scan: true } } }),
      adapter,
    }).run()

    expect(result.status).toBe('failed')
    const store = createConvoyStore(join(repo, '.opencastle', 'convoy.db'))
    const task = store.getTask('leaky', result.convoyId)!
    store.close()
    expect(task.status).toBe('gate-failed')
    expect(task.output).toContain('secret_scan')
    // Reported without quoting the secret.
    expect(task.output).not.toContain(token)
    expect(filesOn(result.branch!)).not.toContain('config.ts')
  })
})

describe('what merges is the commit the checks passed', () => {
  function taskRow(convoyId: string, id: string) {
    const store = createConvoyStore(join(repo, '.opencastle', 'convoy.db'))
    try {
      return store.getTask(id, convoyId)!
    } finally {
      store.close()
    }
  }

  it('merges the work of an agent that ran `git checkout -b` in its worktree', async () => {
    // A rule like "branch first, never commit to main" makes an agent do this.
    // The engine merged `convoy-<id>` by name, still at the task's starting
    // commit: "Already up to date", the task done with a merged_commit the
    // branch did not have, and the worktree and its commits removed.
    const adapter = stubAdapter((task, options) => {
      execFileSync('git', ['checkout', '-qb', `agent/${task.id}`], { cwd: options.cwd! })
      writeFileSync(join(options.cwd!, `${task.id}.txt`), `${task.id}\n`)
      execFileSync('git', ['add', '-A'], { cwd: options.cwd! })
      execFileSync('git', ['commit', '-qm', `agent work on ${task.id}`], { cwd: options.cwd! })
      return { success: true, output: 'done', exitCode: 0 }
    })
    const result = await engine({ spec: spec([{ id: 'a', files: ['a.txt'] }]), adapter }).run()

    expect(result.status, whyNotDone(result.convoyId)).toBe('done')
    expect(filesOn(result.branch!)).toContain('a.txt')
    git('merge-base', '--is-ancestor', taskRow(result.convoyId, 'a').merged_commit!, result.branch!)
  })

  it('merges what a task’s gate fixed, as part of the work', async () => {
    // A gate that fixes as it checks, `eslint --fix` or `prettier --write`.
    // Its changes were left out of the commit the checks passed, and every
    // task whose gates formatted anything failed at the merge.
    const adapter = stubAdapter(writesOwnFile)
    const result = await engine({
      spec: spec([{ id: 'a', files: ['a.txt'], gates: ['node -e "require(\'fs\').appendFileSync(\'a.txt\', \'fixed by the gate\\n\')"'] }]),
      adapter,
    }).run()

    expect(result.status, whyNotDone(result.convoyId)).toBe('done')
    expect(git('show', `${result.branch!}:a.txt`)).toBe('a\nfixed by the gate')
    git('merge-base', '--is-ancestor', taskRow(result.convoyId, 'a').merged_commit!, result.branch!)
  }, 30_000)

  it('scans what a gate wrote before it merges', async () => {
    const token = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789AB'
    const adapter = stubAdapter(writesOwnFile)
    const result = await engine({
      spec: spec(
        [{ id: 'a', files: ['a.txt'], gates: [`node -e "require('fs').writeFileSync('gen.ts', 'export const t = \\"${token}\\"\\n')"`] }],
        { defaults: { review: 'none', built_in_gates: { secret_scan: true } } },
      ),
      adapter,
    }).run()

    expect(result.status).toBe('failed')
    const row = taskRow(result.convoyId, 'a')
    expect(row.status).toBe('gate-failed')
    expect(row.output).toContain('secret_scan')
    expect(filesOn(result.branch!)).not.toContain('gen.ts')
  }, 30_000)

  it('does not merge a file a post_task hook wrote after the checks, keeps it, and says where a fix belongs', async () => {
    const adapter = stubAdapter(writesOwnFile)
    const result = await engine({
      spec: spec([{
        id: 'a',
        files: ['a.txt'],
        hooks: [{ type: 'command', on: 'post_task', command: 'node -e "require(\'fs\').writeFileSync(\'late.txt\', \'unchecked\\n\')"' }],
      }]),
      adapter,
    }).run()

    expect(result.status).toBe('failed')
    expect(filesOn(result.branch!)).not.toContain('a.txt')
    const row = taskRow(result.convoyId, 'a')
    expect(row.output).toContain('late.txt')
    expect(row.output).toContain('post_task hook')
    expect(row.output).toContain('task\'s gates')
    const kept = result.keptBranches?.find((k) => k.taskId === 'a')
    expect(kept).toBeDefined()
    expect(git('show', `${kept!.branch}:late.txt`)).toBe('unchecked')
    expect(git('show', `${kept!.branch}:a.txt`)).toBe('a')
  }, 30_000)

  it('stops a task whose agent switched to another base, before anything checks it, and keeps the work', async () => {
    // `git switch -c x <older commit>`: the diff from the task's start would
    // undo everything since, and the merge would bring something else.
    writeFileSync(join(repo, 'later.txt'), 'later\n')
    git('add', '-A')
    git('commit', '-qm', 'later')
    const adapter = stubAdapter((task, options) => {
      execFileSync('git', ['switch', '-qc', `agent/${task.id}`, 'HEAD~1'], { cwd: options.cwd! })
      writeFileSync(join(options.cwd!, `${task.id}.txt`), `${task.id}\n`)
      execFileSync('git', ['add', '-A'], { cwd: options.cwd! })
      execFileSync('git', ['commit', '-qm', `agent work on ${task.id}`], { cwd: options.cwd! })
      return { success: true, output: 'done', exitCode: 0 }
    })
    const result = await engine({
      spec: spec([{ id: 'a', files: ['a.txt'], gates: ['node -e "process.exit(0)"'] }], { defaults: { review: 'none', built_in_gates: { secret_scan: true } } }),
      adapter,
    }).run()

    expect(result.status).toBe('failed')
    const row = taskRow(result.convoyId, 'a')
    expect(row.output).toContain('not built on the task')
    expect(filesOn(result.branch!)).toEqual(['.gitignore', 'README.md', 'later.txt'])
    const kept = result.keptBranches?.find((k) => k.taskId === 'a')
    expect(kept).toBeDefined()
    expect(git('show', `${kept!.branch}:a.txt`)).toBe('a')
    // Stopped before its gates: none of them ran.
    const log = readFileSync(result.logPath!, 'utf8')
    expect(log).not.toContain('"type":"gate_result"')
  }, 30_000)

  it('removes a branch the agent made once its work is merged, and never one that was there before', async () => {
    git('branch', 'feature/theirs')
    const adapter = stubAdapter((task, options) => {
      execFileSync('git', ['checkout', '-qb', `agent/${task.id}`], { cwd: options.cwd! })
      writeFileSync(join(options.cwd!, `${task.id}.txt`), `${task.id}\n`)
      return { success: true, output: 'done', exitCode: 0 }
    })
    const theirs = stubAdapter((task, options) => {
      execFileSync('git', ['checkout', '-q', 'feature/theirs'], { cwd: options.cwd! })
      writeFileSync(join(options.cwd!, `${task.id}.txt`), `${task.id}\n`)
      return { success: true, output: 'done', exitCode: 0 }
    })
    const first = await engine({ spec: spec([{ id: 'a', files: ['a.txt'] }]), adapter }).run()
    expect(first.status, whyNotDone(first.convoyId)).toBe('done')
    expect(git('branch', '--list', 'agent/a')).toBe('')

    const second = await engine({ spec: spec([{ id: 'b', files: ['b.txt'] }]), adapter: theirs }).run()
    expect(second.status, whyNotDone(second.convoyId)).toBe('done')
    expect(git('branch', '--list', 'feature/theirs')).not.toBe('')
  }, 30_000)
})

describe('symlinks out of the repository', () => {
  function taskRow(convoyId: string, id: string) {
    const store = createConvoyStore(join(repo, '.opencastle', 'convoy.db'))
    try {
      return store.getTask(id, convoyId)!
    } finally {
      store.close()
    }
  }

  it('fail a task that adds one inside its declared directory, and none of its work merges', async () => {
    // The scan looked at the declared paths only, so a link inside a declared
    // directory went unchecked and merged.
    const adapter = stubAdapter((_task, options) => {
      mkdirSync(join(options.cwd!, 'src', 'auth'), { recursive: true })
      writeFileSync(join(options.cwd!, 'src', 'auth', 'service.ts'), 'export {}\n')
      symlinkSync(dirname(repo), join(options.cwd!, 'src', 'auth', 'keys'))
      return { success: true, output: 'done', exitCode: 0 }
    })
    const result = await engine({ spec: spec([{ id: 'linker', files: ['src/auth/'] }]), adapter }).run()

    expect(result.status).toBe('failed')
    const task = taskRow(result.convoyId, 'linker')
    expect(task.status).toBe('failed')
    expect(task.output).toContain('symlink_escape_post_task: "src/auth/keys"')
    expect(filesOn(result.branch!)).toEqual(['.gitignore', 'README.md'])
  })

  it('fail a task that declares no files and adds one', async () => {
    const adapter = stubAdapter((_task, options) => {
      symlinkSync(dirname(repo), join(options.cwd!, 'leak'))
      return { success: true, output: 'done', exitCode: 0 }
    })
    const result = await engine({ spec: spec([{ id: 'linker' }]), adapter }).run()

    expect(result.status).toBe('failed')
    expect(taskRow(result.convoyId, 'linker').output).toContain('symlink_escape_post_task: "leak"')
    expect(filesOn(result.branch!)).not.toContain('leak')
  })

  it('stop a task before its agent runs when its declared directory already holds one', async () => {
    mkdirSync(join(repo, 'src'))
    symlinkSync(dirname(repo), join(repo, 'src', 'vendor'))
    git('add', '-A')
    git('commit', '-qm', 'vendor link')
    const adapter = stubAdapter(writesOwnFile)
    const result = await engine({ spec: spec([{ id: 'edits-src', files: ['src/'] }]), adapter }).run()

    expect(adapter.execute).not.toHaveBeenCalled()
    const task = taskRow(result.convoyId, 'edits-src')
    expect(task.status).toBe('failed')
    expect(task.output).toContain('symlink_escape: "src/vendor"')
  })
})

describe('merge conflicts', () => {
  it('re-runs the conflicting task once, from the tip that now holds the other change', async () => {
    const prompts: Record<string, string[]> = {}
    const adapter = stubAdapter(async (task, options) => {
      ;(prompts[task.id] ??= []).push(task.prompt)
      // Neither declared shared.txt, so both run at once and both write it.
      writeFileSync(join(options.cwd!, 'shared.txt'), `from ${task.id}\n`)
      if (task.id === 'b' && prompts.b.length === 1) await mergedFirst('a')
      return { success: true, output: 'done', exitCode: 0 }
    })
    const result = await engine({ spec: spec([{ id: 'a' }, { id: 'b', max_retries: 1 }]), adapter }).run()

    expect(result.status).toBe('done')
    expect(prompts.a).toHaveLength(1)
    expect(prompts.b).toHaveLength(2)
    expect(prompts.b[1]).toContain('conflicted with work merged while you ran, in: shared.txt')
    expect(prompts.b[1]).toContain('### Instructions\nDo b')
    expect(git('show', `${result.branch}:shared.txt`)).toBe('from b')
  })

  it('fails the task and keeps its branch when no retry is left for a re-run', async () => {
    const adapter = stubAdapter(async (task, options) => {
      writeFileSync(join(options.cwd!, 'shared.txt'), `from ${task.id}\n`)
      if (task.id === 'b') {
        writeFileSync(join(options.cwd!, 'b-only.txt'), 'b\n')
        await mergedFirst('a')
      }
      return { success: true, output: 'done', exitCode: 0 }
    })
    const result = await engine({
      spec: spec([{ id: 'a', max_retries: 0 }, { id: 'b', max_retries: 0 }]),
      adapter,
    }).run()

    expect(result.status).toBe('failed')
    expect(result.keptBranches).toHaveLength(1)
    const kept = result.keptBranches![0]
    expect(kept.taskId).toBe('b')
    // The work is still there, on the kept branch.
    expect(git('show', `${kept.branch}:b-only.txt`)).toBe('b')
    const store = createConvoyStore(join(repo, '.opencastle', 'convoy.db'))
    const types = store.getEvents(result.convoyId).map((e) => e.type)
    store.close()
    expect(types).toContain('merge_conflict_detected')
    expect(types).toContain('merge_failed')
  })
})

describe('resume', () => {
  function seedOldRun(convoyId: string, statuses: Record<string, string>, deps: Record<string, string[]> = {}): void {
    mkdirSync(join(repo, '.opencastle'), { recursive: true })
    const store = createConvoyStore(join(repo, '.opencastle', 'convoy.db'))
    // The old engine recorded the user's own branch here even when the spec named none.
    store.insertConvoy({
      id: convoyId, name: 'Old Run', spec_hash: 'x', status: 'failed', branch: 'main',
      created_at: new Date().toISOString(), spec_yaml: 'name: old',
    })
    for (const [id, status] of Object.entries(statuses)) {
      store.insertTask({
        id, convoy_id: convoyId, phase: deps[id] ? 1 : 0, prompt: `Do ${id}`, agent: 'developer', adapter: null,
        model: null, timeout_ms: 30_000, status: status as never, retries: 1, max_retries: 1,
        files: JSON.stringify([`${id}.txt`]), depends_on: deps[id] ? JSON.stringify(deps[id]) : null, gates: null,
      })
    }
    store.close()
  }

  it('continues a run recorded without a branch of its own, and re-runs the dependents a failure skipped', async () => {
    // Old engine: resume crashed with "'main' is already used by worktree",
    // and retry never reset the skipped dependent, then reported done.
    seedOldRun('convoy-old', { a: 'failed', b: 'skipped' }, { b: ['a'] })
    const adapter = stubAdapter(writesOwnFile)
    const result = await engine({
      spec: spec([{ id: 'a', files: ['a.txt'] }, { id: 'b', files: ['b.txt'], depends_on: ['a'] }]),
      adapter,
    }).resume('convoy-old')

    expect(result.status).toBe('done')
    expect(adapter.execute.mock.calls.map(([t]) => (t as Task).id)).toEqual(['a', 'b'])
    expect(result.branch).toBe(defaultBranchName('Old Run', 'convoy-old'))
    expect(filesOn(result.branch!)).toEqual(['.gitignore', 'README.md', 'a.txt', 'b.txt'])
    expect(git('status', '--porcelain')).toBe('')
    const store = createConvoyStore(join(repo, '.opencastle', 'convoy.db'))
    const convoy = store.getConvoy('convoy-old')!
    const tasks = store.getTasksByConvoy('convoy-old')
    store.close()
    expect(convoy.branch).toBe(result.branch)
    expect(convoy.base_ref).toBe('main')
    // A failed task got its retry budget back.
    expect(tasks.find((t) => t.id === 'a')!.retries).toBe(0)
  })

  it('takes over at once after a run that was killed: dead lock, stale worktree, running task', async () => {
    const convoyId = 'convoy-killed'
    const branch = 'convoy/killed-abc123'
    git('branch', branch)
    // The killed run's integration worktree is still registered and holds the branch.
    await ensureRootWorktree({ repoRoot: repo, branch, base: 'main', dirName: 'killed' })
    const store = createConvoyStore(join(repo, '.opencastle', 'convoy.db'))
    store.insertConvoy({ id: convoyId, name: 'Killed', spec_hash: 'x', status: 'running', branch, base_ref: 'main', created_at: new Date().toISOString(), spec_yaml: 'name: k' })
    store.insertTask({ id: 'a', convoy_id: convoyId, phase: 0, prompt: 'Do a', agent: 'developer', adapter: null, model: null, timeout_ms: 30_000, status: 'running', retries: 0, max_retries: 0, files: JSON.stringify(['a.txt']), depends_on: null, gates: null })
    store.close()
    // The dead process's lock, with a heartbeat one second old.
    const db = new DatabaseSync(join(repo, '.opencastle', 'convoy.db'))
    const now = new Date().toISOString()
    db.prepare('INSERT OR REPLACE INTO engine_lock (id, pid, hostname, started_at, last_heartbeat) VALUES (1, ?, ?, ?, ?)').run(999_999, hostname(), now, now)
    db.close()

    const result = await engine({ spec: spec([{ id: 'a', files: ['a.txt'] }]), adapter: stubAdapter(writesOwnFile) }).resume(convoyId)

    expect(result.status).toBe('done')
    expect(result.branch).toBe(branch)
    expect(filesOn(branch)).toContain('a.txt')
    expect((await listAllWorktrees(repo)).map((w) => w.path)).toEqual([repo])
  })

  it('from a linked checkout, leaves another convoy’s worktrees alone and clears only its own', async () => {
    // A linked checkout has its own `.opencastle/` — its own lock and
    // database — but the worktrees folder is the main repository's, shared.
    // Resume cleared the whole folder: a convoy running in the main checkout
    // lost a task worktree, uncommitted agent work and all.
    const linked = realpathSync(mkdtempSync(join(tmpdir(), 'convoy-linked-')))
    rmSync(linked, { recursive: true })
    git('worktree', 'add', '-q', linked, '-b', 'feature', 'main')
    try {
      const manager = createWorktreeManager(repo)
      // Another convoy, live, in the main checkout.
      const theirs = await manager.create('ffffff-their-task-1', 'main')
      writeFileSync(join(theirs, 'wip.txt'), 'uncommitted agent work\n')
      // This convoy's own, left behind when its run died.
      const convoyId = 'convoy-linked'
      const mine = await manager.create(`${shortConvoyId(convoyId)}-a-1`, 'main')

      const branch = 'convoy/linked-run'
      git('branch', branch, 'main')
      mkdirSync(join(linked, '.opencastle'), { recursive: true })
      const store = createConvoyStore(join(linked, '.opencastle', 'convoy.db'))
      store.insertConvoy({ id: convoyId, name: 'Linked', spec_hash: 'x', status: 'failed', branch, base_ref: 'feature', created_at: new Date().toISOString(), spec_yaml: 'name: l' })
      store.insertTask({ id: 'a', convoy_id: convoyId, phase: 0, prompt: 'Do a', agent: 'developer', adapter: null, model: null, timeout_ms: 30_000, status: 'running', retries: 0, max_retries: 0, files: JSON.stringify(['a.txt']), depends_on: null, gates: null })
      store.close()

      const result = await engine({ basePath: linked, spec: spec([{ id: 'a', files: ['a.txt'] }]), adapter: stubAdapter(writesOwnFile) }).resume(convoyId)

      expect(result.status, whyNotDone(convoyId)).toBe('done')
      expect(readFileSync(join(theirs, 'wip.txt'), 'utf8')).toBe('uncommitted agent work\n')
      expect(git('branch', '--list', 'convoy-ffffff-their-task-1')).not.toBe('')
      expect(existsSync(mine)).toBe(false)
    } finally {
      try { git('worktree', 'remove', '--force', linked) } catch { /* already gone */ }
      rmSync(linked, { recursive: true, force: true })
    }
  })

  it('keeps a branch kept after a failed merge when the re-run merges nothing', async () => {
    // The task's next finish deleted the kept branch as "superseded", also
    // when the re-run changed nothing: the work the failure message said was
    // kept, gone, and none of it on the convoy branch.
    const convoyId = 'convoy-kept'
    const branch = 'convoy/kept-run'
    git('branch', branch, 'main')
    git('branch', 'convoy-kept-b-1', 'main')
    const keptTip = (() => {
      const wt = join(repo, '..', `${repo.split('/').pop()}-kept`)
      git('worktree', 'add', '-q', wt, 'convoy-kept-b-1')
      writeFileSync(join(wt, 'b.txt'), 'the kept work\n')
      execFileSync('git', ['add', '-A'], { cwd: wt })
      execFileSync('git', ['commit', '-qm', 'b'], { cwd: wt })
      const tip = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: wt, encoding: 'utf8' }).trim()
      git('worktree', 'remove', '--force', wt)
      return tip
    })()
    mkdirSync(join(repo, '.opencastle'), { recursive: true })
    const store = createConvoyStore(join(repo, '.opencastle', 'convoy.db'))
    store.insertConvoy({ id: convoyId, name: 'Kept', spec_hash: 'x', status: 'failed', branch, base_ref: 'main', created_at: new Date().toISOString(), spec_yaml: 'name: k' })
    store.insertTask({ id: 'b', convoy_id: convoyId, phase: 0, prompt: 'Do b', agent: 'developer', adapter: null, model: null, timeout_ms: 30_000, status: 'failed', retries: 0, max_retries: 0, files: JSON.stringify([]), depends_on: null, gates: null })
    store.updateTaskStatus('b', convoyId, 'failed', { branch: 'convoy-kept-b-1' })
    store.close()

    const nothing = stubAdapter(() => ({ success: true, output: 'nothing to do', exitCode: 0 }))
    const result = await engine({ spec: spec([{ id: 'b' }]), adapter: nothing }).resume(convoyId)

    expect(result.status, whyNotDone(convoyId)).toBe('done')
    expect(git('rev-parse', 'convoy-kept-b-1')).toBe(keptTip)
    expect(result.keptBranches).toEqual([{ taskId: 'b', branch: 'convoy-kept-b-1' }])
  })

  it('deletes a kept branch once its work is on the convoy branch', async () => {
    const convoyId = 'convoy-landed'
    const branch = 'convoy/landed-run'
    git('branch', branch, 'main')
    git('branch', 'convoy-landed-b-1', 'main')
    mkdirSync(join(repo, '.opencastle'), { recursive: true })
    const store = createConvoyStore(join(repo, '.opencastle', 'convoy.db'))
    store.insertConvoy({ id: convoyId, name: 'Landed', spec_hash: 'x', status: 'failed', branch, base_ref: 'main', created_at: new Date().toISOString(), spec_yaml: 'name: l' })
    store.insertTask({ id: 'b', convoy_id: convoyId, phase: 0, prompt: 'Do b', agent: 'developer', adapter: null, model: null, timeout_ms: 30_000, status: 'failed', retries: 0, max_retries: 0, files: JSON.stringify(['b.txt']), depends_on: null, gates: null })
    store.updateTaskStatus('b', convoyId, 'failed', { branch: 'convoy-landed-b-1' })
    store.close()

    const result = await engine({ spec: spec([{ id: 'b', files: ['b.txt'] }]), adapter: stubAdapter(writesOwnFile) }).resume(convoyId)

    expect(result.status, whyNotDone(convoyId)).toBe('done')
    expect(git('branch', '--list', 'convoy-landed-b-1')).toBe('')
    expect(result.keptBranches).toEqual([])
  })
})

describe('interrupting a run', () => {
  it('kills running agents, requeues their tasks, releases the lock and resolves with 130', async () => {
    const controller = new AbortController()
    // `slow` runs until it is killed. A fixed two seconds ran out first on a
    // loaded machine, and the run then ended failed rather than interrupted.
    let release: () => void = () => {}
    const killed = new Promise<void>((r) => (release = r))
    const adapter = stubAdapter(async (task, options) => {
      if (task.id === 'slow') {
        await killed
        return { success: false, output: 'killed', exitCode: 143 }
      }
      writeFileSync(join(options.cwd!, `${task.id}.txt`), 'x\n')
      return { success: true, output: 'done', exitCode: 0 }
    })
    const tasks = [
      { id: 'quick', files: ['quick.txt'] },
      { id: 'slow', files: ['slow.txt'] },
      { id: 'later', files: ['later.txt'], depends_on: ['slow'] },
    ]
    adapter.kill.mockImplementation(() => release())
    const run = engine({
      spec: spec(tasks, { concurrency: 2 }),
      adapter,
      signal: controller.signal,
    }).run()
    // Interrupt once `quick` has merged and `slow` is still running.
    const dbFile = join(repo, '.opencastle', 'convoy.db')
    for (let i = 0; i < 200; i++) {
      await new Promise((r) => setTimeout(r, 50))
      try {
        const db = new DatabaseSync(dbFile, { readOnly: true })
        const row = db.prepare("SELECT status FROM task WHERE id = 'quick'").get() as { status: string } | undefined
        db.close()
        if (row?.status === 'done') break
      } catch { /* not created yet */ }
    }
    controller.abort()
    const result = await run

    expect(result.status).toBe('interrupted')
    expect(result.exitCode).toBe(130)
    expect(adapter.kill).toHaveBeenCalledWith(expect.objectContaining({ id: 'slow' }))
    const store = createConvoyStore(join(repo, '.opencastle', 'convoy.db'))
    const byId = Object.fromEntries(store.getTasksByConvoy(result.convoyId).map((t) => [t.id, t.status]))
    const convoy = store.getConvoy(result.convoyId)!
    store.close()
    expect(convoy.status).toBe('interrupted')
    expect(byId.quick).toBe('done')
    expect(byId.slow).toBe('pending')
    expect(byId.later).toBe('pending')

    // The lock is free and the run carries on where it stopped.
    const again = stubAdapter(writesOwnFile)
    const resumed = await engine({ spec: spec(tasks), adapter: again }).resume(result.convoyId)
    expect(again.execute.mock.calls.map(([t]) => (t as Task).id)).toEqual(['slow', 'later'])
    expect(resumed.status).toBe('done')
    expect(filesOn(resumed.branch!)).toEqual(['.gitignore', 'README.md', 'later.txt', 'quick.txt', 'slow.txt'])
  })
})

describe('a run that stops between a merge and "done"', () => {
  // After a task's merge the engine still removes its worktree (slow once a
  // gate installed node_modules), saves its outputs and writes "done". A run
  // that stopped in that window left the task running, and resume ran work
  // already on the branch a second time: the no-op gate failed it, or the
  // agent applied the change twice.
  const tasks = [{ id: 'a', files: ['a.txt'] }]
  const dbFile = (): string => join(repo, '.opencastle', 'convoy.db')

  function taskRow(convoyId: string, file = dbFile()): { status: string; merged_commit: string | null; output: string | null } {
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      return db.prepare('SELECT status, merged_commit, output FROM task WHERE convoy_id = ? AND id = ?').get(convoyId, 'a') as never
    } finally {
      db.close()
    }
  }

  /**
   * Run `a` to the end, and keep what a kill during its worktree's removal
   * leaves on disk: the database as it is then, and the branch with the merge.
   */
  async function runAndSnapshotAtRemoval(): Promise<{ convoyId: string; branch: string; snapshot: string }> {
    const snapshot = join(repo, '..', `${repo.split('/').pop()}-killed.db`)
    const real = createWorktreeManager(repo)
    let taken = false
    const wt: WorktreeManager = {
      ...real,
      async remove(path, opts) {
        if (!taken) {
          taken = true
          const db = new DatabaseSync(dbFile())
          db.exec(`VACUUM INTO '${snapshot}'`)
          db.close()
        }
        return real.remove(path, opts)
      },
    }
    const result = await engine({ spec: spec(tasks), adapter: stubAdapter(writesOwnFile), _worktreeManager: wt }).run()
    expect(result.status).toBe('done')
    expect(taken).toBe(true)
    return { convoyId: result.convoyId, branch: result.branch!, snapshot }
  }

  /** Put the killed run's database back, as `resume` would find it. */
  function restore(snapshot: string): void {
    for (const f of [dbFile(), `${dbFile()}-wal`, `${dbFile()}-shm`]) rmSync(f, { force: true })
    copyFileSync(snapshot, dbFile())
    rmSync(snapshot, { force: true })
  }

  it('records the merged commit before it removes the worktree', async () => {
    const { convoyId, branch, snapshot } = await runAndSnapshotAtRemoval()
    const atRemoval = taskRow(convoyId, snapshot)
    rmSync(snapshot, { force: true })

    expect(atRemoval.status).toBe('running')
    expect(atRemoval.merged_commit).toMatch(/^[0-9a-f]{40}$/)
    expect(atRemoval.output).toBe('done')
    // Throws unless the commit is on the convoy branch.
    git('merge-base', '--is-ancestor', atRemoval.merged_commit!, branch)
  })

  it('resume counts a task killed after its merge as done, and starts no agent for it', async () => {
    const { convoyId, branch, snapshot } = await runAndSnapshotAtRemoval()
    const tip = git('rev-parse', branch)
    restore(snapshot)
    expect(taskRow(convoyId).status).toBe('running')

    const again = stubAdapter(writesOwnFile)
    const resumed = await engine({ spec: spec(tasks), adapter: again }).resume(convoyId)

    expect(again.execute).not.toHaveBeenCalled()
    expect(resumed.status).toBe('done')
    expect(taskRow(convoyId)).toMatchObject({ status: 'done', output: 'done' })
    expect(git('rev-parse', branch)).toBe(tip)
    expect((await listAllWorktrees(repo)).map((w) => w.path)).toEqual([repo])
  })

  it('runs the task again when the branch no longer has its commit', async () => {
    const { convoyId, branch, snapshot } = await runAndSnapshotAtRemoval()
    restore(snapshot)
    // Someone reset the convoy branch, dropping the merge.
    git('branch', '-f', branch, 'main')

    const again = stubAdapter(writesOwnFile)
    const resumed = await engine({ spec: spec(tasks), adapter: again }).resume(convoyId)

    expect(again.execute.mock.calls.map(([t]) => (t as Task).id)).toEqual(['a'])
    expect(resumed.status).toBe('done')
    expect(filesOn(branch)).toContain('a.txt')
    // The new run's merge is the one recorded now.
    git('merge-base', '--is-ancestor', taskRow(convoyId).merged_commit!, branch)
  })

  it('counts a merged task as done when an interrupt outlasts its wind-down, and resume runs nothing again', async () => {
    const real = createWorktreeManager(repo)
    let reached: () => void = () => {}
    const atRemoval = new Promise<void>((r) => (reached = r))
    let release: () => void = () => {}
    const held = new Promise<void>((r) => (release = r))
    const wt: WorktreeManager = {
      ...real,
      async remove(path, opts) {
        // A removal that is still running when the grace period ends. The run
        // lets go of it; resume removes the worktree.
        reached()
        await held
        void path; void opts
      },
    }
    const controller = new AbortController()
    const run = engine({
      spec: spec(tasks),
      adapter: stubAdapter(writesOwnFile),
      signal: controller.signal,
      _worktreeManager: wt,
      _interruptGraceMs: 50,
    }).run()
    await atRemoval
    controller.abort()
    const result = await run

    try {
      expect(result.status).toBe('interrupted')
      expect(taskRow(result.convoyId).status).toBe('done')

      const again = stubAdapter(writesOwnFile)
      const resumed = await engine({ spec: spec(tasks), adapter: again }).resume(result.convoyId)
      expect(again.execute).not.toHaveBeenCalled()
      expect(resumed.status).toBe('done')
      expect(filesOn(resumed.branch!)).toEqual(['.gitignore', 'README.md', 'a.txt'])
    } finally {
      // The abandoned task finds its store closed, and stops there.
      release()
    }
  })
})

describe('gates that run once', () => {
  it('runs npm test once after all tasks, not once per task', async () => {
    const counter = join(repo, '..', `${repo.split('/').pop()}-count.txt`)
    writeFileSync(join(repo, 'package.json'), JSON.stringify({
      name: 'p', version: '1.0.0', private: true,
      scripts: { test: `node -e "require('fs').appendFileSync('${counter}', 'x')"` },
    }))
    git('add', '-A')
    git('commit', '-qm', 'package')
    try {
      const tasks = [{ id: 'a', files: ['a.txt'] }, { id: 'b', files: ['b.txt'] }, { id: 'c', files: ['c.txt'] }]
      const result = await engine({
        spec: spec(tasks, { defaults: { review: 'none', built_in_gates: { regression_test: true } } }),
        adapter: stubAdapter(writesOwnFile),
      }).run()
      expect(result.status).toBe('done')
      expect(readFileSync(counter, 'utf8')).toBe('x')
      expect(result.gateResults).toEqual([{ command: 'npm test', exitCode: 0, passed: true }])
    } finally {
      rmSync(counter, { force: true })
    }
  }, 30_000)

  it('runs the spec gates on the merged result and commits a gate fix on the branch', async () => {
    const adapter = stubAdapter((task, options) => {
      if (task.id === 'gate-fix-1') writeFileSync(join(options.cwd!, 'fixed.txt'), 'ok\n')
      else writeFileSync(join(options.cwd!, `${task.id}.txt`), 'x\n')
      return { success: true, output: 'done', exitCode: 0 }
    })
    const result = await engine({
      spec: spec([{ id: 'a', files: ['a.txt'] }], { gates: ['node -e "process.exit(require(\'fs\').existsSync(\'fixed.txt\') ? 0 : 1)"'], gate_retries: 1 }),
      adapter,
    }).run()
    expect(result.status).toBe('done')
    expect(filesOn(result.branch!)).toContain('fixed.txt')
    expect(adapter.execute.mock.calls.at(-1)![1]).toMatchObject({ cwd: expect.stringContaining(join('.opencastle', 'worktrees')) })
  }, 30_000)
})

describe('prompts', () => {
  it('start with the same shared context for every task, so a prompt cache can serve it', async () => {
    const prompts: string[] = []
    const adapter = stubAdapter((task, options) => {
      prompts.push(task.prompt)
      return writesOwnFile(task, options)
    })
    await engine({ spec: spec([{ id: 'a', files: ['a.txt'] }, { id: 'b', files: ['b.txt'], depends_on: ['a'] }]), adapter }).run()
    const shared = prompts.map((p) => p.slice(0, p.indexOf('## Your task:')))
    expect(shared[0].length).toBeGreaterThan(100)
    expect(shared[1]).toBe(shared[0])
    expect(prompts[0].match(/Change only the files/g)).toHaveLength(1)
    expect(prompts[0]).not.toContain('.github/instructions')
    expect(prompts[0]).not.toContain('Objective')
  })
})

describe('kept branches', () => {
  it.skipIf(process.platform === 'win32')('fails a task whose merge is refused for any reason, and keeps its work on its branch', async () => {
    // A pre-merge-commit hook refuses every merge commit. The first task's
    // merge is a fast-forward and needs none; the second, cut from the same
    // base, does — and is refused.
    const hookDir = join(repo, '.git', 'hooks')
    mkdirSync(hookDir, { recursive: true })
    writeFileSync(join(hookDir, 'pre-merge-commit'), '#!/bin/sh\necho "merges are frozen" >&2\nexit 1\n', { mode: 0o755 })
    const adapter = stubAdapter(async (task, options) => {
      if (task.id === 'second') await mergedFirst('first')
      writeFileSync(join(options.cwd!, `${task.id}.txt`), `${task.id}\n`)
      return { success: true, output: 'done', exitCode: 0 }
    })
    const result = await engine({
      spec: spec([{ id: 'first', files: ['first.txt'] }, { id: 'second', files: ['second.txt'] }], { concurrency: 2 }),
      adapter,
    }).run()

    expect(result.status).toBe('failed')
    const kept = result.keptBranches?.find((k) => k.taskId === 'second')
    expect(kept).toBeDefined()
    expect(git('show', `${kept!.branch}:second.txt`)).toBe('second')
    expect(filesOn(result.branch!)).toContain('first.txt')
    expect(filesOn(result.branch!)).not.toContain('second.txt')
    const store = createConvoyStore(join(repo, '.opencastle', 'convoy.db'))
    const task = store.getTask('second', result.convoyId)!
    store.close()
    expect(task.output).toContain('merges are frozen')
    expect(task.output).toContain(kept!.branch)
  })
})

describe('what workers report outside their task', () => {
  const answer = (id: string) => [
    `Done ${id}.`,
    '',
    '- [LESSON terminal] Run prisma generate before tsc — the client types are generated, not committed',
    `[ISSUE] src/api.ts: the handler swallows a 404 (seen by ${id})`,
  ].join('\n')
  const reports: Behaviour = (task, options) => {
    writeFileSync(join(options.cwd!, `${task.id}.txt`), 'x\n')
    return { success: true, output: answer(task.id), exitCode: 0 }
  }

  it('adds the lessons to the branch once, as lesson files, and prints the issues', async () => {
    // A project that commits its .opencastle/, as installs do.
    writeFileSync(join(repo, '.gitignore'), '.opencastle/logs\n.opencastle/worktrees\n.opencastle/artifacts\n.opencastle/*.db\n.opencastle/*.db-*\n')
    mkdirSync(join(repo, '.opencastle'), { recursive: true })
    writeFileSync(join(repo, '.opencastle', 'project.instructions.md'), '# Project\n')
    git('add', '-A')
    git('commit', '-qm', 'opencastle')
    let printed = ''
    const result = await engine({
      spec: spec([{ id: 'a', files: ['a.txt'] }, { id: 'b', files: ['b.txt'] }]),
      adapter: stubAdapter(reports),
      output: { write: (s: string) => { printed += s; return true }, isTTY: false },
    }).run()

    expect(result.status, whyNotDone(result.convoyId)).toBe('done')
    const lessons = filesOn(result.branch!).filter((f) => f.startsWith('.opencastle/lessons/'))
    expect(lessons).toHaveLength(1)
    const file = git('show', `${result.branch}:${lessons[0]}`)
    expect(file).toContain('title: "Run prisma generate before tsc"')
    expect(file).toContain('category: "terminal"')
    expect(file).toMatch(/source: "convoy .+, task a"/)
    expect(git('show', `${result.branch}:.opencastle/LESSONS-LEARNED.md`)).toContain('Run prisma generate before tsc')
    expect(git('log', '-1', '--format=%s', result.branch!)).toBe('convoy: 1 lesson(s) workers reported')
    // Issues are printed, one per task that reported one.
    expect(result.findings?.issues.map((i) => i.taskId).sort()).toEqual(['a', 'b'])
    expect(printed).toContain('Lessons workers reported, added to the branch (1)')
    expect(printed).toContain('the handler swallows a 404 (seen by a)')
    // The user's checkout is untouched.
    expect(git('status', '--porcelain')).toBe('')
    expect(existsSync(join(repo, '.opencastle', 'lessons'))).toBe(false)
  }, 30_000)

  it('prints the lessons when the branch has no .opencastle/ to add them to', async () => {
    let printed = ''
    const result = await engine({
      spec: spec([{ id: 'a', files: ['a.txt'] }]),
      adapter: stubAdapter(reports),
      output: { write: (s: string) => { printed += s; return true }, isTTY: false },
    }).run()
    expect(result.status, whyNotDone(result.convoyId)).toBe('done')
    expect(filesOn(result.branch!).some((f) => f.startsWith('.opencastle/'))).toBe(false)
    expect(result.findings?.recorded).toEqual([])
    expect(result.findings?.unrecorded.map((l) => l.title)).toEqual(['Run prisma generate before tsc'])
    expect(printed).toContain('Lessons workers reported (1)')
  }, 30_000)
})
