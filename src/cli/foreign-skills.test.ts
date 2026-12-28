import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { adoptForeignSkills, foreignSkills, skillFolders, adoptForeignAgents, foreignAgents, agentFolders } from './foreign-skills.js'

const skill = (name: string, extra = ''): string =>
  `---\nname: ${name}\ndescription: How to run the e2e tests. Use when running them.\n---\n${extra}\n1. npm run e2e\n`

describe('a skill another tool wrote into a compiled folder', () => {
  let dir: string
  const write = (rel: string, text: string): void => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'oc-foreign-skills-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('finds the compiled skill folders among a target’s paths', () => {
    expect(skillFolders(['.claude/agents/', '.claude/skills/', '.agents/skills/', '.cursor/rules/', '.agents/skills/'])).toEqual([
      '.claude/skills',
      '.agents/skills',
    ])
  })

  it('is one no source produces, OpenCastle never wrote, and that carries no OpenCastle marker', () => {
    write('.agents/skills/run-e2e/SKILL.md', skill('run-e2e'))
    write('.agents/skills/run-e2e/scripts/seed.sh', 'echo seed\n')
    write('.agents/skills/testing-workflow/SKILL.md', skill('testing-workflow'))
    write('.agents/skills/old-release/SKILL.md', skill('old-release'))
    write('.agents/skills/marked/SKILL.md', skill('marked', '<!-- ⚠️ This file is managed by OpenCastle. -->'))
    write('.agents/skills/no-skill-file/README.md', 'notes\n')
    write('.claude/skills/claude-made/SKILL.md', skill('claude-made'))
    write(
      '.opencastle/lock.json',
      JSON.stringify({
        lockfileVersion: 1,
        opencastle: '1.12.0',
        targets: ['cursor'],
        integrations: [],
        layers: [{ id: 'core' }],
        content: { 'skills/old-release': { from: 'core', sha: 'x' } },
        mcp: {},
        context: { tokens: 0, instructions: 0, index: 0 },
      }),
    )
    write('.opencastle/skills/already-ours/SKILL.md', skill('already-ours'))
    write('.agents/skills/already-ours/SKILL.md', skill('already-ours'))

    const found = foreignSkills(dir, ['.agents/skills', '.claude/skills'], new Set(['skills/testing-workflow']))
    expect(found).toEqual([
      { name: 'run-e2e', from: '.agents/skills/run-e2e' },
      { name: 'claude-made', from: '.claude/skills/claude-made' },
    ])

    adoptForeignSkills(dir, found)
    expect(readFileSync(join(dir, '.opencastle/skills/run-e2e/SKILL.md'), 'utf8')).toBe(skill('run-e2e'))
    expect(existsSync(join(dir, '.opencastle/skills/run-e2e/scripts/seed.sh'))).toBe(true)
    expect(existsSync(join(dir, '.opencastle/skills/claude-made/SKILL.md'))).toBe(true)
  })
})

const agent = (name: string, extra = ''): string =>
  `---\nname: ${name}\ndescription: Reviews a diff for bugs. Use after a change.\ntools: Read, Grep, Glob\n---\n${extra}\nYou review code.\n`

describe('an agent another tool wrote into a compiled folder', () => {
  let dir: string
  const write = (rel: string, text: string): void => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'oc-foreign-agents-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('finds the compiled agent folders among a target’s paths', () => {
    expect(agentFolders(['.claude/agents/', '.claude/skills/', '.agents/', '.agents/agents/', '.github/agents/', '.cursor/rules/'])).toEqual([
      '.claude/agents',
      '.agents/agents',
      '.github/agents',
    ])
  })

  it('is any agent file but one OpenCastle writes or wrote, kept under the name its assistant knows it by', () => {
    // Claude Code's `/agents`: `<name>.md`, the subagent's name in frontmatter.
    write('.claude/agents/mine.md', agent('code-reviewer'))
    // One of ours, current, and one an earlier compile wrote (the lock says so).
    write('.claude/agents/developer.agent.md', agent('developer'))
    write('.claude/agents/retired.agent.md', agent('retired'))
    // Marked by an older release.
    write('.claude/agents/marked.md', agent('marked', '<!-- ⚠️ This file is managed by OpenCastle. -->'))
    // A name a source already compiles: kept beside it, not over it.
    write('.claude/agents/developer.md', agent('developer'))
    // A Copilot agent of someone's own; the same file in a second folder is one agent.
    write('.github/agents/planner.agent.md', '---\nname: Release Planner\n---\n\nPlan releases.\n')
    write('.agents/agents/planner.agent.md', '---\nname: Release Planner\n---\n\nPlan releases.\n')
    // Not an agent file; and one in a subfolder, which Claude Code reads too.
    write('.claude/agents/notes.txt', 'notes\n')
    write('.claude/agents/sub/deep.md', agent('deep'))
    write(
      '.opencastle/lock.json',
      JSON.stringify({
        lockfileVersion: 1,
        opencastle: '1.12.0',
        targets: ['claude-code'],
        integrations: [],
        layers: [{ id: 'core' }],
        content: { 'agents/retired': { from: 'core', sha: 'x' } },
        mcp: {},
        context: { tokens: 0, instructions: 0, index: 0 },
      }),
    )

    const found = foreignAgents(dir, ['.claude/agents', '.github/agents', '.agents/agents'], new Set(['agents/developer']))
    expect(found).toEqual([
      { name: 'developer-2', from: '.claude/agents/developer.md' },
      { name: 'code-reviewer', from: '.claude/agents/mine.md' },
      { name: 'deep', from: '.claude/agents/sub/deep.md' },
      { name: 'planner', from: '.github/agents/planner.agent.md' },
    ])

    adoptForeignAgents(dir, found)
    expect(readFileSync(join(dir, '.opencastle/agents/code-reviewer.agent.md'), 'utf8')).toBe(agent('code-reviewer'))
    expect(existsSync(join(dir, '.opencastle/agents/developer-2.agent.md'))).toBe(true)
    expect(existsSync(join(dir, '.opencastle/agents/planner.agent.md'))).toBe(true)
    // Kept now, so not found again.
    expect(foreignAgents(dir, ['.github/agents'], new Set(['agents/developer', 'agents/planner']))).toEqual([])
  })
})

const repoRoot = resolve(import.meta.dirname, '..', '..')
const cli = join(repoRoot, 'bin', 'cli.mjs')
const cliBuilt = existsSync(join(repoRoot, 'dist', 'cli', 'init.js'))

// Devin writes a skill it proposes to `.agents/skills/`, which a project
// compiled for Cursor (or Windsurf, Codex, OpenCode) treats as compiled output:
// `sync` deleted it, and `sync --check` failed CI on it until then.
describe.skipIf(!cliBuilt)('sync and a skill another tool added', () => {
  let projectRoot: string
  const run = (...args: string[]): { status: number | null; out: string } => {
    const r = spawnSync('node', [cli, ...args], { cwd: projectRoot, encoding: 'utf8', input: '' })
    return { status: r.status, out: `${r.stdout}${r.stderr}` }
  }

  beforeEach(() => {
    projectRoot = mkdtempSync(join(tmpdir(), 'oc-foreign-sync-'))
    execFileSync('git', ['init', '-q'], { cwd: projectRoot })
    writeFileSync(join(projectRoot, 'package.json'), JSON.stringify({ name: 'demo' }))
    // Cursor, then the defaults for every other question.
    execFileSync('node', [cli, 'init', '--customize', '--yes'], { cwd: projectRoot, input: `2\n${'\n'.repeat(30)}`, stdio: ['pipe', 'ignore', 'ignore'] })
  })
  afterEach(() => rmSync(projectRoot, { recursive: true, force: true }))

  it('keeps it: the team’s source now, compiled where it was, and the check is clean after', () => {
    const added = join(projectRoot, '.agents/skills/run-e2e/SKILL.md')
    mkdirSync(dirname(added), { recursive: true })
    writeFileSync(added, skill('run-e2e'))

    const check = run('sync', '--check')
    expect(check.status).toBe(1)
    expect(check.out).toContain('Skills and agents another tool added')
    expect(check.out).not.toContain('Not produced by any source')

    const sync = run('sync', '--yes')
    expect(sync.status).toBe(0)
    expect(sync.out).toContain('.agents/skills/run-e2e → .opencastle/skills/run-e2e')
    expect(readFileSync(join(projectRoot, '.opencastle/skills/run-e2e/SKILL.md'), 'utf8')).toBe(skill('run-e2e'))
    expect(existsSync(added)).toBe(true)
    expect(run('sync', '--check').status).toBe(0)
  })

  it('still removes a skill OpenCastle wrote that no source produces any more', () => {
    const stale = join(projectRoot, '.agents/skills/old-release/SKILL.md')
    mkdirSync(dirname(stale), { recursive: true })
    writeFileSync(stale, skill('old-release', '<!-- ⚠️ This file is managed by OpenCastle. -->'))
    expect(run('sync', '--check').out).toContain('Not produced by any source')
    expect(run('sync', '--yes').status).toBe(0)
    expect(existsSync(stale)).toBe(false)
    expect(existsSync(join(projectRoot, '.opencastle/skills/old-release'))).toBe(false)
  })
})

// Claude Code's `/agents` writes a project subagent into `.claude/agents/`,
// which a project compiled for Claude Code treats as compiled output: `sync`
// deleted it, uncommitted, with no copy anywhere.
describe.skipIf(!cliBuilt)('sync and an agent made after init', () => {
  let projectRoot: string
  const run = (...args: string[]): { status: number | null; out: string } => {
    const r = spawnSync('node', [cli, ...args], { cwd: projectRoot, encoding: 'utf8', input: '' })
    return { status: r.status, out: `${r.stdout}${r.stderr}` }
  }

  beforeEach(() => {
    projectRoot = mkdtempSync(join(tmpdir(), 'oc-foreign-agent-sync-'))
    execFileSync('git', ['init', '-q'], { cwd: projectRoot })
    writeFileSync(join(projectRoot, 'package.json'), JSON.stringify({ name: 'demo' }))
    mkdirSync(join(projectRoot, '.claude'))
    execFileSync('node', [cli, 'init', '--yes'], { cwd: projectRoot, stdio: 'ignore' })
  })
  afterEach(() => rmSync(projectRoot, { recursive: true, force: true }))

  it('keeps it as the team’s, still the subagent it was, and the check is clean after', () => {
    writeFileSync(join(projectRoot, '.claude/agents/mine.md'), agent('code-reviewer'))

    const check = run('sync', '--check')
    expect(check.status).toBe(1)
    expect(check.out).toContain('Skills and agents another tool added')

    const sync = run('sync', '--yes')
    expect(sync.status).toBe(0)
    expect(sync.out).toContain('.claude/agents/mine.md → .opencastle/agents/code-reviewer.agent.md')
    expect(sync.out).not.toContain('no longer produced by any source')
    expect(readFileSync(join(projectRoot, '.opencastle/agents/code-reviewer.agent.md'), 'utf8')).toBe(agent('code-reviewer'))
    // Compiled back for Claude Code under its own name, with the tools it was
    // limited to: dropping them handed it every tool the session has.
    const compiled = readFileSync(join(projectRoot, '.claude/agents/code-reviewer.agent.md'), 'utf8')
    expect(compiled).toMatch(/^---\nname: code-reviewer\n/)
    expect(compiled).toContain('tools: Read, Grep, Glob\n')
    expect(run('sync', '--check').status).toBe(0)
  })
})
