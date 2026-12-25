/**
 * The OpenCastle command in what a project gets names a version: the project's
 * own copy, or the release that compiled it. A bare `npx opencastle` runs
 * whatever npm calls the latest, or a copy it cached long ago, and `sync` from
 * another release rewrites every generated file.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { materialize, resolveSources } from './layers.js'
import { opencastleRunner } from './runner.js'
import { VALID_IDES } from './adapters/index.js'
import type { StackConfig } from './types.js'

const pkgRoot = resolve(import.meta.dirname, '..', '..')
const version = (JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8')) as { version: string }).version
const built = existsSync(join(pkgRoot, 'dist', 'cli', 'init.js'))

/** `npx opencastle`, unless a version follows. `npx --no opencastle` is the project's own copy. */
const BARE = /\bnpx opencastle\b(?!@)/
const PLACEHOLDER = /\{\{/

function filesUnder(root: string, skip: string[] = ['.git', 'node_modules']): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((e) =>
    skip.includes(e.name) ? [] : e.isDirectory() ? filesUnder(join(root, e.name), skip) : [join(root, e.name)],
  )
}

const holding = (root: string, pattern: RegExp): string[] =>
  filesUnder(root).filter((f) => pattern.test(readFileSync(f, 'utf8'))).map((f) => relative(root, f))

describe('the OpenCastle command in compiled content', () => {
  let project: string
  const stack: StackConfig = { ides: ['claude-code'], techTools: [], teamTools: [] }
  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'oc-runner-'))
  })
  afterEach(() => rmSync(project, { recursive: true, force: true }))

  const compiled = (rel: string): string => {
    const src = materialize(resolveSources({ pkgRoot, projectRoot: project, stack }), pkgRoot)
    try {
      expect(holding(src.root, BARE)).toEqual([])
      expect(holding(src.root, PLACEHOLDER)).toEqual([])
      return readFileSync(join(src.root, rel), 'utf8')
    } finally {
      src.dispose()
    }
  }

  it('names the release that compiles the project when it has no copy of its own', () => {
    expect(compiled('skills/self-improvement/SKILL.md')).toContain(`npx -y opencastle@${version} lesson --title`)
    expect(compiled('skills/self-improvement/LESSON-CATEGORIES.md')).toContain(`npx -y opencastle@${version} lesson`)
    expect(compiled('prompts/create-skill.prompt.md')).toContain(`npx -y opencastle@${version} sync --check`)
  })

  it("runs the project's own copy, with its package manager, when it has one", () => {
    writeFileSync(join(project, 'package.json'), '{ "devDependencies": { "opencastle": "^1.0.0" } }')
    expect(compiled('skills/self-improvement/SKILL.md')).toContain('npx --no opencastle lesson --title')
    writeFileSync(join(project, 'pnpm-lock.yaml'), '')
    expect(compiled('skills/self-improvement/SKILL.md')).toContain('pnpm exec opencastle lesson --title')
  })

  it('leaves what a team wrote as the team wrote it', () => {
    const dir = join(project, '.opencastle', 'skills', 'release')
    mkdirSync(dir, { recursive: true })
    const text = '---\nname: release\ndescription: "How we release. Use when releasing."\n---\n\nRun `{{opencastle}} sync`, or npx opencastle sync.\n'
    writeFileSync(join(dir, 'SKILL.md'), text)
    const src = materialize(resolveSources({ pkgRoot, projectRoot: project, stack }), pkgRoot)
    try {
      expect(readFileSync(join(src.root, 'skills', 'release', 'SKILL.md'), 'utf8')).toBe(text)
    } finally {
      src.dispose()
    }
  })

  it("is never read from the working directory's package.json when there is no project", () => {
    expect(opencastleRunner(null, '1.2.3')).toBe('npx -y opencastle@1.2.3')
  })

  it('is written as the placeholder, or without npx, in what OpenCastle ships', () => {
    const shipped = join(pkgRoot, 'src', 'orchestrator')
    expect(holding(shipped, BARE).filter((f) => f.endsWith('.md') || f.endsWith('.json'))).toEqual([])
  })
})

describe.skipIf(!built)('the OpenCastle command after init and sync', () => {
  let root: string
  let project: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'oc-runner-cli-'))
    project = join(root, 'app')
    mkdirSync(project)
    writeFileSync(join(project, 'package.json'), '{ "name": "app" }')
    execFileSync('git', ['init', '-q'], { cwd: project })
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const env = (): NodeJS.ProcessEnv => ({
    ...process.env,
    HOME: join(root, 'home'),
    CLAUDE_CONFIG_DIR: join(root, 'home', '.claude'),
    VSCODE_APPDATA: join(root, 'home', 'vscode'),
    CODEX_HOME: join(root, 'home', '.codex'),
  })
  const run = (from: string, ...args: string[]) =>
    spawnSync('node', [join(from, 'bin', 'cli.mjs'), ...args], { cwd: project, encoding: 'utf8', env: env() })

  /** This package, released again under another version. */
  function released(as: string): string {
    const dir = join(root, `opencastle-${as}`)
    mkdirSync(join(dir, 'bin'), { recursive: true })
    copyFileSync(join(pkgRoot, 'bin', 'cli.mjs'), join(dir, 'bin', 'cli.mjs'))
    for (const name of ['dist', 'src', 'node_modules']) symlinkSync(join(pkgRoot, name), join(dir, name))
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8')), version: as }))
    return dir
  }

  it('names a version in every file, for every target', () => {
    const init = run(pkgRoot, 'init', '--yes', '--ides', VALID_IDES.join(','))
    expect(init.stderr).toBe('')
    expect(init.status).toBe(0)
    expect(holding(project, BARE)).toEqual([])
    expect(holding(project, PLACEHOLDER)).toEqual([])
    // Every target compiles the skill, so every target was looked at.
    const pinned = holding(project, new RegExp(`npx -y opencastle@${version.replace(/\./g, '\\.')} lesson`))
    expect(pinned.length).toBeGreaterThanOrEqual(3)
  }, 60_000)

  it('moves with an upgrade: the check sees it, sync writes it, and what is yours stays', () => {
    const next = released('99.0.0')
    expect(run(pkgRoot, 'init', '--yes', '--ides', 'claude-code').status).toBe(0)
    const skill = join(project, '.claude', 'skills', 'self-improvement', 'SKILL.md')
    const lock = (): Record<string, { sha?: string }> => JSON.parse(readFileSync(join(project, '.opencastle', 'lock.json'), 'utf8')).content
    const yours = filesUnder(join(project, '.opencastle')).filter((f) => f.endsWith('.md'))
    const texts = (): string[] => yours.map((f) => readFileSync(f, 'utf8'))
    const before = { lock: lock(), texts: texts() }

    const check = run(next, 'sync', '--check')
    expect(check.status).toBe(1)
    expect(check.stdout).toContain('.claude/skills/self-improvement/SKILL.md')

    expect(run(next, 'sync', '--yes').status).toBe(0)
    expect(readFileSync(skill, 'utf8')).toContain('npx -y opencastle@99.0.0 lesson --title')
    expect(readFileSync(skill, 'utf8')).not.toContain(`opencastle@${version}`)
    expect(lock()['skills/self-improvement'].sha).not.toBe(before.lock['skills/self-improvement'].sha)
    expect(lock()['skills/git-workflow'].sha).toBe(before.lock['skills/git-workflow'].sha)
    expect(texts()).toEqual(before.texts)
    expect(run(next, 'sync', '--check').status).toBe(0)
  }, 60_000)
})
