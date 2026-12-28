/**
 * `opencastle scan`, through the built CLI, with a home directory and memory
 * stores of the test's own. Every case also proves what the command promises:
 * the project and the home directory are byte for byte what they were, and
 * nothing was sent, since a connection ends the process with an exit code.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import type { ScanReport } from './scan.js'

const pkgRoot = resolve(import.meta.dirname, '..', '..')
const cli = join(pkgRoot, 'bin', 'cli.mjs')
const built = existsSync(join(pkgRoot, 'dist', 'cli', 'scan.js'))

function write(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), text)
  }
}

const memory = (name: string, type: string, body: string, repository?: string): string =>
  `---\nname: ${name}\ndescription: "${name.replace(/-/g, ' ')}"\nmetadata:\n  type: ${type}\n${repository ? `  repository: ${repository}\n` : ''}---\n\n${body}\n`

/** Every file under `root` with its text and when it was last written. */
function everything(root: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (dir: string, rel: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path, `${rel}${entry.name}/`)
      else out[`${rel}${entry.name}`] = `${statSync(path).mtimeMs} ${readFileSync(path, 'base64')}`
    }
  }
  walk(root, '')
  return out
}

describe.skipIf(!built)('opencastle scan', () => {
  let root: string
  let home: string
  let project: string
  /** Where Claude Code keeps what it remembers about a checkout. */
  let storeOf: (_checkout: string) => string

  const env = (): NodeJS.ProcessEnv => {
    const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_INDEX_FILE: _index, CLAUDE_CODE_PROJECT_DIR_NAME: _name, ...rest } = process.env
    return {
      ...rest,
      HOME: home,
      CLAUDE_CONFIG_DIR: join(home, '.claude'),
      VSCODE_APPDATA: join(home, 'vscode'),
      CODEX_HOME: join(home, '.codex'),
      GIT_CONFIG_GLOBAL: join(home, '.gitconfig'),
      GIT_CONFIG_SYSTEM: '/dev/null',
    }
  }
  const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf8', env: env(), stdio: ['ignore', 'pipe', 'pipe'] })
  const opencastle = (cwd: string, ...args: string[]) => {
    const offline = args[0] === 'scan' ? ['--require', join(root, 'offline.cjs')] : []
    const r = spawnSync('node', [...offline, cli, ...args], { cwd, encoding: 'utf8', env: env() })
    // eslint-disable-next-line no-control-regex
    const plain = (t: string): string => t.replace(/\x1b\[[0-9;]*m/g, '')
    return { status: r.status, stdout: plain(r.stdout), stderr: plain(r.stderr) }
  }
  /** Runs `scan`, and fails if anything in the test's own disk is not as it was. */
  const scan = (cwd = project, ...args: string[]): string => {
    const before = everything(root)
    const r = opencastle(cwd, 'scan', ...args)
    expect(r.status, r.stderr).toBe(0)
    expect(everything(root)).toEqual(before)
    return r.stdout
  }
  const report = (cwd = project): ScanReport => JSON.parse(scan(cwd, '--json')) as ScanReport

  /** Commits everything in `checkout`, and makes it what origin's main holds. */
  const share = (checkout = project): void => {
    git(checkout, 'add', '-A')
    git(checkout, 'commit', '-qm', 'Work')
    git(checkout, 'push', '-q', 'origin', 'HEAD:main')
  }
  const repository = (name: string): string => {
    const checkout = join(root, name)
    mkdirSync(join(root, 'remotes'), { recursive: true })
    git(root, 'init', '-q', '--bare', '-b', 'main', join(root, 'remotes', `${name}.git`))
    git(root, 'init', '-q', '-b', 'main', checkout)
    git(checkout, 'remote', 'add', 'origin', join(root, 'remotes', `${name}.git`))
    write(checkout, { 'README.md': `# ${name}\n` })
    share(checkout)
    return checkout
  }

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'oc-scan-')))
    home = join(root, 'home')
    write(root, { 'offline.cjs': "require('node:net').Socket.prototype.connect = () => process.exit(97)\n" })
    write(home, { '.gitconfig': '[user]\n\tname = Test\n\temail = test@example.com\n' })
    storeOf = (checkout) => join(home, '.claude', 'projects', checkout.replace(/[^A-Za-z0-9]/g, '-'), 'memory')
    project = repository('app')
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const threeKinds = (): void =>
    write(storeOf(project), {
      'MEMORY.md': '- [Build](build.md)\n',
      'build.md': memory('build-needs-a-flag', 'project', 'The build needs --legacy-peer-deps.'),
      'staging.md': memory('staging-rate-limits', 'feedback', 'The staging API allows ten requests a minute.'),
      'me.md': memory('prefers-short-answers', 'user', 'Prefers short answers.'),
      'key.md': memory('deploy-key', 'reference', 'Deploy with AKIAIOSFODNN7EXAMPLE.'),
    })

  describe('before anything is set up', () => {
    it('counts what Claude Code remembers, and says none of it reached a teammate', () => {
      threeKinds()
      const out = scan()
      expect(out).toContain('Claude Code holds 4 memories about this repo; 0 reached a teammate.')
      expect(out).toMatch(/^ +2 {2}could be shared/m)
      expect(out).toMatch(/^ +2 {2}stay yours/m)
      expect(out).toContain('npx opencastle init --dry-run')
      expect(existsSync(join(project, '.opencastle'))).toBe(false)
    })

    it('prints numbers, and nothing of what a memory says or is called', () => {
      threeKinds()
      const printed = scan() + scan(project, '--json')
      for (const secret of ['build', 'staging', 'legacy-peer-deps', 'rate', 'short', 'AKIA', '.md', home]) expect(printed, secret).not.toContain(secret)
    })

    it('says there is nothing when there is nothing', () => {
      const out = scan()
      expect(out).toContain('Nothing yet')
      expect(out).not.toContain('would share them')
      expect(report()).toMatchObject({ memories: 0, reached: 0, installed: false, assistants: [] })
    })

    it('runs outside a git repository too', () => {
      const folder = join(root, 'notes')
      mkdirSync(folder)
      expect(report(folder)).toMatchObject({ repository: 'notes', memories: 0 })
      expect(report(folder).teamBranch).toBeUndefined()
    })

    it('answers for the whole repository from a folder in it, and from a worktree of it', () => {
      threeKinds()
      write(project, { 'src/deep/a.ts': '' })
      git(project, 'worktree', 'add', '-q', join(root, 'app-fix'))
      expect(report(join(project, 'src', 'deep'))).toEqual(report())
      expect(report(join(root, 'app-fix'))).toEqual(report())
    })

    it('takes no .opencastle/ above the repository for its own', () => {
      write(root, { '.opencastle/manifest.json': '{}' })
      expect(report()).toMatchObject({ repository: 'app', installed: false })
    })

    it('adds what VS Code and Codex remember, each on its own line', () => {
      threeKinds()
      write(home, {
        '.codex/memories/MEMORY.md':
          `# Task Group: app builds\napplies_to: cwd=${project}; reuse_rule=always\n\n## Reusable knowledge\n\n- Run the build twice.\n\n` +
          `# Task Group: another\napplies_to: cwd=${join(root, 'elsewhere')}\n\n## Reusable knowledge\n\n- Not here.\n`,
      })
      const out = scan()
      expect(out).toContain('Claude Code holds 4 memories')
      expect(out).toContain('Codex holds 1 memory about this repo; 0 reached a teammate.')
      expect(report()).toMatchObject({ memories: 5, couldBeShared: 3, staysYours: 2 })
    })

    it('counts a memory the team already has, because a setting keeps them in the repository', () => {
      const dir = join(project, 'memory')
      write(project, { '.claude/settings.json': JSON.stringify({ autoMemoryDirectory: dir }), 'memory/build.md': memory('build', 'project', 'Use the flag.') })
      share()
      write(dir, { 'new.md': memory('new', 'project', 'Only here so far.') })
      expect(report()).toMatchObject({ memories: 2, reached: 1, couldBeShared: 1 })
    })
  })

  describe('in a repository with lessons', () => {
    beforeEach(() => {
      expect(opencastle(project, 'init', '--yes').status).toBe(0)
      threeKinds()
      expect(opencastle(project, 'promote', 'memory').status).toBe(0)
    })

    it('counts a lesson as reached once it is on the branch the team pulls from', () => {
      expect(report()).toMatchObject({ installed: true, teamBranch: 'origin/main', memories: 4, reached: 0, onTheWay: 2, couldBeShared: 0, staysYours: 2 })
      expect(scan()).toContain('are lessons here, and not on origin/main yet')

      git(project, 'checkout', '-qb', 'lessons')
      git(project, 'add', '-A')
      git(project, 'commit', '-qm', 'Lessons')
      expect(report(), 'committed, but on a branch').toMatchObject({ reached: 0, onTheWay: 2 })

      git(project, 'push', '-q', 'origin', 'HEAD:main')
      expect(report()).toMatchObject({ reached: 2, onTheWay: 0 })
      expect(scan()).toContain('Claude Code holds 4 memories about this repo; 2 reached a teammate.')
    })

    it('still counts it when the memory was edited since, and after it was archived', () => {
      share()
      write(storeOf(project), { 'build.md': memory('build-needs-a-flag', 'project', 'The build needs no flag any more.') })
      expect(report()).toMatchObject({ reached: 2, couldBeShared: 0 })

      const [file] = readdirSync(join(project, '.opencastle', 'lessons')).filter((f) => f.endsWith('.md'))
      const archived = opencastle(project, 'lesson', 'archive', file.replace(/\.md$/, ''), '--into', 'README.md')
      expect(archived.status, archived.stderr).toBe(0)
      expect(report()).toMatchObject({ reached: 2, couldBeShared: 0 })
    })

    it('says so when there is no origin to share them through', () => {
      git(project, 'remote', 'remove', 'origin')
      const out = scan()
      expect(out).toContain('0 reached a teammate')
      expect(out).toContain('are lessons here, and the repository has no origin to share them')
    })

    it('does not offer a memory whose lesson somebody deleted', () => {
      const lessons = join(project, '.opencastle', 'lessons')
      const [first] = readdirSync(lessons).filter((f) => f.endsWith('.md'))
      rmSync(join(lessons, first))
      expect(report()).toMatchObject({ onTheWay: 1, turnedDown: 1, couldBeShared: 0 })
      expect(scan()).toContain('was a lesson, until somebody deleted it')
    })

    it('looks for a memory about another repository in that repository', () => {
      const other = repository('api')
      expect(opencastle(other, 'init', '--yes').status).toBe(0)
      write(storeOf(project), {
        'api.md': memory('api-pages', 'project', 'The API pages by cursor.', 'api'),
        'gone.md': memory('gone-tip', 'project', 'About a repository that is not on this machine.', 'gone'),
      })
      expect(report()).toMatchObject({ memories: 6, elsewhere: 2, onTheWay: 2 })
      expect(opencastle(project, 'promote', 'memory').status).toBe(0)
      expect(report()).toMatchObject({ elsewhere: 1, onTheWay: 3, reached: 0 })
      share(other)
      expect(report()).toMatchObject({ elsewhere: 1, onTheWay: 2, reached: 1 })
    })

    it('counts every memory once', () => {
      const { memories, reached, onTheWay, couldBeShared, elsewhere, staysYours, turnedDown, assistants } = report()
      expect(reached + onTheWay + couldBeShared + elsewhere + staysYours + turnedDown).toBe(memories)
      expect(assistants.map((a) => a.memories)).toEqual([memories])
    })
  })

  it('refuses an option it does not have', () => {
    const out = opencastle(project, 'scan', '--write')
    expect(out.status).toBe(1)
    expect(out.stderr).toContain('Unknown option for "scan": --write')
  })
})
