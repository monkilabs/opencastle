/**
 * What `init` says about files that were there before it.
 *
 * A target is often detected because of a file of the user's in its own rules
 * directory — `.cursor/rules/team.mdc` is what makes Cursor a target — and that
 * directory is generated, so the next `sync` removes the file. `init` used to
 * say nothing, and the first anyone heard of it was `sync` naming a file it had
 * just deleted. The same accounting is what makes "Left N existing files
 * untouched" mean files that were there: a fresh seven-target install said 205,
 * every one of them written a moment earlier by the target before.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const repoRoot = resolve(import.meta.dirname, '..', '..')
const cli = join(repoRoot, 'bin', 'cli.mjs')

// `bin/cli.mjs` loads the command modules from `dist/`. CI builds before
// `npm test`, so nothing here is skipped there.
const cliBuilt = existsSync(join(repoRoot, 'dist', 'cli', 'init.js'))

describe.skipIf(!cliBuilt)('init and the files already there', () => {
  let projectRoot: string
  let home: string

  const run = (...args: string[]): string =>
    execFileSync('node', [cli, ...args], {
      cwd: projectRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      // A scratch home, so nothing of the person running the tests is read, and
      // plain text to assert on.
      env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex'), NO_COLOR: '1' },
    })

  beforeEach(() => {
    projectRoot = mkdtempSync(join(tmpdir(), 'oc-own-files-'))
    home = mkdtempSync(join(tmpdir(), 'oc-own-files-home-'))
    execFileSync('git', ['init', '-q'], { cwd: projectRoot })
  })

  afterEach(() => {
    rmSync(projectRoot, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  })

  it('leaves a rule of yours beside its own, and needs no warning for it', () => {
    mkdirSync(join(projectRoot, '.cursor', 'rules'), { recursive: true })
    writeFileSync(join(projectRoot, '.cursor', 'rules', 'team.mdc'), '---\nalwaysApply: true\n---\nUse tabs.\n')

    const out = run('init', '--yes')

    expect(out).not.toContain('of yours')
    run('sync', '--yes', '--force')
    expect(readFileSync(join(projectRoot, '.cursor', 'rules', 'team.mdc'), 'utf8')).toContain('Use tabs.')
  })

  it('moves a rule of yours out of a folder that only OpenCastle writes, and says so', () => {
    mkdirSync(join(projectRoot, '.cursor', 'rules', 'agents'), { recursive: true })
    writeFileSync(join(projectRoot, '.cursor', 'rules', 'agents', 'mine.mdc'), 'Mine.\n')

    const out = run('init', '--yes')

    expect(out).toMatch(/\.cursor\/rules\/agents\/mine\.mdc +to \.cursor\/rules\/team-agents\/mine\.mdc/)
    run('sync', '--yes', '--force')
    expect(readFileSync(join(projectRoot, '.cursor', 'rules', 'team-agents', 'mine.mdc'), 'utf8')).toBe('Mine.\n')
  })

  it('loses nothing of yours that has the name of something of its own', () => {
    const put = (path: string, text: string): void => {
      mkdirSync(join(projectRoot, path, '..'), { recursive: true })
      writeFileSync(join(projectRoot, path), text)
    }
    const read = (path: string): string => readFileSync(join(projectRoot, path), 'utf8')
    const skill = (name: string, text: string): string => `---\nname: ${name}\ndescription: ${text}\n---\n\n${text}\n`
    put('.claude/skills/frontend-design/SKILL.md', skill('frontend-design', 'Our brand'))
    put('.claude/skills/frontend-design/colours.md', 'Teal.\n')
    put('.github/skills/git-workflow/SKILL.md', skill('git-workflow', 'Our branches'))
    put('.github/skills/frontend-design/SKILL.md', skill('frontend-design', 'An older copy'))
    put('.github/agents/reviewer.agent.md', skill('reviewer', 'Our reviewer'))
    put('.claude/agents/team/deep.md', skill('deep', 'Digs deep'))
    put('.github/instructions/general.instructions.md', '---\napplyTo: "**"\n---\nOur general rules.\n')
    put('.cursor/rules/general.mdc', '---\nalwaysApply: true\n---\nOur general rules for Cursor.\n')
    put('.windsurf/rules/general.md', 'Our general rules for Windsurf.\n')
    put('.mcp.json', JSON.stringify({ mcpServers: { 'chrome-devtools': { command: 'npx', args: ['-y', 'chrome-devtools-mcp@latest'] } } }, null, 2))
    put('package.json', JSON.stringify({ name: 'shop', dependencies: { next: '15.0.0' } }))

    const ides = 'claude-code,vscode,cursor,windsurf'
    const plan = run('init', '--dry-run', '--assistants', ides)
    const out = run('init', '--yes', '--assistants', ides)
    const kept: Array<[string, string, string]> = [
      ['.claude/skills/frontend-design', '.opencastle/skills/frontend-design/', 'Our brand'],
      ['.github/skills/git-workflow', '.opencastle/skills/git-workflow/', 'Our branches'],
      ['.github/skills/frontend-design', '.opencastle/kept/.github/skills/frontend-design', 'An older copy'],
      ['.github/agents/reviewer.agent.md', '.opencastle/agents/reviewer-2.agent.md', 'Our reviewer'],
      ['.claude/agents/team/deep.md', '.opencastle/agents/deep.agent.md', 'Digs deep'],
      ['.github/instructions/general.instructions.md', '.github/instructions/team-general.instructions.md', 'Our general rules.'],
      ['.cursor/rules/general.mdc', '.cursor/rules/team-general.mdc', 'Our general rules for Cursor.'],
      ['.windsurf/rules/general.md', '.windsurf/rules/team-general.md', 'Our general rules for Windsurf.'],
    ]
    const file = (to: string): string => (/\.(md|mdc)$/.test(to) ? to : join(to, 'SKILL.md'))
    for (const [from, to] of kept) {
      for (const said of [plan, out]) expect(said).toMatch(new RegExp(`→ ${from.replaceAll('.', '\\.')} +to ${to.replaceAll('.', '\\.')}\n`))
    }
    for (const round of ['after init', 'after sync']) {
      for (const [, to, text] of kept) expect(read(file(to)), `${to} ${round}`).toContain(text)
      expect(read('.github/skills/frontend-design/SKILL.md'), round).toContain('Our brand')
      expect(read('.claude/skills/frontend-design/colours.md'), round).toBe('Teal.\n')
      expect(read('.github/agents/reviewer.agent.md'), round).not.toContain('Our reviewer')
      expect(run('sync', '--check')).toContain('match')
      run('sync', '--yes', '--force')
    }

    run('uninstall', '--all', '--yes')
    expect(read('.claude/skills/frontend-design/SKILL.md')).toContain('Our brand')
    expect(read('.cursor/rules/team-general.mdc')).toContain('Our general rules for Cursor.')
    expect(read('.claude/agents/deep.md')).toContain('Digs deep')
    expect(JSON.parse(read('.mcp.json')).mcpServers).toHaveProperty('chrome-devtools')
    expect(JSON.parse(read('.mcp.json')).mcpServers).not.toHaveProperty('next-devtools')
  })

  it('does not take for yours what a run left that stopped before it was done', () => {
    writeFileSync(join(projectRoot, 'CLAUDE.md'), '# House rules\n')
    run('init', '--yes')
    for (const f of ['manifest.json', 'lock.json']) rmSync(join(projectRoot, '.opencastle', f))
    const out = run('init', '--yes')
    expect(out).not.toContain('Yours, and moves')
    expect(existsSync(join(projectRoot, '.opencastle', 'agents', 'reviewer-2.agent.md'))).toBe(false)
  })

  it('says that it writes .env, with the names, before it asks', () => {
    writeFileSync(join(projectRoot, 'CLAUDE.md'), '# House rules\n')
    mkdirSync(join(projectRoot, '.github', 'workflows'), { recursive: true })
    writeFileSync(join(projectRoot, '.github', 'workflows', 'ci.yml'), 'name: CI\n')
    const out = run('init', '--dry-run')
    expect(out).toMatch(/\+ \.env +an empty line for [A-Z_]+/)
    expect(existsSync(join(projectRoot, '.env'))).toBe(false)
  })

  it('says that a folder inside of a repository is rarely the right place', () => {
    mkdirSync(join(projectRoot, 'app'))
    const out = execFileSync('node', [cli, 'init', '--dry-run'], { cwd: join(projectRoot, 'app'), encoding: 'utf8', env: { ...process.env, HOME: home, NO_COLOR: '1' } })
    expect(out).toContain('This is a folder inside of a repository')
    expect(run('init', '--dry-run')).not.toContain('This is a folder inside')
  })

  it('says nothing of the kind when there is nothing of yours there', () => {
    writeFileSync(join(projectRoot, 'CLAUDE.md'), '# House rules\n')
    expect(run('init', '--yes')).not.toContain('of yours')
  })

  it('counts nothing as left alone on a fresh install for several targets that share a directory', () => {
    // Cursor, Windsurf and OpenCode all write `.agents/skills/`.
    writeFileSync(join(projectRoot, '.cursorrules'), 'rules\n')
    writeFileSync(join(projectRoot, '.windsurfrules'), 'rules\n')
    writeFileSync(join(projectRoot, 'opencode.json'), '{}\n')

    const out = run('init', '--yes')

    expect(out).not.toMatch(/Left \d+ existing files? untouched/)
    const manifest = JSON.parse(readFileSync(join(projectRoot, '.opencastle', 'manifest.json'), 'utf8'))
    const customizable: string[] = manifest.managedPaths.customizable
    expect(customizable.filter((p) => p === '.opencastle/')).toHaveLength(1)
    expect(new Set(manifest.managedPaths.framework).size).toBe(manifest.managedPaths.framework.length)
  })

  it('leaves out the notes for a database and a CMS the project does not use', () => {
    writeFileSync(join(projectRoot, 'CLAUDE.md'), '# House rules\n')
    run('init', '--yes')
    expect(existsSync(join(projectRoot, '.opencastle', 'stack', 'supabase-config.md'))).toBe(false)
    expect(existsSync(join(projectRoot, '.opencastle', 'stack', 'sanity-config.md'))).toBe(false)
  })

  it('writes the MCP config of an assistant a second init adds', () => {
    // Recompiling the new target instead of installing it left it with no
    // servers, and every check said all was well.
    writeFileSync(join(projectRoot, 'CLAUDE.md'), '# House rules\n')
    run('init', '--yes')
    writeFileSync(join(projectRoot, '.cursorrules'), 'rules\n')
    run('init', '--yes')
    expect(existsSync(join(projectRoot, '.cursor', 'mcp.json'))).toBe(true)
  })

  it('does not put back, on a second init, the templates the first one pruned', () => {
    writeFileSync(join(projectRoot, 'CLAUDE.md'), '# House rules\n')
    run('init', '--yes')
    const stack = join(projectRoot, '.opencastle', 'stack')
    for (const name of ['cms-config.md', 'database-config.md', 'sanity-config.md', 'supabase-config.md']) {
      expect(existsSync(join(stack, name)), name).toBe(false)
    }
    run('init', '--yes')
    for (const name of ['cms-config.md', 'database-config.md', 'sanity-config.md', 'supabase-config.md']) {
      expect(existsSync(join(stack, name)), `${name} after a second init`).toBe(false)
    }
  })

  it('keeps the notes for the one it does use', () => {
    writeFileSync(join(projectRoot, 'CLAUDE.md'), '# House rules\n')
    writeFileSync(join(projectRoot, 'package.json'), JSON.stringify({ name: 'x', dependencies: { '@supabase/supabase-js': '2.0.0' } }))
    run('init', '--yes')
    expect(existsSync(join(projectRoot, '.opencastle', 'stack', 'supabase-config.md'))).toBe(true)
    expect(existsSync(join(projectRoot, '.opencastle', 'stack', 'sanity-config.md'))).toBe(false)
  })
})

describe.skipIf(!cliBuilt)('sync --check on a lessons index that is behind', () => {
  let projectRoot: string
  let home: string

  beforeEach(() => {
    projectRoot = mkdtempSync(join(tmpdir(), 'oc-lessons-check-'))
    home = mkdtempSync(join(tmpdir(), 'oc-lessons-check-home-'))
    execFileSync('git', ['init', '-q'], { cwd: projectRoot })
  })

  afterEach(() => {
    rmSync(projectRoot, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  })

  it('files it under the sources that changed, not under MCP servers', () => {
    const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex'), NO_COLOR: '1' }
    writeFileSync(join(projectRoot, 'CLAUDE.md'), '# House rules\n')
    execFileSync('node', [cli, 'init', '--yes'], { cwd: projectRoot, env, stdio: 'ignore' })
    // A lesson that arrived in a merge, with the index not yet rebuilt.
    mkdirSync(join(projectRoot, '.opencastle', 'lessons'), { recursive: true })
    writeFileSync(
      join(projectRoot, '.opencastle', 'lessons', '2026-10-03-quote-shell-variables.md'),
      '---\nid: "2026-10-03-quote-shell-variables"\ntitle: "Quote shell variables"\ncategory: "terminal"\nseverity: "medium"\nadded: "2026-10-03"\n---\n\n**Problem:** Unquoted variables break on spaces.\n',
    )
    let out = ''
    try {
      execFileSync('node', [cli, 'sync', '--check'], { cwd: projectRoot, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (err) {
      out = String((err as { stdout?: string }).stdout ?? '')
    }
    expect(out).toContain('.opencastle/LESSONS-LEARNED.md')
    expect(out).toContain('Sources changed since the last sync')
    expect(out).not.toContain('MCP servers sync would change')
  })
})
