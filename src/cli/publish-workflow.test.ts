import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { parse as yamlParse } from 'yaml'

/**
 * The release checks its credential before it spends ten minutes earning one.
 *
 * npm answers a publish it will not authorize with `E404 … PUT /opencastle —
 * Not found`, hiding the difference between "no such package" and "not your
 * package". Five releases failed that way over six weeks, each after a full
 * install, type-check, test run and build, and each reading as though the
 * package had never existed — while `opencastle` sat on the registry the whole
 * time. The credential is the one input the workflow cannot recover from on its
 * own, so it is the first thing it checks.
 *
 * That credential is the run's own OIDC token, which npm's trusted publishing
 * trades for a publish: no npm token is stored. npm checks the trusted
 * publisher only at publish time, so what the run can check first is that
 * GitHub will hand it the token at all.
 */

const repoRoot = join(import.meta.dirname, '..', '..')

interface Step { name?: string; run?: string; uses?: string; if?: string; env?: Record<string, string> }

const workflowText = readFileSync(join(repoRoot, '.github', 'workflows', 'publish.yml'), 'utf8')
const workflow = yamlParse(workflowText) as {
  jobs: Record<string, { steps: Step[]; permissions?: Record<string, string> }>
}

const steps = workflow.jobs.publish.steps
const indexOf = (predicate: (_s: Step) => boolean): number => steps.findIndex(predicate)

/** The steps that cost real time — everything the credential check must precede. */
const EXPENSIVE = [
  { label: 'installing dependencies', match: /npm ci\b/ },
  { label: 'the test suite', match: /npm test\b/ },
  { label: 'the build', match: /npm run build\b/ },
]

describe('the publish workflow', () => {
  const credentialCheck = indexOf(s => /ACTIONS_ID_TOKEN_REQUEST_URL/.test(s.run ?? ''))

  it('checks that GitHub will hand the run its OIDC token', () => {
    expect(credentialCheck, 'no step checks ACTIONS_ID_TOKEN_REQUEST_URL').toBeGreaterThanOrEqual(0)
  })

  it('checks the credential before spending anything on the release', () => {
    const late = EXPENSIVE.filter(({ match }) => {
      const at = indexOf(s => match.test(s.run ?? ''))
      return at !== -1 && at < credentialCheck
    }).map(e => e.label)
    expect(late, `these run before the credential is checked: ${late.join(', ')}`).toEqual([])
  })

  it('checks the credential before it mutates the version', () => {
    const bump = indexOf(s => /npm version /.test(s.run ?? ''))
    expect(bump).toBeGreaterThan(credentialCheck)
  })

  it('publishes with trusted publishing, never a stored token', () => {
    // npm plans to end direct publishing with a granular access token in early
    // 2027. A token left in a step's env would also be the credential npm falls
    // back to when the trusted publisher does not match, hiding the mismatch.
    expect(workflow.jobs.publish.permissions?.['id-token'], 'the job cannot ask GitHub for an OIDC token').toBe('write')
    // Anywhere: a step's env, the job's or the workflow's, under any secret.
    expect(workflowText).not.toMatch(/NODE_AUTH_TOKEN|secrets\.NPM_TOKEN/)
  })

  it('publishes with an npm that trusted publishing works with, installed after the tests and before the tag', () => {
    // npm 11.5.1 is the first to trade the OIDC token for a publish, and Node 22
    // bundles npm 10. Installed before the tests, it would test with an npm CI
    // does not; after the tag, a failed install would leave a tag on nothing.
    const install = indexOf(s => /npm install --global npm@/.test(s.run ?? ''))
    expect(install, 'no step installs the npm that publishes').toBeGreaterThanOrEqual(0)
    const [major, minor, patch] = (/npm@(\d+)\.(\d+)\.(\d+)\b/.exec(steps[install].run ?? '') ?? []).slice(1).map(Number)
    expect(major, 'pin an exact npm version').toBeDefined()
    expect(major > 11 || (major === 11 && (minor > 5 || (minor === 5 && patch >= 1))), `npm ${major}.${minor}.${patch} predates trusted publishing`).toBe(true)
    const tests = indexOf(s => /npm test\b/.test(s.run ?? ''))
    const tag = indexOf(s => /git tag /.test(s.run ?? ''))
    expect(tests, 'no step runs the tests').toBeGreaterThanOrEqual(0)
    expect(install).toBeGreaterThan(tests)
    expect(install).toBeLessThan(tag)
    // On every run that tags, and so publishes: skipped, npm 10 would publish
    // without ever trying the OIDC token.
    expect(steps[install].if).toBe(steps[tag].if)
  })

  it('tags before it publishes, and takes the tag back off when the publish fails', () => {
    // Published first, a tag GitHub then refused left a version on npm that no
    // tag recorded, and the next run computed that version again: npm answered
    // E409. Tagged first, a refused tag stops the run before npm.
    const publish = indexOf(s => /npm publish/.test(s.run ?? ''))
    const tag = indexOf(s => /git tag /.test(s.run ?? ''))
    expect(tag).toBeGreaterThanOrEqual(0)
    expect(publish).toBeGreaterThan(tag)
    expect(steps[publish].run).toMatch(/git push --delete origin/)
  })

  it('writes a tag and never a branch', () => {
    // `main` is protected by a ruleset with an empty bypass list, so a push to
    // it is rejected — and the step that tried it ran *after* the publish had
    // already succeeded. 0.36.0 reached npm while the repository kept no record
    // of it: no tag, no release, and a version the next run would try again.
    const pushes = steps
      .flatMap(s => [...(s.run ?? '').matchAll(/git push origin ([^\s"']*"?[^\s"']*)/g)])
      .map(m => m[1])
    expect(pushes.length, 'nothing pushes at all — has the tag step gone?').toBeGreaterThan(0)
    const toBranch = pushes.filter(ref => !/tag|TAG|v?\$\{/.test(ref))
    expect(toBranch, `pushes a branch the ruleset will reject: ${toBranch.join(', ')}`).toEqual([])
  })
})

/** Git and the step scripts, free of the machine's own git config (signing, hooks). */
const cleanGitEnv = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }

function gitIn(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd,
    env: { ...process.env, ...cleanGitEnv },
    encoding: 'utf8',
  }).trim()
}

/**
 * An `npm` whose `view` answers as the registry would, with `latest` as the
 * version npm serves, or E404 when it is null, and whose `publish`, given an
 * npm error code, fails with it; everything else is the real npm.
 */
function npmShim(latest: string | null, publishError?: string): string {
  const bin = mkdtempSync(join(tmpdir(), 'oc-npm-'))
  const view = latest === null ? 'exit 1' : `echo ${latest}; exit 0`
  const publish = publishError ? `if [ "$1" = publish ]; then echo "npm error code ${publishError}" >&2; exit 1; fi\n` : ''
  writeFileSync(join(bin, 'npm'), `#!/usr/bin/env bash\nif [ "$1" = view ]; then ${view}; fi\n${publish}PATH='${process.env.PATH}' exec npm "$@"\n`, { mode: 0o755 })
  return bin
}

/**
 * Runs one step's script as Actions does, and returns what it wrote to GITHUB_OUTPUT.
 *
 * In Actions' default shell for a step that names none, `bash -e`, without
 * pipefail. Run here with pipefail, `npm publish | tee` failed as it should
 * while the workflow itself read a refused publish as a success.
 */
function runStep(script: string, cwd: string, env: Record<string, string> = {}): Record<string, string> {
  const output = join(mkdtempSync(join(tmpdir(), 'oc-out-')), 'github-output')
  writeFileSync(output, '')
  try {
    execFileSync('bash', ['--noprofile', '--norc', '-e', '-c', script], {
      cwd,
      env: { ...process.env, ...cleanGitEnv, GITHUB_OUTPUT: output, ...env },
      stdio: 'ignore',
    })
    return Object.fromEntries(
      readFileSync(output, 'utf8').split('\n').filter(Boolean).map(line => line.split(/=(.*)/s).slice(0, 2) as [string, string]),
    )
  } finally {
    rmSync(dirname(output), { recursive: true, force: true })
  }
}

const stepScript = (name: string): string => steps.find(s => s.name === name)?.run ?? ''

/**
 * The version a merge releases, from the step that decides it, run for real in
 * a scratch repository: a package.json, optionally the last release tag, and
 * the version npm serves as `latest`.
 */
describe('the version a release takes', () => {
  const script = stepScript('Determine next version')

  function release(pkgVersion: string, lastTag: string | null, bump: 'major' | 'minor' | 'patch', registry: string | null = null): string {
    const dir = mkdtempSync(join(tmpdir(), 'oc-release-'))
    const bin = npmShim(registry)
    try {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'scratch', version: pkgVersion }, null, 2) + '\n')
      gitIn(dir, 'init', '-q')
      gitIn(dir, 'add', '.')
      gitIn(dir, 'commit', '-q', '-m', 'release')
      if (lastTag) gitIn(dir, 'tag', lastTag)
      const out = runStep(script.replaceAll('${{ steps.bump.outputs.type }}', bump), dir, { PATH: `${bin}:${process.env.PATH}` })
      return out.new ?? ''
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(bin, { recursive: true, force: true })
    }
  }

  it('exists', () => {
    expect(script).toMatch(/npm version/)
  })

  it('ships a version a PR wrote by hand exactly as written', () => {
    // A minor bump on top of it would turn the 1.0.0 the PR asked for into 1.1.0.
    expect(release('1.0.0', 'v0.38.2', 'minor')).toBe('v1.0.0')
    expect(release('1.0.0', 'v0.38.2', 'major')).toBe('v1.0.0')
    expect(release('2.0.0', 'v1.15.5', 'patch', '1.15.6')).toBe('v2.0.0')
  })

  it('bumps the last tag when package.json trails it', () => {
    expect(release('0.35.3', 'v0.38.2', 'minor')).toBe('v0.39.0')
    expect(release('0.35.3', 'v0.38.2', 'patch')).toBe('v0.38.3')
    expect(release('0.35.3', 'v0.38.2', 'patch', '0.38.2')).toBe('v0.38.3')
  })

  it('bumps the last tag once package.json has caught up with it', () => {
    expect(release('1.0.0', 'v1.0.0', 'patch')).toBe('v1.0.1')
    expect(release('1.0.0', 'v1.0.0', 'major')).toBe('v2.0.0')
  })

  it('bumps package.json when nothing has been tagged or published yet', () => {
    expect(release('0.1.0', null, 'patch')).toBe('v0.1.1')
  })

  it('bumps past a version npm holds and no tag records', () => {
    // A run published 1.15.6, then GitHub refused its tag. Bumping the tag
    // alone picks 1.15.6 again, and npm answers E409.
    expect(release('1.15.5', 'v1.15.5', 'patch', '1.15.6')).toBe('v1.15.7')
    expect(release('1.15.5', 'v1.15.5', 'minor', '1.15.6')).toBe('v1.16.0')
  })

  it('keeps to the tags when npm lists an older version', () => {
    // npm takes minutes to list a version it has accepted.
    expect(release('0.35.3', 'v0.38.2', 'patch', '0.38.1')).toBe('v0.38.3')
  })
})

/**
 * How far a merge moves the version, from the step that decides it, run for
 * real over real commits, bodies and all.
 */
describe('how far a release moves the version', () => {
  let root = ''
  let work = ''
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'oc-bump-'))
    work = join(root, 'work')
    gitIn(root, 'init', '-q', '--bare', '-b', 'main', join(root, 'origin.git'))
    gitIn(root, 'init', '-q', '-b', 'main', work)
    gitIn(work, 'remote', 'add', 'origin', join(root, 'origin.git'))
    commit('feat!: what the last release already holds\n\nBREAKING CHANGE: released before.')
    gitIn(work, 'tag', 'v1.0.0')
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  function commit(message: string): void {
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-F', '-'], {
      cwd: work,
      env: { ...process.env, ...cleanGitEnv },
      input: message,
    })
  }

  function bump(...messages: string[]): string {
    messages.forEach(commit)
    gitIn(work, 'push', '-q', 'origin', 'main')
    return runStep(stepScript('Determine version bump'), work, { GITHUB_SHA: gitIn(work, 'rev-parse', 'HEAD') }).type
  }

  it.each([
    ['a breaking type', 'feat!: drop the old flags'],
    ['a breaking type with a scope', 'feat(cli)!: drop the old flags'],
    ['a scope with punctuation', 'fix(mcp/vs-code, cursor)!: rename the servers'],
    ['a footer', 'feat(cli): one flag for targets\n\nThe three old ones did the same thing.\n\nBREAKING CHANGE: --ide is gone; pass --ides.\n\nCo-Authored-By: A <a@example.com>'],
    ['a footer under another', 'fix: read the config once\n\nIt was read per target.\n\nRefs: #12\nBREAKING-CHANGE: a config that does not parse stops the run.'],
    ["a squashed commit's footer", 'feat(cli): one flag for targets (#12)\n\n* feat(cli): one flag for targets\n\nBREAKING CHANGE: --ide is gone; pass --ides.\n\n* docs: the flag'],
    // GitHub lists the commits of a squashed pull request in the body, each
    // under `* `, and only the title is left as the subject.
    ["a squashed commit's `!`", 'feat(cli): one flag for targets (#12)\n\n* feat(cli)!: one flag for targets\n\nThe three old ones did the same thing.\n\n* docs: the flag'],
    ["the `!` of the last commit squashed", 'fix: read the config once (#12)\n\n* fix: read the config once\n\n* refactor!: drop the per-target reader'],
    // git reads both lines as the subject, so `%b` does not have the footer.
    ['a footer with no blank line above it', 'fix: read the config once\nBREAKING CHANGE: a config that does not parse stops the run.'],
  ])('to a major for %s', (_what, message) => {
    expect(bump('fix: something small', message, 'docs: a page')).toBe('major')
  })

  it.each([
    ['in a sentence', 'fix: count footers\n\nA body with a BREAKING CHANGE: footer now counts, and one\nthat only says breaking change: does not.'],
    ['where a line wraps', 'fix: count footers\n\nThe release did not look for a\nBREAKING CHANGE in the body.'],
    ['in lower case', 'fix: a warning\n\nbreaking change: is not how the footer is written.'],
    ['quoted or listed', 'docs: the footer\n\n`BREAKING CHANGE:` starts it.\n- BREAKING CHANGE: goes last\n    BREAKING CHANGE: as an example'],
    ['in the subject', 'fix: the breaking change notice wraps'],
    ['as an exclamation', 'fix: stop saying done!: it was not'],
    ['as an exclamation in a list', 'fix: the messages (#12)\n\n* fix: the messages\n\n* stop saying done!: it was not'],
    ['of a type someone writes about', 'docs: the release rule\n\nfeat!: releases a major.\n- feat!: does too\n  * fix(cli)!: and this'],
  ])('not to a major for the words %s', (_what, message) => {
    expect(bump(message)).toBe('patch')
  })

  it('to a minor for a feature, and a patch for the rest', () => {
    expect(bump('fix: a', 'docs(site): b')).toBe('patch')
    expect(bump('feat(cli): c', 'fix: d')).toBe('minor')
  })

  it('not at all when nothing was merged since the last release', () => {
    expect(bump()).toBe('none')
  })
})

/**
 * Two merges land a minute apart. The run for the first must not release: the
 * run for the second, queued behind it, releases both, and a tag on the first
 * commit is refused once the second has changed a workflow file.
 */
describe('a run for a commit main has moved past', () => {
  let root = ''
  let work = ''
  let first = ''

  function setUp(): void {
    root = mkdtempSync(join(tmpdir(), 'oc-tip-'))
    const origin = join(root, 'origin.git')
    work = join(root, 'work')
    gitIn(root, 'init', '-q', '--bare', '-b', 'main', origin)
    gitIn(root, 'init', '-q', '-b', 'main', work)
    gitIn(work, 'remote', 'add', 'origin', origin)
    writeFileSync(join(work, 'package.json'), JSON.stringify({ name: 'scratch', version: '1.0.0' }) + '\n')
    gitIn(work, 'add', '.')
    gitIn(work, 'commit', '-q', '-m', 'chore: release 1.0.0')
    gitIn(work, 'tag', 'v1.0.0')
    gitIn(work, 'commit', '-q', '--allow-empty', '-m', 'fix: the first merge')
    first = gitIn(work, 'rev-parse', 'HEAD')
    gitIn(work, 'push', '-q', 'origin', 'main', '--tags')
  }

  function mergeAnother(): string {
    gitIn(work, 'commit', '-q', '--allow-empty', '-m', 'ci: the second merge')
    gitIn(work, 'push', '-q', 'origin', 'main')
    const second = gitIn(work, 'rev-parse', 'HEAD')
    gitIn(work, 'checkout', '-q', first)
    return second
  }

  const tagOnOrigin = (tag: string): string => gitIn(work, 'ls-remote', '--tags', 'origin', `refs/tags/${tag}`).split('\t')[0] ?? ''
  const tagStep = (): string => stepScript('Tag the release').replaceAll('${{ steps.version.outputs.new }}', 'v1.0.1')

  it('releases main\'s tip', () => {
    setUp()
    try {
      expect(runStep(stepScript('Determine version bump'), work, { GITHUB_SHA: first })).toEqual({ type: 'patch' })
      expect(runStep(tagStep(), work, { GITHUB_SHA: first })).toEqual({ created: 'true' })
      expect(tagOnOrigin('v1.0.1')).toBe(first)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('stops before the build when main has already moved', () => {
    setUp()
    try {
      mergeAnother()
      expect(runStep(stepScript('Determine version bump'), work, { GITHUB_SHA: first })).toEqual({ type: 'none', superseded: 'true' })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('tags nothing when main moves during the build', () => {
    setUp()
    try {
      expect(runStep(stepScript('Determine version bump'), work, { GITHUB_SHA: first })).toEqual({ type: 'patch' })
      mergeAnother()
      expect(runStep(tagStep(), work, { GITHUB_SHA: first })).toEqual({ superseded: 'true' })
      expect(tagOnOrigin('v1.0.1')).toBe('')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('takes the tag back off when npm refuses the publish', () => {
    // Left on, the tag would make the next run bump past a version npm never got.
    setUp()
    const bin = npmShim(null, 'E409')
    try {
      expect(runStep(tagStep(), work, { GITHUB_SHA: first })).toEqual({ created: 'true' })
      const publish = stepScript('Publish')
        .replaceAll('${{ steps.version.outputs.new }}', 'v1.0.1')
        .replaceAll('${{ steps.tag.outputs.created }}', 'true')
      expect(() => runStep(publish, work, { GITHUB_SHA: first, RUNNER_TEMP: root, PATH: `${bin}:${process.env.PATH}` })).toThrow()
      expect(tagOnOrigin('v1.0.1')).toBe('')
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(bin, { recursive: true, force: true })
    }
  })

  it('refuses a version another commit already carries', () => {
    setUp()
    try {
      const second = mergeAnother()
      gitIn(work, 'push', '-q', 'origin', `${second}:refs/tags/v1.0.1`)
      expect(() => runStep(tagStep(), work, { GITHUB_SHA: first })).toThrow()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('publishes and announces nothing for a superseded commit', () => {
    for (const name of ['Publish', 'Create GitHub Release']) {
      const step = steps.find(s => s.name === name) as { if?: string } | undefined
      expect(step?.if, `"${name}" runs for a superseded commit`).toMatch(/steps\.tag\.outputs\.superseded != 'true'/)
    }
  })
})
