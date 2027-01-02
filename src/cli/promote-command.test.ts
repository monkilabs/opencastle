/**
 * `opencastle promote`, through the built CLI, with a home directory and a
 * Claude Code config directory of the test's own.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { renderLesson, today } from './lessons.js'
import { claudeMemoryDir } from './promote.js'

interface Report {
  shared: Array<{ assistant: string; lesson: string; repository?: string }>
  updated: Array<{ assistant: string; lesson: string; repository?: string }>
  left: Array<{ assistant: string; memory: string; why: string; repository?: string }>
  duplicates: Array<{ assistant: string; lesson: string; of: string; repository?: string }>
  note?: string
}

const pkgRoot = resolve(import.meta.dirname, '..', '..')
const cli = join(pkgRoot, 'bin', 'cli.mjs')
const built = existsSync(join(pkgRoot, 'dist', 'cli', 'promote.js'))

function write(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), text)
  }
}

const skill = (name: string, body = 'Do the thing well.'): string =>
  `---\nname: ${name}\ndescription: "How we deploy. Use when releasing or rolling back."\n---\n\n# ${name}\n\n${body}\n`

const memory = (name: string, type: string, body: string): string =>
  `---\nname: ${name}\ndescription: "${name.replace(/-/g, ' ')}"\nmetadata:\n  node_type: memory\n  type: ${type}\n  originSessionId: a50c8b40-9d31-4f2e-b2d6-c56e14021622\n---\n\n${body}\n`

describe.skipIf(!built)('opencastle promote', () => {
  let root: string
  let home: string
  let config: string
  let project: string
  // Every assistant's memory store is the test's own: none of this machine's is read.
  const env = (): NodeJS.ProcessEnv => ({
    ...process.env,
    HOME: home,
    CLAUDE_CONFIG_DIR: config,
    VSCODE_APPDATA: join(home, 'vscode'),
    CODEX_HOME: join(home, '.codex'),
  })
  const run = (cwd: string, ...args: string[]) => {
    const r = spawnSync('node', [cli, ...args], { cwd, encoding: 'utf8', env: env() })
    // eslint-disable-next-line no-control-regex
    const plain = (t: string): string => t.replace(/\x1b\[[0-9;]*m/g, '')
    return { status: r.status, stdout: plain(r.stdout), stderr: plain(r.stderr) }
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'oc-promote-'))
    home = join(root, 'home')
    config = join(home, '.claude')
    project = join(root, 'app')
    mkdirSync(home, { recursive: true })
    write(project, { 'CLAUDE.md': '# App\n' })
    execFileSync('git', ['init', '-q'], { cwd: project })
    expect(run(project, 'init', '--yes').status).toBe(0)
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  describe('skill', () => {
    it('copies a personal skill into the team’s sources, and sync gives it to every assistant', () => {
      write(home, { '.claude/skills/deploy-runbook/SKILL.md': skill('deploy-runbook'), '.claude/skills/deploy-runbook/scripts/rollback.sh': '#!/bin/sh\n' })
      const out = run(project, 'promote', 'skill', 'deploy-runbook')
      expect(out.status, out.stderr).toBe(0)
      expect(out.stdout).toContain('Promoted deploy-runbook from ~/.claude/skills/deploy-runbook')
      expect(readdirSync(join(project, '.opencastle', 'skills', 'deploy-runbook')).sort()).toEqual(['SKILL.md', 'scripts'])
      expect(run(project, 'sync', '--yes').status).toBe(0)
      expect(existsSync(join(project, '.claude', 'skills', 'deploy-runbook', 'scripts', 'rollback.sh'))).toBe(true)
    })

    it('looks in Claude Code’s config directory where CLAUDE_CONFIG_DIR moves it, as promote memory does', () => {
      config = join(root, 'elsewhere')
      write(config, { 'skills/sql-tips/SKILL.md': skill('sql-tips') })
      const out = run(project, 'promote', 'skill', 'sql-tips', '--dry-run')
      expect(out.status, out.stderr).toBe(0)
      expect(out.stdout).toContain(join('elsewhere', 'skills', 'sql-tips'))
    })

    it('finds one in the shared .agents/skills/ too', () => {
      write(home, { '.agents/skills/deploy-runbook/SKILL.md': skill('deploy-runbook') })
      expect(run(project, 'promote', 'skill', 'deploy-runbook').status).toBe(0)
    })

    it('refuses one an assistant following the Agent Skills spec would skip', () => {
      write(home, { '.claude/skills/deploy/SKILL.md': skill('deploy-runbook') })
      const out = run(project, 'promote', 'skill', 'deploy')
      expect(out.status).toBe(1)
      expect(out.stderr).toContain('must match its directory, deploy/')
      expect(existsSync(join(project, '.opencastle', 'skills', 'deploy'))).toBe(false)
    })

    it('refuses one that would commit a credential', () => {
      write(home, { '.claude/skills/deploy-runbook/SKILL.md': skill('deploy-runbook', 'Use key AKIAIOSFODNN7EXAMPLE.') })
      const out = run(project, 'promote', 'skill', 'deploy-runbook')
      expect(out.status).toBe(1)
      expect(out.stderr).toContain('looks like a AWS Access Key')
    })

    it('will not replace a team skill unless told to', () => {
      write(home, { '.claude/skills/deploy-runbook/SKILL.md': skill('deploy-runbook', 'new') })
      write(project, { '.opencastle/skills/deploy-runbook/SKILL.md': skill('deploy-runbook', 'old') })
      expect(run(project, 'promote', 'skill', 'deploy-runbook').stderr).toContain('already exists')
      expect(run(project, 'promote', 'skill', 'deploy-runbook', '--force').status).toBe(0)
      expect(readFileSync(join(project, '.opencastle', 'skills', 'deploy-runbook', 'SKILL.md'), 'utf8')).toContain('new')
    })

    it('promotes into a baseline every repository extends, which still checks clean', () => {
      expect(run(root, 'baseline', 'init', 'standard', '--name', '@acme/standard').status).toBe(0)
      write(home, { '.claude/skills/deploy-runbook/SKILL.md': skill('deploy-runbook') })
      const out = run(project, 'promote', 'skill', 'deploy-runbook', '--to', '../standard')
      expect(out.status, out.stderr).toBe(0)
      expect(existsSync(join(root, 'standard', 'skills', 'deploy-runbook', 'SKILL.md'))).toBe(true)
      expect(out.stdout).toContain('opencastle baseline check')
      expect(run(root, 'plugin', 'check', 'standard').status).toBe(0)
    })

    it('--dry-run writes nothing', () => {
      write(home, { '.claude/skills/deploy-runbook/SKILL.md': skill('deploy-runbook') })
      expect(run(project, 'promote', 'skill', 'deploy-runbook', '--dry-run').stdout).toContain('[dry-run] Would copy')
      expect(existsSync(join(project, '.opencastle', 'skills', 'deploy-runbook'))).toBe(false)
    })
  })

  describe('memory', () => {
    const memoryDir = (of = project): string => {
      const saved = { HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }
      process.env.HOME = home
      process.env.CLAUDE_CONFIG_DIR = config
      try {
        return claudeMemoryDir(of)
      } finally {
        process.env.HOME = saved.HOME
        process.env.CLAUDE_CONFIG_DIR = saved.CLAUDE_CONFIG_DIR
      }
    }

    it('finds this repository’s auto memory where Claude Code keeps it', () => {
      expect(memoryDir()).toMatch(new RegExp(`${config.replace(/[/.]/g, '\\$&')}/projects/-.*-app/memory$`))
    })

    it('turns corrections and project notes into lessons, and leaves out the rest', () => {
      write(memoryDir(), {
        'MEMORY.md': '- [Never commit to main](never-commit-to-main.md)\n',
        'never-commit-to-main.md': memory('never-commit-to-main', 'feedback', `Always branch.\n\n**Why:** ${home}/notes said so.`),
        'release-freeze.md': memory('release-freeze', 'project', 'No merges after Thursday until the 12th.'),
        'user-role.md': memory('user-role', 'user', 'A senior engineer who prefers terse answers.'),
        'leaked.md': memory('leaked', 'feedback', 'The key is AKIAIOSFODNN7EXAMPLE.'),
      })
      const out = run(project, 'promote', 'memory')
      expect(out.status, out.stderr).toBe(0)
      const files = readdirSync(join(project, '.opencastle', 'lessons'))
      expect(files).toHaveLength(2)
      const text = files.map((f) => readFileSync(join(project, '.opencastle', 'lessons', f), 'utf8')).join('\n')
      expect(text).toContain('title: "Never commit to main"')
      expect(text).toContain('**Why:** ~/notes said so.')
      expect(text).not.toContain(home)
      expect(text).not.toContain('originSessionId')
      expect(text).toMatch(/source: "claude-code-memory:never-commit-to-main\.md#[0-9a-f]{12}"/)
      expect(out.stdout).toContain('user-role.md: about you, not the project')
      expect(out.stdout).toMatch(/leaked\.md: holds what looks like a AWS Access Key/)
      expect(readFileSync(join(project, '.opencastle', 'LESSONS-LEARNED.md'), 'utf8')).toContain('**Release freeze**')

      const again = run(project, 'promote', 'memory')
      expect(again.stdout).toContain('Nothing new to promote.')
      expect(again.stdout).toContain('never-commit-to-main.md: already a lesson')
      expect(run(project, 'sync', '--check').status).toBe(0)
    })

    /** Every file of the project with its content, but git's own. */
    const tree = (dir = project, rel = ''): Record<string, string> =>
      Object.assign(
        {},
        ...readdirSync(join(dir, rel), { withFileTypes: true })
          .filter((e) => e.name !== '.git')
          .map((e) => {
            const path = join(rel, e.name)
            return e.isDirectory() ? { [`${path}/`]: '', ...tree(dir, path) } : { [path]: readFileSync(join(dir, path), 'utf8') }
          }),
      ) as Record<string, string>

    it('writes a memory about the user nowhere, though its frontmatter is not valid YAML', () => {
      write(memoryDir(), {
        'tabs.md': '---\ntype: user\ndescription: Note: prefers tabs\n---\n\nPREFERS_TABS\n',
        'unsaid.md': '---\ndescription: Note: prefers spaces\n---\n\nPREFERS_SPACES\n',
      })
      const before = tree()
      const out = run(project, 'promote', 'memory')
      expect(out.status, out.stderr).toBe(0)
      expect(out.stdout).toContain('tabs.md: about you, not the project')
      expect(out.stdout).toContain('unsaid.md: its frontmatter cannot be read')
      expect(tree()).toEqual(before)
    })

    it('leaves out a memory with a credential in its title, and does not print the credential', () => {
      // Put together here, so that no scanner takes this file for a leak.
      const token = ['ghp', 'a1B2'.repeat(9)].join('_')
      write(memoryDir(), {
        'described.md': `---\ntype: project\ndescription: "${token} is the deploy token"\n---\n\nRotate it monthly.\n`,
        'headed.md': `---\ntype: project\n---\n\n# Deploy with ${token}\n\nRotate it monthly.\n`,
        'named.md': `---\nname: ${token}\ntype: project\n---\n\nRotate it monthly.\n`,
      })
      write(join(home, '.codex', 'memories'), {
        'MEMORY.md': `# Task Group: deploy with ${token}\n\napplies_to: cwd=${project}\n\n## Reusable knowledge\n\n- Rotate it monthly\n`,
      })
      const before = tree()
      const out = run(project, 'promote', 'memory')
      expect(out.status, out.stderr).toBe(0)
      for (const memory of ['described.md', 'headed.md', 'named.md', 'MEMORY.md: a task group']) {
        expect(out.stdout).toContain(`${memory}: holds what looks like a GitHub Token (in its title)`)
      }
      expect(out.stdout + out.stderr).not.toContain(token)
      expect(run(project, 'promote', 'memory', '--json').stdout).not.toContain(token)
      expect(tree()).toEqual(before)
    })

    it('leaves out a memory whose title is a password once its lines or its words are put together', () => {
      write(memoryDir(), {
        'lines.md': '---\ntype: project\ndescription: |\n  The staging password is\n  Winter2026!\n---\n\nRotate it monthly.\n',
        'words.md': '---\ntype: project\nname: password-is-Winter2026\n---\n\nRotate it monthly.\n',
        'prose.md': '---\ntype: project\ndescription: The API expects a bearer token\n---\n\nNot a cookie.\n',
        'column.md': '---\ntype: project\ndescription: The password_hash column is argon2id\n---\n\nNot bcrypt.\n',
      })
      write(join(home, '.codex', 'memories'), {
        'MEMORY.md': `# Task Group: password-is-Winter2026\n\napplies_to: cwd=${project}\n\n## Reusable knowledge\n\n- Rotate it monthly\n`,
      })
      const out = run(project, 'promote', 'memory')
      expect(out.status, out.stderr).toBe(0)
      expect(out.stdout).not.toContain('Winter2026')
      for (const memory of ['lines.md', 'words.md', 'MEMORY.md: a task group']) {
        expect(out.stdout).toContain(`${memory}: holds what looks like a Password in a sentence (in its title)`)
      }
      const text = Object.values(tree()).join('\n')
      expect(text).not.toContain('Winter2026')
      expect(text).toContain('title: "The API expects a bearer token"')
      expect(text).toContain('title: "The password_hash column is argon2id"')
    })

    it('writes the home directory as ~ in a title too, and knows the lesson an earlier release wrote with it', () => {
      const group = `tests in ${home}/src`
      write(memoryDir(), { 'paths.md': `---\ntype: project\ndescription: "Notes are in ${home}/notes"\n---\n\nRead them first.\n` })
      write(join(home, '.codex', 'memories'), {
        'MEMORY.md': `# Task Group: ${group}\n\napplies_to: cwd=${project}\n\n## Reusable knowledge\n\n- Use forks\n`,
      })
      expect(run(project, 'promote', 'memory').status).toBe(0)
      const lessons = join(project, '.opencastle', 'lessons')
      const files = readdirSync(lessons)
      expect(files).toHaveLength(2)
      const text = Object.values(tree()).join('\n')
      expect(text).toContain('title: "Notes are in ~/notes"')
      expect(text).toContain('title: "Tests in ~/src"')
      expect(text).toMatch(/source: "codex-memory:tests in ~\/src#/)
      expect(text).not.toContain(home)

      const codex = files.find((f) => readFileSync(join(lessons, f), 'utf8').includes('codex-memory:')) as string
      const now = readFileSync(join(lessons, codex), 'utf8')
      const asBefore = now.replaceAll('~/src', `${home}/src`)
      writeFileSync(join(lessons, codex), asBefore)
      const again = run(project, 'promote', 'memory')
      expect(again.status, again.stderr).toBe(0)
      expect(readdirSync(lessons).sort()).toEqual(files.sort())
      expect(readFileSync(join(lessons, codex), 'utf8')).toBe(now)

      // Changed since, it is still that lesson's memory.
      writeFileSync(join(lessons, codex), asBefore)
      const store = join(home, '.codex', 'memories', 'MEMORY.md')
      writeFileSync(store, readFileSync(store, 'utf8').replace('Use forks', 'Use threads'))
      expect(run(project, 'promote', 'memory').status).toBe(0)
      expect(readdirSync(lessons).sort()).toEqual(files.sort())
      expect(readFileSync(join(lessons, codex), 'utf8')).toContain('Use threads')
      expect(readFileSync(join(lessons, codex), 'utf8')).not.toContain(home)

      // And deleted, it stays deleted, though that release noted it under the path in full.
      const ledger = join(project, '.opencastle', 'runs', 'promoted-memories.json')
      writeFileSync(ledger, readFileSync(ledger, 'utf8').replaceAll('~/src', `${home}/src`))
      expect(readFileSync(ledger, 'utf8')).toContain(`${home}/src`)
      rmSync(join(lessons, codex))
      expect(run(project, 'promote', 'memory').stdout).toContain('its lesson was deleted here')
      expect(existsSync(join(lessons, codex))).toBe(false)
    })

    it('--dry-run writes nothing, in a project that still keeps its lessons in one file too', () => {
      rmSync(join(project, '.opencastle', 'lessons'), { recursive: true, force: true })
      write(project, { '.opencastle/LESSONS-LEARNED.md': '# Lessons\n\n### LES-001: Quote paths\n\n**Problem:** Spaces.\n' })
      write(memoryDir(), { 'branch.md': memory('branch-first', 'feedback', 'Always branch.') })
      const before = tree()
      const out = run(project, 'promote', 'memory', '--dry-run')
      expect(out.status, out.stderr).toBe(0)
      expect(out.stdout).toContain('Would write .opencastle/lessons/')
      expect(tree()).toEqual(before)
      run(project, 'promote', 'memory', '--dry-run', '--json')
      expect(tree()).toEqual(before)

      // Without it, the old file is converted as before.
      expect(run(project, 'promote', 'memory').status).toBe(0)
      expect(readdirSync(join(project, '.opencastle', 'lessons'))).toHaveLength(2)
    })

    it('reads where autoMemoryDirectory points', () => {
      const custom = join(home, 'my-memory')
      write(project, { '.claude/settings.local.json': JSON.stringify({ autoMemoryDirectory: '~/my-memory' }) })
      write(custom, { 'a.md': memory('quote-paths', 'feedback', 'Quote paths with spaces.') })
      const out = run(project, 'promote', 'memory')
      expect(out.status, out.stderr).toBe(0)
      expect(out.stdout).toContain('from ~/my-memory')
    })

    it('says where it looked when there is none, and why Cursor and Copilot Memory are not among them', () => {
      const out = run(project, 'promote', 'memory')
      expect(out.status).toBe(1)
      expect(out.stderr).toMatch(/no memory at ~\/\.claude\/projects\/.*\/memory/)
      expect(out.stderr).toContain('Cursor keeps its memories on its servers')
    })

    it('reads VS Code’s repository memory for this folder, and no other folder’s or the user’s', () => {
      const storage = join(home, 'vscode', 'Code', 'User', 'workspaceStorage')
      write(join(storage, 'a1b2c3'), {
        'workspace.json': JSON.stringify({ folder: pathToFileURL(project).href }),
        'GitHub.copilot-chat/memory-tool/memories/repo/build.md': '# Build with pnpm\n\n- `pnpm build`, never `npm run build`: the lockfile is pnpm’s.\n',
        'GitHub.copilot-chat/memory-tool/memories/c2Vzc2lvbg==/scratch.md': '# This conversation only\n',
      })
      write(join(storage, 'ffffff'), {
        'workspace.json': JSON.stringify({ folder: pathToFileURL(join(root, 'other')).href }),
        'GitHub.copilot-chat/memory-tool/memories/repo/other.md': '# Another repository\n',
      })
      write(join(home, 'vscode', 'Code', 'User', 'globalStorage', 'github.copilot-chat', 'memory-tool', 'memories'), {
        'me.md': '# I like short answers\n',
      })
      const out = run(project, 'promote', 'memory')
      expect(out.status, out.stderr).toBe(0)
      expect(out.stdout).toMatch(/VS Code from .*a1b2c3/)
      const files = readdirSync(join(project, '.opencastle', 'lessons'))
      expect(files).toHaveLength(1)
      const text = readFileSync(join(project, '.opencastle', 'lessons', files[0]), 'utf8')
      expect(text).toContain('title: "Build with pnpm"')
      expect(text).toContain('`pnpm build`, never `npm run build`')
      expect(text).not.toContain('# Build with pnpm')
      expect(text).toMatch(/source: "vscode-memory:build\.md#[0-9a-f]{12}"/)
      expect(run(project, 'promote', 'memory').stdout).toContain('build.md: already a lesson')
    })

    it('takes from Codex only the blocks whose directory is this repository, and only what the team can use', () => {
      write(join(home, '.codex', 'memories'), {
        'MEMORY.md': [
          '# Task Group: app test runs',
          '',
          `scope: running the app's tests`,
          `applies_to: cwd=${project}/src; reuse_rule=safe while the test runner is vitest`,
          '',
          '## Task 1: ran the tests, passed',
          '',
          '### rollout_summary_files',
          '',
          `- rollout_summaries/2026-10-01-ab12-tests.md (cwd=${project}, rollout_path=${home}/.codex/sessions/x.jsonl)`,
          '',
          '## User preferences',
          '',
          '- the user asked for terse answers [Task 1]',
          '',
          '## Reusable knowledge',
          '',
          '- Run `npx vitest run --pool=forks`; threads hang on the native module [Task 1]',
          '',
          '## Failures and how to do differently',
          '',
          '- `npm test` without a build fails on missing dist/ -> build first [Task 1]',
          '',
          '# Task Group: another repository',
          '',
          'scope: elsewhere',
          'applies_to: cwd=/srv/elsewhere; reuse_rule=never here',
          '',
          '## Reusable knowledge',
          '',
          '- Not this repository',
          '',
        ].join('\n'),
      })
      const out = run(project, 'promote', 'memory')
      expect(out.status, out.stderr).toBe(0)
      expect(out.stdout).toMatch(/Codex from ~\/\.codex\/memories\/MEMORY\.md/)
      const files = readdirSync(join(project, '.opencastle', 'lessons'))
      expect(files).toHaveLength(1)
      const text = readFileSync(join(project, '.opencastle', 'lessons', files[0]), 'utf8')
      expect(text).toContain('title: "App test runs"')
      expect(text).toContain('## Reusable knowledge')
      expect(text).toContain('threads hang on the native module')
      expect(text).toContain('## Failures and how to do differently')
      expect(text).not.toContain('terse answers')
      expect(text).not.toContain('rollout_summary_files')
      expect(text).not.toContain('[Task 1]')
      expect(text).not.toContain('Not this repository')
      expect(text).toMatch(/source: "codex-memory:app test runs#[0-9a-f]{12}"/)
    })

    it('as the hook runs it: shares the project’s memory, keeps the user’s, refreshes what agents load, exits 0', () => {
      write(memoryDir(), {
        'build.md': memory('build', 'project', 'Set CI=1 before pnpm build.'),
        'dashboards.md': memory('dashboards', 'reference', 'Errors are in the Sentry project acme-web.'),
        'terse.md': memory('terse', 'user', 'Keep answers short.'),
      })
      const out = spawnSync('node', [cli, 'promote', 'memory', '--json'], {
        cwd: project,
        encoding: 'utf8',
        env: env(),
        input: '{"hook_event_name":"SessionEnd","reason":"exit"}',
      })
      expect(out.status).toBe(0)
      const report = JSON.parse(out.stdout) as { shared: Array<{ lesson: string }>; left: Array<{ memory: string; why: string }> }
      expect(report.shared).toHaveLength(2)
      expect(report.left).toEqual([{ assistant: 'Claude Code', memory: 'terse.md', why: 'about you, not the project' }])
      const rule = readFileSync(join(project, '.claude', 'rules', 'opencastle-lessons.md'), 'utf8')
      expect(rule).toContain('**Build**')
      expect(rule).toContain('**Dashboards**')
      expect(rule).not.toContain('Terse')
      expect(run(project, 'sync', '--check').status).toBe(0)

      const again = spawnSync('node', [cli, 'promote', 'memory', '--json'], { cwd: project, encoding: 'utf8', env: env(), input: '{}' })
      expect(JSON.parse(again.stdout).shared).toEqual([])

      const nowhere = spawnSync('node', [cli, 'promote', 'memory', '--json'], { cwd: root, encoding: 'utf8', env: env(), input: '{}' })
      expect(nowhere.status).toBe(0)
      expect(JSON.parse(nowhere.stdout).note).toContain('no .opencastle/ here')
    })

    describe('a memory edited since it was promoted', () => {
      const lessonsDir = (): string => join(project, '.opencastle', 'lessons')
      const hook = (): { status: number | null; report: Report } => {
        const out = spawnSync('node', [cli, 'promote', 'memory', '--json'], { cwd: project, encoding: 'utf8', env: env(), input: '{}' })
        expect(out.stdout.trim().split('\n')).toHaveLength(1)
        return { status: out.status, report: JSON.parse(out.stdout) as Report }
      }
      const projectNote = (description: string, body: string): string =>
        `---\nname: build\ndescription: "${description}"\nmetadata:\n  type: project\n---\n\n${body}\n`

      it('updates its lesson in place, and keeps what the team set on it', () => {
        write(memoryDir(), { 'build.md': projectNote('Build with CI set', 'Set CI=1 before pnpm build.') })
        expect(run(project, 'promote', 'memory').status).toBe(0)
        const [file] = readdirSync(lessonsDir())
        const id = file.replace(/\.md$/, '')
        const path = join(lessonsDir(), file)
        // What a reviewer set on the lesson in its pull request.
        expect(run(project, 'lesson', 'verify', id, '--cite', 'CLAUDE.md').status).toBe(0)
        writeFileSync(
          path,
          readFileSync(path, 'utf8')
            .replace('category: "general"', 'category: "terminal"')
            .replace('severity: "medium"', 'severity: "high"')
            .replace(/added: "[^"]+"/, 'added: "2026-01-05"'),
        )
        const before = readFileSync(path, 'utf8')
        const kept = (text: string): string[] => text.split('\n').filter((l) => /^(id|added|category|severity|verified|citations|  - |fingerprints|  CLAUDE)/.test(l))

        write(memoryDir(), { 'build.md': projectNote('Build with CI and NODE_ENV set', 'Set CI=1 and NODE_ENV=production before pnpm build.') })
        const first = hook()
        expect(first.status).toBe(0)
        expect(first.report.shared).toEqual([])
        expect(first.report.updated).toEqual([{ assistant: 'Claude Code', lesson: `.opencastle/lessons/${file}` }])
        expect(first.report.duplicates).toEqual([])
        expect(readdirSync(lessonsDir())).toEqual([file])
        const after = readFileSync(path, 'utf8')
        expect(after).toContain('title: "Build with CI and NODE_ENV set"')
        expect(after).toContain('Set CI=1 and NODE_ENV=production before pnpm build.')
        expect(after).not.toContain('Set CI=1 before pnpm build.')
        expect(after).toMatch(/source: "claude-code-memory:build\.md#[0-9a-f]{12}"/)
        expect(/source: "[^"]+"/.exec(after)?.[0]).not.toBe(/source: "[^"]+"/.exec(before)?.[0])
        expect(kept(after)).toEqual(kept(before))
        expect(kept(after)).toHaveLength(9)
        expect(readFileSync(join(project, '.claude', 'rules', 'opencastle-lessons.md'), 'utf8')).toContain('**Build with CI and NODE_ENV set** — `high`, terminal')

        write(memoryDir(), { 'build.md': projectNote('Build with CI and NODE_ENV set', 'Set CI=1 and NODE_ENV=production; pnpm build.') })
        const human = run(project, 'promote', 'memory')
        expect(human.status, human.stderr).toBe(0)
        expect(human.stdout).toContain(`Updated .opencastle/lessons/${file} (build.md has changed)`)
        expect(human.stdout).not.toContain('Nothing new to promote.')

        // Unchanged since: nothing to do.
        const again = run(project, 'promote', 'memory')
        expect(again.stdout).toContain('build.md: already a lesson')
        expect(again.stdout).toContain('Nothing new to promote.')
        expect(hook().report.updated).toEqual([])
        expect(run(project, 'sync', '--check').status).toBe(0)
      })

      it('leaves a lesson that was archived as it is, and names the file to change instead', () => {
        write(memoryDir(), { 'build.md': projectNote('Build with CI set', 'Set CI=1 before pnpm build.') })
        expect(run(project, 'promote', 'memory').status).toBe(0)
        const [file] = readdirSync(lessonsDir())
        expect(run(project, 'lesson', 'archive', file.replace(/\.md$/, ''), '--into', 'CLAUDE.md').status).toBe(0)
        const archived = readFileSync(join(lessonsDir(), file), 'utf8')

        write(memoryDir(), { 'build.md': projectNote('Build with CI set', 'Set CI=1 and NODE_ENV=production before pnpm build.') })
        const { status, report } = hook()
        expect(status).toBe(0)
        expect(report.shared).toEqual([])
        expect(report.updated).toEqual([])
        expect(report.left).toEqual([{ assistant: 'Claude Code', memory: 'build.md', why: 'its lesson is archived into CLAUDE.md, so update that file instead' }])
        expect(readdirSync(lessonsDir())).toEqual([file])
        expect(readFileSync(join(lessonsDir(), file), 'utf8')).toBe(archived)
      })

      it('updates the newest of the lessons an earlier release wrote for it, and names the others to archive', () => {
        const earlier = (day: string, hash: string): string =>
          renderLesson({
            id: `2026-09-${day}-build`, title: 'Build', category: 'general', severity: 'medium', added: `2026-09-${day}`,
            citations: [], status: 'active', source: `claude-code-memory:build.md#${hash.repeat(12)}`, body: `Version ${hash}.`,
          })
        write(project, {
          '.opencastle/lessons/2026-09-01-build.md': earlier('01', 'a'),
          '.opencastle/lessons/2026-09-08-build.md': earlier('08', 'b'),
          '.opencastle/lessons/2026-09-15-build.md': earlier('15', 'c'),
        })
        const untouched = readFileSync(join(lessonsDir(), '2026-09-08-build.md'), 'utf8')
        write(memoryDir(), { 'build.md': projectNote('Build with CI set', 'Set CI=1 before pnpm build.') })

        const { status, report } = hook()
        expect(status).toBe(0)
        expect(report.shared).toEqual([])
        expect(report.updated).toEqual([{ assistant: 'Claude Code', lesson: '.opencastle/lessons/2026-09-15-build.md' }])
        expect(report.duplicates).toEqual([
          { assistant: 'Claude Code', lesson: '.opencastle/lessons/2026-09-08-build.md', of: '.opencastle/lessons/2026-09-15-build.md' },
          { assistant: 'Claude Code', lesson: '.opencastle/lessons/2026-09-01-build.md', of: '.opencastle/lessons/2026-09-15-build.md' },
        ])
        expect(readFileSync(join(lessonsDir(), '2026-09-15-build.md'), 'utf8')).toContain('Set CI=1 before pnpm build.')
        expect(readFileSync(join(lessonsDir(), '2026-09-08-build.md'), 'utf8')).toBe(untouched)

        // Unchanged now, and still named, with a command that works.
        const human = run(project, 'promote', 'memory')
        expect(human.stdout).toContain('build.md: already a lesson')
        const archive = '--into .opencastle/lessons/2026-09-15-build.md'
        expect(human.stdout).toContain(`.opencastle/lessons/2026-09-08-build.md is an older copy of build.md, which .opencastle/lessons/2026-09-15-build.md holds`)
        expect(human.stdout).toContain(`npx opencastle lesson archive 2026-09-08-build ${archive}`)
        expect(human.stdout).toContain(`npx opencastle lesson archive 2026-09-01-build ${archive}`)
        for (const id of ['2026-09-08-build', '2026-09-01-build']) {
          expect(run(project, 'lesson', 'archive', id, ...archive.split(' ')).status).toBe(0)
        }
        expect(hook().report.duplicates).toEqual([])
      })

      it('gives a memory file in each of two stores its own lesson, which neither rewrites', () => {
        for (const [product, hash, text] of [['Code', 'a1', 'Build with pnpm.'], ['Code - Insiders', 'b2', 'Build with pnpm, never npm.']]) {
          write(join(home, 'vscode', product, 'User', 'workspaceStorage', hash), {
            'workspace.json': JSON.stringify({ folder: pathToFileURL(project).href }),
            'GitHub.copilot-chat/memory-tool/memories/repo/build.md': `# Build\n\n${text}\n`,
          })
        }
        expect(hook().report.shared).toHaveLength(2)
        const second = hook().report
        expect(second.shared).toEqual([])
        expect(second.updated).toEqual([])
        expect(second.duplicates).toEqual([])
      })
    })

    describe('a memory about another repository', () => {
      let api: string
      const lessonsIn = (dir: string): string[] => {
        try {
          return readdirSync(join(dir, '.opencastle', 'lessons'))
        } catch {
          return []
        }
      }
      const lessonText = (dir: string, file: string): string => readFileSync(join(dir, '.opencastle', 'lessons', file), 'utf8')
      const about = (repository: string | null, body: string, name = 'note'): string =>
        `---\nname: ${name}\ndescription: "${name}: ${body}"\n${repository === null ? '' : `repository: ${repository}\n`}metadata:\n  type: project\n---\n\n${body}\n`
      const hook = (cwd = project, ...args: string[]): Report => {
        const out = spawnSync('node', [cli, 'promote', 'memory', '--json', ...args], { cwd, encoding: 'utf8', env: env(), input: '{}' })
        expect(out.status, out.stderr).toBe(0)
        expect(out.stdout.trim().split('\n')).toHaveLength(1)
        return JSON.parse(out.stdout) as Report
      }

      beforeEach(() => {
        api = join(root, 'api')
        write(api, { 'CLAUDE.md': '# API\n' })
        execFileSync('git', ['init', '-q'], { cwd: api })
        expect(run(api, 'init', '--yes').status).toBe(0)
      })

      it('becomes a lesson there and not here, once, and keeps that lesson when it changes', () => {
        write(memoryDir(), {
          'ours.md': about(null, 'Set CI=1 before pnpm build.', 'ours'),
          'theirs.md': about('api', 'Migrations need a down file.', 'theirs'),
          'me.md': memory('me', 'user', 'Prefers short answers.').replace('metadata:', 'repository: api\nmetadata:'),
        })
        const first = hook()
        expect(first.shared).toEqual([
          { assistant: 'Claude Code', lesson: expect.stringMatching(/^\.opencastle\/lessons\/.*-ours-.*\.md$/) },
          { assistant: 'Claude Code', lesson: expect.stringMatching(/\/api\/\.opencastle\/lessons\/.*-theirs-.*\.md$/), repository: 'api' },
        ])
        expect(first.left).toEqual([{ assistant: 'Claude Code', memory: 'me.md', why: 'about you, not the project' }])
        expect(lessonsIn(project)).toHaveLength(1)
        const [file] = lessonsIn(api)
        expect(lessonsIn(api)).toEqual([file])
        expect(lessonText(api, file)).toContain('Migrations need a down file.')
        // Everything its own agents load has the lesson, as if promoted there.
        expect(readFileSync(join(api, '.claude', 'rules', 'opencastle-lessons.md'), 'utf8')).toContain('Migrations need a down file.')
        expect(run(api, 'sync', '--check').status).toBe(0)
        expect(run(project, 'sync', '--check').status).toBe(0)

        const again = hook()
        expect([again.shared, again.updated, again.duplicates]).toEqual([[], [], []])
        expect(run(project, 'promote', 'memory').stdout).toMatch(/theirs\.md: already a lesson in .*\/api\n/)

        // What its team set on the lesson stays when the memory changes.
        writeFileSync(join(api, '.opencastle', 'lessons', file), lessonText(api, file).replace('severity: "medium"', 'severity: "high"'))
        write(memoryDir(), { 'theirs.md': about('api', 'Migrations need a tested down file.', 'theirs') })
        expect(hook().updated).toEqual([{ assistant: 'Claude Code', lesson: expect.stringContaining(`/api/.opencastle/lessons/${file}`), repository: 'api' }])
        expect(lessonsIn(api)).toEqual([file])
        expect(lessonText(api, file)).toContain('Migrations need a tested down file.')
        expect(lessonText(api, file)).toContain('severity: "high"')
        expect(lessonsIn(project)).toHaveLength(1)
      })

      it('is shown with its target before anything is written there', () => {
        write(memoryDir(), { 'theirs.md': about('api', 'Migrations need a down file.', 'theirs') })
        const before = execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: api, encoding: 'utf8' })
        const out = run(project, 'promote', 'memory', '--dry-run')
        expect(out.status, out.stderr).toBe(0)
        expect(out.stdout).toMatch(/Would write .*\/api\/\.opencastle\/lessons\/.*-theirs-.*\.md \(theirs\.md is about api\)/)
        expect(hook(project, '--dry-run').shared).toEqual([{ assistant: 'Claude Code', lesson: expect.stringContaining('/api/.opencastle/lessons/'), repository: 'api' }])
        expect(execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: api, encoding: 'utf8' })).toBe(before)
        expect(lessonsIn(api)).toEqual([])
      })

      it('is held back, not written here, when its repository cannot be found; from its checkout, one file promotes it', () => {
        write(memoryDir(), { 'theirs.md': about('billing', 'Invoices round down.', 'theirs'), 'ours.md': about(null, 'Set CI=1.', 'ours') })
        const report = hook()
        expect(report.shared).toHaveLength(1)
        expect(report.left).toEqual([{ assistant: 'Claude Code', memory: 'theirs.md', repository: 'billing', why: expect.stringContaining('there is no') }])
        const human = run(project, 'promote', 'memory')
        expect(human.stdout).toMatch(/! theirs\.md names billing and is held back: there is no .*\/billing: .*promote memory --from <this memory file> there/)
        expect(lessonsIn(project)).toHaveLength(1)

        const billing = join(root, 'elsewhere', 'billing')
        write(billing, { 'CLAUDE.md': '# Billing\n' })
        execFileSync('git', ['init', '-q'], { cwd: billing })
        expect(run(billing, 'init', '--yes').status).toBe(0)
        const byHand = run(billing, 'promote', 'memory', '--from', join(memoryDir(), 'theirs.md'))
        expect(byHand.status, byHand.stderr).toBe(0)
        expect(lessonsIn(billing)).toHaveLength(1)
        expect(run(billing, 'promote', 'memory', '--from', join(memoryDir(), 'MEMORY.md')).stderr).toContain('no memory at')
        // The whole store from there takes its own and nothing that names another.
        write(memoryDir(), { 'api.md': about('api', 'For the api.', 'api') })
        expect(hook(billing, '--from', memoryDir()).left.map((l) => l.memory)).toEqual(['api.md'])
        expect(lessonsIn(billing)).toHaveLength(2)
      })

      it('and one of the same name in that repository’s own memory each keep a lesson, which neither rewrites', () => {
        write(memoryDir(), { 'build.md': about('api', 'From the web session.', 'build') })
        write(memoryDir(api), { 'build.md': about(null, 'From the api session.', 'build') })
        hook()
        hook(api)
        const both = lessonsIn(api).map((f) => lessonText(api, f))
        expect(both).toHaveLength(2)
        for (const from of [project, api, project]) {
          const { shared, updated, duplicates } = hook(from)
          expect([shared, updated, duplicates]).toEqual([[], [], []])
        }
        expect(lessonsIn(api).map((f) => lessonText(api, f))).toEqual(both)
      })

      it('gets one lesson when both repositories keep their memory in one directory', () => {
        for (const dir of [project, api]) write(dir, { '.claude/settings.local.json': JSON.stringify({ autoMemoryDirectory: '~/shared-memory' }) })
        write(join(home, 'shared-memory'), { 'theirs.md': about('api', 'Migrations need a down file.', 'theirs') })
        expect(hook().shared).toHaveLength(1)
        expect(hook(api).shared).toEqual([])
        expect(lessonsIn(api)).toHaveLength(1)
        expect(lessonsIn(project)).toEqual([])
      })

      it('names the copy an earlier run left here, once the memory says where it belongs', () => {
        write(memoryDir(), { 'theirs.md': about(null, 'Migrations need a down file.', 'theirs') })
        hook()
        const [stray] = lessonsIn(project)
        write(memoryDir(), { 'theirs.md': about('api', 'Migrations need a down file.', 'theirs') })
        expect(hook().duplicates).toEqual([
          { assistant: 'Claude Code', lesson: `.opencastle/lessons/${stray}`, of: expect.stringContaining('/api/.opencastle/lessons/'), repository: 'api' },
        ])
        const human = run(project, 'promote', 'memory')
        expect(human.stdout).toContain(`.opencastle/lessons/${stray} is about api, whose lesson is`)
        expect(human.stdout).toContain('delete it here, then run npx opencastle sync')
        // It is the person's to delete, and doing so settles it.
        expect(lessonsIn(project)).toEqual([stray])
        rmSync(join(project, '.opencastle', 'lessons', stray))
        expect(run(project, 'sync', '--yes').status).toBe(0)
        const settled = hook()
        expect([settled.shared, settled.duplicates]).toEqual([[], []])
        expect(lessonsIn(project)).toEqual([])
      })

      it('does not call this repository’s own lesson a copy when a store given with --from has a file of its name', () => {
        write(memoryDir(), { 'build.md': about(null, 'Set CI=1.', 'build') })
        hook()
        write(join(root, 'store'), { 'build.md': about('api', 'Build with pnpm.', 'build') })
        const report = hook(project, '--from', join(root, 'store'))
        expect(report.shared).toEqual([{ assistant: 'Memory', lesson: expect.stringContaining('/api/'), repository: 'api' }])
        expect(report.duplicates).toEqual([])
      })

      it('takes over the lesson someone already moved there by hand', () => {
        write(memoryDir(), { 'theirs.md': about(null, 'Migrations need a down file.', 'theirs') })
        hook()
        const [file] = lessonsIn(project)
        write(api, { [`.opencastle/lessons/${file}`]: lessonText(project, file) })
        rmSync(join(project, '.opencastle', 'lessons', file))
        write(memoryDir(), { 'theirs.md': about('api', 'Migrations need a down file.', 'theirs') })
        hook()
        write(memoryDir(), { 'theirs.md': about('api', 'Migrations need a tested down file.', 'theirs') })
        hook()
        expect(lessonsIn(api)).toEqual([file])
        expect(lessonText(api, file)).toContain('a tested down file')
      })

      it.skipIf(process.getuid?.() === 0)('does not keep this repository’s lessons from being written when that one cannot be', () => {
        write(memoryDir(), { 'a-theirs.md': about('api', 'Migrations need a down file.', 'theirs'), 'ours.md': about(null, 'Set CI=1.', 'ours') })
        chmodSync(join(api, '.opencastle'), 0o555)
        try {
          const report = hook()
          expect(report.shared).toEqual([{ assistant: 'Claude Code', lesson: expect.stringContaining('ours') }])
          expect(report.left).toEqual([{ assistant: 'Claude Code', memory: 'a-theirs.md', repository: 'api', why: expect.stringMatching(/EACCES|EPERM/) }])
        } finally {
          chmodSync(join(api, '.opencastle'), 0o755)
        }
        expect(hook().shared).toHaveLength(1)
      })

      it.skipIf(process.getuid?.() === 0)('says which repository to sync when its list of lessons could not be rewritten', () => {
        write(memoryDir(), { 'theirs.md': about('api', 'Migrations need a down file.', 'theirs') })
        chmodSync(join(api, '.opencastle', 'LESSONS-LEARNED.md'), 0o444)
        const report = hook()
        expect(report.shared).toHaveLength(1)
        expect(report.note).toMatch(/^run npx opencastle sync in .*\/api, whose list of lessons could not be rewritten/)
      })

      it('is not written through a link among that repository’s lessons, new or changed', () => {
        write(memoryDir(), { 'theirs.md': about('api', 'Migrations need a down file.', 'theirs') })
        const lessons = join(api, '.opencastle', 'lessons')
        const outside = join(root, 'outside.md')
        const name = `${today()}-theirs-migrations-need-a-down-file.md`
        mkdirSync(lessons, { recursive: true })
        symlinkSync(outside, join(lessons, name))
        expect(hook().left).toEqual([{ assistant: 'Claude Code', memory: 'theirs.md', repository: 'api', why: expect.stringContaining('is a link') }])
        expect(existsSync(outside)).toBe(false)

        rmSync(join(lessons, name))
        hook()
        expect(readdirSync(lessons)).toEqual([name])
        renameSync(join(lessons, name), outside)
        symlinkSync(outside, join(lessons, name))
        const before = readFileSync(outside, 'utf8')
        write(memoryDir(), { 'theirs.md': about('api', 'Migrations need a tested down file.', 'theirs') })
        expect(hook().updated).toEqual([])
        expect(readFileSync(outside, 'utf8')).toBe(before)
      })
    })

    describe('the lessons rule’s budget, where a person sees it', () => {
      // Enough lessons that the rule every assistant loads cannot list them all.
      const lessonFiles = (n: number): Record<string, string> =>
        Object.fromEntries(
          Array.from({ length: n }, (_, i) => {
            const id = `2026-10-${String(1 + (i % 28)).padStart(2, '0')}-quirk-${String(i).padStart(3, '0')}`
            const lesson = renderLesson({
              id, title: `The build needs one more environment variable set before it runs, quirk number ${i}`, category: 'general',
              severity: 'medium', added: id.slice(0, 10), citations: [], status: 'active', body: 'Set it first.',
            })
            return [`.opencastle/lessons/${id}.md`, lesson]
          }),
        )
      const overflow = /The lessons rule agents load before every task lists \d+ lessons and leaves out \d+ older ones/
      const fix = 'Merge the lessons that recur into the skill or file they are about, then run npx opencastle lesson archive <id> --into <file>.'

      it('promote memory says so, with the fix; the hook prints its one line and exits 0', () => {
        write(project, lessonFiles(80))
        write(memoryDir(), { 'build.md': memory('build', 'project', 'Set CI=1 before pnpm build.') })
        const out = run(project, 'promote', 'memory')
        expect(out.status, out.stderr).toBe(0)
        expect(out.stdout).toMatch(overflow)
        expect(out.stdout).toContain(fix)

        const hook = spawnSync('node', [cli, 'promote', 'memory', '--json'], { cwd: project, encoding: 'utf8', env: env(), input: '{}' })
        expect(hook.status).toBe(0)
        expect(hook.stdout.trim().split('\n')).toHaveLength(1)
        expect(JSON.parse(hook.stdout)).toMatchObject({ shared: [], updated: [], duplicates: [] })
      })

      it('sync says so when it compiles and when everything already matches, and not while every lesson fits', () => {
        expect(run(project, 'sync', '--yes').stdout).not.toMatch(overflow)
        write(project, lessonFiles(80))
        const compiled = run(project, 'sync', '--yes')
        expect(compiled.status, compiled.stderr).toBe(0)
        expect(compiled.stdout).toMatch(overflow)
        expect(compiled.stdout).toContain(fix)
        const matched = run(project, 'sync', '--yes')
        expect(matched.stdout).toContain('Everything matches its sources')
        expect(matched.stdout).toMatch(overflow)
        expect(run(project, 'sync', '--check').status).toBe(0)
      })
    })

    it('init adds the memory hook beside the project’s own settings, and sync --check holds it', () => {
      const settings = JSON.parse(readFileSync(join(project, '.claude', 'settings.json'), 'utf8')) as { hooks: { SessionEnd: Array<{ hooks: Array<{ command: string; timeout: number }> }> } }
      const ours = settings.hooks.SessionEnd.flatMap((g) => g.hooks).find((h) => h.command.includes('promote memory --json'))
      expect(ours?.timeout).toBe(30)
      writeFileSync(join(project, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(npm test)'] } }))
      const check = run(project, 'sync', '--check')
      expect(check.status).toBe(1)
      expect(check.stdout + check.stderr).toContain('.claude/settings.json')
      expect(run(project, 'sync', '--yes').status).toBe(0)
      const merged = JSON.parse(readFileSync(join(project, '.claude', 'settings.json'), 'utf8')) as { permissions: unknown; hooks: unknown }
      expect(merged.permissions).toEqual({ allow: ['Bash(npm test)'] })
      expect(JSON.stringify(merged.hooks)).toContain('promote memory --json')
      expect(run(project, 'sync', '--check').status).toBe(0)
    })
  })
})
