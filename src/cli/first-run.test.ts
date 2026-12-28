/**
 * What somebody meets in their first minutes: the plan `init` shows, a typing
 * error, taking an integration out again, and leaving. Each case here is one
 * that a reader who had never seen OpenCastle ran into.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawnSync, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const repoRoot = resolve(import.meta.dirname, '..', '..')
const cli = join(repoRoot, 'bin', 'cli.mjs')
const cliBuilt = existsSync(join(repoRoot, 'dist', 'cli', 'init.js'))

const AGENT = '---\nname: api-guru\ndescription: Knows our API\n---\nYou know the API.\n'
const SKILL = '---\nname: deploy\ndescription: How we deploy\n---\nRun it.\n'

describe.skipIf(!cliBuilt)('the first minutes', () => {
  let dir: string
  let home: string

  const put = (path: string, text: string): void => {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  const read = (path: string): string => readFileSync(join(dir, path), 'utf8')
  const answer = (input: string, ...args: string[]): { code: number | null; out: string } => {
    const r = spawnSync(process.execPath, [cli, ...args], {
      cwd: dir, encoding: 'utf8', input,
      // On a laptop: in CI, `review` compares with the pull request's base, which this repository doesn't have.
      env: { ...process.env, GITHUB_BASE_REF: '', HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex'), NO_COLOR: '1' },
    })
    return { code: r.status, out: r.stdout + r.stderr }
  }
  const run = (...args: string[]): { code: number | null; out: string } => answer('', ...args)
  const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@example.com', ...args], { cwd: dir, encoding: 'utf8' })

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'oc-first-'))
    home = mkdtempSync(join(tmpdir(), 'oc-first-home-'))
    git('init', '-q')
    put('CLAUDE.md', '# Notes\n\nMy rules.\n')
    put('package.json', JSON.stringify({ name: 'notes', scripts: { test: 'node --test' }, dependencies: { express: '^5.0.0' }, devDependencies: { vitest: '^3.0.0' } }))
    git('add', '-A')
    git('commit', '-qm', 'start')
  })
  afterEach(() => {
    for (const d of [dir, home]) rmSync(d, { recursive: true, force: true })
  })

  it('a command run in a subfolder says where the project is', () => {
    run('init', '--yes')
    mkdirSync(join(dir, 'src'), { recursive: true })
    for (const args of [['sync'], ['uninstall', '--all', '--yes']]) {
      const r = spawnSync(process.execPath, [cli, ...args], { cwd: join(dir, 'src'), encoding: 'utf8', env: { ...process.env, HOME: home, NO_COLOR: '1' } })
      expect(r.status).toBe(1)
      expect(r.stdout + r.stderr).toMatch(/OpenCastle is set up in \S+, and this is a folder inside of it/)
    }
  })

  it('sync names the files it is about to change, add and remove, before it asks', () => {
    run('init', '--yes')
    writeFileSync(join(dir, '.claude/skills/unslop/SKILL.md'), 'changed\n')
    rmSync(join(dir, '.claude/agents/reviewer.agent.md'))
    put('.claude/commands/oc/mine.md', 'mine\n')
    for (const args of [['sync', '--dry-run'], ['sync', '--yes']]) {
      const { out } = run(...args)
      expect(out).toMatch(/edit made in them lost:\n +~ \.claude\/skills\/unslop\/SKILL\.md\n/)
      expect(out).toMatch(/Adds:\n +\+ \.claude\/agents\/reviewer\.agent\.md\n/)
      expect(out).toMatch(/Removes:\n +- \.claude\/commands\/oc\/mine\.md\n/)
    }
  })

  it('init says every place it writes to, the hook with its command, and how to undo it, and what it says is what it does', () => {
    const { code, out } = run('init', '--dry-run')
    expect(code).toBe(0)
    for (const path of ['.opencastle/', 'CLAUDE.md', '.claude/agents/', '.claude/skills/', '.claude/commands/oc/', '.claude/settings.json', '.gitignore']) expect(out).toContain(`+ ${path}`)
    expect(out).toMatch(/settings\.json +a hook: when a session ends, it runs "npx -y opencastle@\S+ promote memory --json"/)
    expect(out).toContain('npx opencastle uninstall')
    expect(git('status', '--short')).toBe('')

    expect(run('init', '--yes').code).toBe(0)
    const promised = (what: string): number => Number(new RegExp(`(\\d+) ${what}`).exec(out)?.[1])
    expect(readdirSync(join(dir, '.claude/commands/oc'))).toHaveLength(promised('commands'))
    expect(readdirSync(join(dir, '.claude/agents'))).toHaveLength(promised('agents'))
    expect(readdirSync(join(dir, '.claude/skills'))).toHaveLength(promised('skills'))
    // Every new path is under one that was named.
    const named = [...out.matchAll(/^ +\+ (\S+)/gm)].map((m) => m[1])
    const written = git('status', '--short', '-uall').split('\n').filter(Boolean).map((line) => line.slice(3))
    for (const path of written) expect(named.some((n) => path === n || path.startsWith(n)), path).toBe(true)
  })

  it('init writes nothing when there is nobody to ask, and says so', () => {
    const { code, out } = run('init')
    expect(code).toBe(1)
    expect(out).toContain('There is nobody to ask, so nothing was written. To accept this without being asked, add --yes.')
    expect(git('status', '--short')).toBe('')
    const no = answer('n\n', 'init')
    expect(no.code).toBe(0)
    expect(no.out).toContain('Nothing was written')
    expect(answer('y\n', 'init').code).toBe(0)
    expect(existsSync(join(dir, '.opencastle/manifest.json'))).toBe(true)
  })

  it('gives no browser to an API without pages, and names no test tool that nobody runs', () => {
    expect(run('init', '--yes').out).not.toContain('chrome-devtools')
    expect(JSON.parse(read('.mcp.json'))).toEqual({ mcpServers: {} })
    expect(read('.opencastle/project.instructions.md')).not.toMatch(/vitest/i)
  })

  it('an agent and a skill of the user stay theirs: through init, a check, and uninstall', () => {
    put('.claude/agents/api-guru.md', AGENT)
    put('.claude/skills/deploy/SKILL.md', SKILL)
    git('add', '-A')
    git('commit', '-qm', 'mine')
    const { out } = run('init', '--yes')
    expect(out).toContain('.claude/agents/api-guru.md → .opencastle/agents/api-guru.agent.md')
    expect(out).not.toContain('The next sync removes')
    expect(run('sync', '--check').code).toBe(0)

    const preview = run('uninstall', '--dry-run').out
    expect(preview).toMatch(/Yours, and stays\s+= \.claude\/skills\/deploy\s+= \.claude\/agents\/api-guru\.md/)
    expect(run('uninstall', '--all', '--yes').code).toBe(0)
    expect(read('.claude/agents/api-guru.md')).toBe(AGENT)
    expect(read('.claude/skills/deploy/SKILL.md')).toBe(SKILL)
    expect(git('status', '--short')).toBe('?? .opencastle.removed/\n')
  })

  it('uninstall also keeps an agent that no sync has seen yet', () => {
    expect(run('init', '--yes').code).toBe(0)
    put('.claude/agents/late.md', AGENT.replace('api-guru', 'late'))
    expect(run('uninstall', '--all', '--yes').code).toBe(0)
    expect(read('.claude/agents/late.md')).toContain('name: late')
  })

  it('sync answered with no leaves everything as it was', () => {
    run('init', '--yes')
    put('.claude/skills/deploy/SKILL.md', SKILL)
    const before = git('status', '--short', '-uall')
    const { out } = answer('n\n', 'sync')
    expect(out).toContain('Will keep 1 skill(s) another tool added')
    expect(out).toContain('Aborted')
    expect(git('status', '--short', '-uall')).toBe(before)
  })

  it('remove takes out one integration, and never starts an uninstall because of a name', () => {
    run('init', '--yes')
    expect(run('add', 'Stripe', '--dry-run').out).toContain('+ stripe — the skill stripe-payments, the MCP server Stripe')
    expect(existsSync(join(dir, '.claude/skills/stripe-payments'))).toBe(false)
    expect(run('add', 'stripe').code).toBe(0)
    expect(read('.mcp.json')).toContain('Stripe')

    const wrong = run('remove', 'strip')
    expect([wrong.code, wrong.out]).toEqual([1, expect.stringContaining('There is no integration "strip". Did you mean stripe?')])
    expect(run('remove', 'supabase').out).toContain('This project doesn\'t have the integration "supabase".')
    expect(run('remove', 'stripe').code).toBe(0)
    expect(existsSync(join(dir, '.claude/skills/stripe-payments'))).toBe(false)
    expect(existsSync(join(dir, '.mcp.json')) ? read('.mcp.json') : '').not.toContain('Stripe')
    expect(existsSync(join(dir, '.opencastle/manifest.json'))).toBe(true)
    expect(run('uninstall', 'stripe').out).toContain('npx opencastle remove stripe')
  })

  it('a typing error gets the command or the option that was probably meant', () => {
    expect(run('synk').out).toContain('Did you mean: npx opencastle sync')
    expect(run('list').out).toContain('Did you mean: npx opencastle add --list')
    expect(run('sync', '--chek').out).toContain('Did you mean --check?')
    expect(run('uninstall', '--yes').code).toBe(1)
    run('init', '--yes')
    expect(run('uninstall', '--yes').out).toContain('Add --all to delete them, or --keep-files to keep them')
    expect(run('add', 'stirpe').out).toContain('Did you mean stripe?')
  })

  it('a rule of the user stays where it is: through init, sync, a check and uninstall', () => {
    const mine = { '.cursor/rules/team.mdc': '---\nalwaysApply: true\n---\nUse tabs.\n', '.github/instructions/api.instructions.md': '---\napplyTo: "app/**"\n---\nReturn problem details.\n' }
    for (const [path, text] of Object.entries(mine)) put(path, text)
    git('add', '-A')
    git('commit', '-qm', 'mine')
    expect(run('init', '--yes', '--assistants', 'cursor,copilot').out).not.toContain('file of yours')
    expect(existsSync(join(dir, '.cursor/rules/agents'))).toBe(true)
    for (const args of [['sync', '--check'], ['sync', '--yes', '--force'], ['sync', '--check'], ['init', '--yes', '--assistants', 'cursor,copilot']]) {
      const { code, out } = run(...args)
      expect(code, out).toBe(0)
      expect(out).not.toMatch(/file of yours|team\.mdc|api\.instructions/)
    }
    expect(run('uninstall', '--all', '--yes').code).toBe(0)
    for (const [path, text] of Object.entries(mine)) expect(read(path)).toBe(text)
    expect(git('status', '--short')).toBe('?? .opencastle.removed/\n')
  })

  it('reads the project although an agent was there before', () => {
    put('.claude/agents/api-guru.md', AGENT)
    expect(run('init', '--yes').code).toBe(0)
    const facts = read('.opencastle/project.instructions.md')
    expect(facts).toMatch(/express/i)
    expect(facts).toContain('node --test')
  })

  it('in a folder of a project that is set up, points at the project', () => {
    run('init', '--yes')
    mkdirSync(join(dir, 'app'))
    const inside = (...args: string[]): string => {
      const r = spawnSync(process.execPath, [cli, ...args], { cwd: join(dir, 'app'), encoding: 'utf8', input: '', env: { ...process.env, HOME: home, NO_COLOR: '1' } })
      return r.stdout + r.stderr
    }
    expect(inside()).toMatch(/set up in .*[^]*Next: cd \.\. && npx opencastle/)
    expect(inside('init', '--yes')).toContain('is set up already, in')
    expect(existsSync(join(dir, 'app/.opencastle'))).toBe(false)
    expect(inside('init', '--yes', '--nested')).toContain('Created')
  })

  it('a lesson: named by review and explain, and gone for good once somebody deletes it', () => {
    run('init', '--yes')
    git('add', '-A')
    git('commit', '-qm', 'opencastle')
    // Where Claude Code keeps its memory of a repository.
    const looked = /no memory at (\S+?),/.exec(run('promote', 'memory').out)?.[1].replace(/^~/, home) ?? ''
    expect(looked).toContain('.claude')
    mkdirSync(looked, { recursive: true })
    const remember = (name: string, text: string): void => writeFileSync(join(looked, `${name}.md`), `---\nname: ${name}\ndescription: ${text}\ntype: project\n---\n${text}\n`)
    remember('staging', 'The staging API allows ten requests a minute.')
    remember('billing', `The live key is ${'sk_live_'}51HxQ2eLkdIwHu7ixAbCdEfGh.`)

    const { out } = run('promote', 'memory')
    const file = /Wrote (\.opencastle\/lessons\/\S+staging\S*\.md)/.exec(out)?.[1] ?? expect.fail(out)
    expect(out).toMatch(/billing\S*: holds what looks like a Service Token/)
    expect(readdirSync(join(dir, '.opencastle/lessons'))).toHaveLength(1)

    expect(run('review').out).toContain('New lesson, for every assistant: “The staging API allows ten requests a minute.”')
    const explained = run('explain').out
    expect(explained).toMatch(/1 team lesson, by title ~\d+ tokens more/)
    expect(explained).toMatch(/Runs on your machine[^]*When a Claude Code session ends, .*promote memory --json/)

    rmSync(join(dir, file))
    expect(run('promote', 'memory').out).toContain('its lesson was deleted here')
    expect(existsSync(join(dir, file))).toBe(false)
    expect(run('promote', 'memory', '--json').code).toBe(0)
    expect(existsSync(join(dir, file))).toBe(false)
    expect(run('promote', 'memory', '--force').out).toContain('Wrote')
    // One that another branch has is not one that was deleted.
    git('checkout', '-qb', 'work')
    git('add', '-A')
    git('commit', '-qm', 'lesson')
    run('promote', 'memory')
    git('checkout', '-q', '-')
    expect(run('promote', 'memory').out).toContain('Wrote')
    expect(git('status', '--short', '.opencastle/runs')).toBe('')
  })

  it('an assistant goes by the name people know it by', () => {
    expect(run('init', '--dry-run', '--assistants', 'copilot,claude').out).toMatch(/→ VS Code[^]*→ Claude Code/)
  })
})
