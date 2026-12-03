import { join, resolve } from 'node:path'
import { commitAllIn, git, isInside, mergeIn } from './worktree.js'

export interface MergeResult {
  success: boolean
  conflicted: boolean
  message: string
  /** The worker's commit, now an ancestor of the target branch. */
  commit: string
}

export class MergeConflictError extends Error {
  constructor(
    public readonly conflictingFiles: string[],
    message?: string,
  ) {
    super(message ?? `Merge conflict in: ${conflictingFiles.join(', ')}`)
    this.name = 'MergeConflictError'
  }
}

/** Any merge that did not land for a reason other than a conflict. */
export class MergeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MergeError'
  }
}

/**
 * The worktree is no longer the commit its checks passed: something wrote to
 * it, or moved its HEAD, after the secret scan and the review had looked.
 * Nothing is merged; everything there is kept on the worker's branch.
 */
export class ChangedAfterChecksError extends MergeError {
  constructor(
    public readonly changedFiles: string[],
    message: string,
  ) {
    super(message)
    this.name = 'ChangedAfterChecksError'
  }
}

export interface MergeOptions {
  /**
   * The commit the task's checks passed. Merged as it is, by its id: the
   * worktree must still be exactly that commit, clean, or the merge is
   * refused. Without it the queue commits whatever the worktree holds and
   * merges that.
   */
  commit?: string
}

export interface MergeQueue {
  /**
   * Merge a worker's work into the target branch, one merge at a time. With
   * `opts.commit`, that commit and nothing else; without it, whatever the
   * worktree holds, committed first. Throws `MergeConflictError` on a
   * conflict and `MergeError` on anything else — a merge that did not land is
   * never reported as one that did.
   */
  merge(worktreePath: string, worktreeBranch: string, targetBranch: string, opts?: MergeOptions): Promise<MergeResult>
}

/** A promise chain: each merge waits for the previous one to settle. */
function createMutex(): <T>(fn: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(fn: () => Promise<T>) => {
    const run = tail.then(fn, fn)
    tail = run.catch(() => undefined)
    return run
  }
}

function firstLine(text: string | undefined): string {
  return (text ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? ''
}

/**
 * Merges happen in `targetWorktree` — the convoy's own checkout of its branch —
 * never in the user's checkout.
 *
 * The old queue ran `git checkout <target>` and `git merge` in the main
 * repository with no lock. Eight tasks merging at once fought over
 * `index.lock` and `HEAD`; the losers were logged only with `--verbose`,
 * reported as merged, and their branches deleted. A dirty file in the user's
 * tree did the same to a single task.
 */
export function createMergeQueue(
  targetWorktree: string,
  opts: { worktreesDir?: string } = {},
): MergeQueue {
  const target = resolve(targetWorktree)
  const worktreesDir = resolve(opts.worktreesDir ?? join(target, '.opencastle', 'worktrees'))
  const serialize = createMutex()

  async function mergeOnce(
    worktreePath: string,
    worktreeBranch: string,
    targetBranch: string,
    opts: MergeOptions = {},
  ): Promise<MergeResult> {
    if (!isInside(worktreesDir, worktreePath)) {
      throw new Error(`Path "${worktreePath}" is outside the managed worktrees directory`)
    }
    const wt = resolve(worktreePath)
    // Asked first, because the branch is moved below and moving a ref that
    // is not there would create it.
    try {
      await git(['rev-parse', '--verify', '--quiet', `refs/heads/${worktreeBranch}`], wt)
    } catch {
      throw new MergeError(`there is no branch ${worktreeBranch} to keep the task's work on`)
    }

    let commit: string
    if (opts.commit) {
      commit = opts.commit
      await refuseChangedSinceChecks(wt, worktreeBranch, commit)
    } else {
      try {
        await commitAllIn(wt, `convoy: ${worktreeBranch} completed`)
        commit = (await git(['rev-parse', '--verify', 'HEAD^{commit}'], wt)).trim()
      } catch (err) {
        throw new MergeError(`could not commit the task's work: ${firstLine((err as { stderr?: string }).stderr) || (err as Error).message}`)
      }
    }

    // The worker's branch holds the commit being merged, whatever the agent
    // did with its checkout. An agent told to "branch first" runs
    // `git checkout -b` in its worktree; its commits go to that branch, and
    // `convoy-<id>` stays where the task started. The branch kept after a
    // failed merge is how the person gets the work back, so it has to be the
    // one with the work on it.
    try {
      await git(['update-ref', `refs/heads/${worktreeBranch}`, commit], wt)
    } catch (err) {
      throw new MergeError(`could not record the task's work on ${worktreeBranch}: ${firstLine((err as { stderr?: string }).stderr) || (err as Error).message}`)
    }

    try {
      const head = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], target)).trim()
      if (head !== targetBranch) await git(['checkout', '-q', targetBranch], target)
    } catch (err) {
      throw new MergeError(`could not check out ${targetBranch}: ${firstLine((err as { stderr?: string }).stderr) || (err as Error).message}`)
    }

    // The commit, by its id, not the branch by its name. Merging the name
    // merged wherever `convoy-<id>` pointed — the task's starting commit when
    // the agent had switched branch — so git said "Already up to date", the
    // task was recorded as merged with a commit the target did not have, and
    // cleanup deleted the only copy. The message still names the branch, as
    // git's own would.
    let stdout: string
    try {
      stdout = await mergeIn(target, ['--no-edit', '-m', `Merge branch '${worktreeBranch}'`, commit])
    } catch (err) {
      const error = err as { code?: number | string; stderr?: string; stdout?: string; message?: string }
      const text = `${error.stdout ?? ''}\n${error.stderr ?? ''}`
      let conflictingFiles: string[] = []
      if (text.includes('CONFLICT')) {
        try {
          conflictingFiles = (await git(['diff', '--name-only', '--diff-filter=U'], target))
            .split('\n').filter(Boolean)
        } catch { /* still abort below */ }
      }
      // Leave the integration checkout as it was before this merge, whatever
      // went wrong, so the next task's merge starts clean.
      try { await git(['merge', '--abort'], target) } catch { /* no merge in progress */ }
      if (text.includes('CONFLICT')) throw new MergeConflictError(conflictingFiles)
      throw new MergeError(firstLine(error.stderr) || firstLine(error.stdout) || error.message || 'git merge failed')
    }

    // Asked of the target, not taken from git's exit code: the task is about
    // to be recorded as merged and its worktree and branch deleted, which is
    // only safe when the commit really is there.
    try {
      await git(['merge-base', '--is-ancestor', commit, 'HEAD'], target)
    } catch {
      throw new MergeError(`the merge finished, but ${commit.slice(0, 12)} is not on ${targetBranch}`)
    }
    if (stdout.includes('Already up to date')) {
      return { success: true, conflicted: false, message: 'No changes to merge', commit }
    }
    return { success: true, conflicted: false, message: 'Merged successfully', commit }
  }

  /**
   * Throw unless the worktree is still exactly `checked`: no file changed or
   * added since, and HEAD where it was.
   *
   * The queue used to `git add -A` here and merge the result, after the checks
   * had run. Per-task gates, the secret scan, the review and the `post_task`
   * hooks all come between the commit they look at and the merge, so a gate
   * such as `eslint --fix`, or an agent hook, wrote files that went to the
   * branch with nothing having looked at them. What was checked is what
   * merges; anything else stops the task.
   *
   * Nothing is thrown away: the later changes are committed on top and the
   * worker's branch moved there, so the branch kept for the person holds the
   * checked commit and everything after it.
   */
  async function refuseChangedSinceChecks(wt: string, worktreeBranch: string, checked: string): Promise<void> {
    let head: string
    let changed: string[]
    try {
      head = (await git(['rev-parse', '--verify', 'HEAD^{commit}'], wt)).trim()
      changed = (await git(['status', '--porcelain', '-z', '--untracked-files=all'], wt))
        .split('\0')
        .filter(Boolean)
        // `XY path`; the second entry of a rename, its old path, has no status.
        .filter((entry) => /^[ MADRCUT?!]{2} /.test(entry))
        .map((entry) => entry.slice(3))
    } catch (err) {
      throw new MergeError(`could not read the task's worktree: ${firstLine((err as { stderr?: string }).stderr) || (err as Error).message}`)
    }
    if (head === checked && changed.length === 0) return

    try {
      await commitAllIn(wt, `convoy: ${worktreeBranch} changed after its checks, not merged`)
      await git(['update-ref', `refs/heads/${worktreeBranch}`, 'HEAD'], wt)
    } catch { /* the error below still says what changed */ }

    const listed = changed.slice(0, 10).join(', ') + (changed.length > 10 ? `, and ${changed.length - 10} more` : '')
    throw new ChangedAfterChecksError(
      changed,
      changed.length > 0
        ? `files changed after the task's checks ran, so nothing was merged: ${listed}. Something run after the secret scan and review wrote them, most likely a post_task hook; a command that fixes files belongs in the task's gates, whose changes are checked and merged with the work`
        : `the worktree moved from ${checked.slice(0, 12)} to ${head.slice(0, 12)} after the task's checks ran, so nothing was merged`,
    )
  }

  return {
    merge: (worktreePath, worktreeBranch, targetBranch, opts) =>
      serialize(() => mergeOnce(worktreePath, worktreeBranch, targetBranch, opts)),
  }
}
