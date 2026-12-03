/**
 * A root instruction file that is a link: `CLAUDE.md -> AGENTS.md`, the usual
 * way to keep one file for every assistant, or the other way round. With Claude Code and Codex both
 * selected, `sync` wrote one block and then the other into the same file on
 * every run, and `sync --check` could never pass. A committed link out of the
 * project made `init` append to whatever it pointed at.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawnSync, execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { IDE_ADAPTERS } from './adapters/index.js'
import { ROOT_FILES, WRITER_ORDER, rootFileLink } from './root-files.js'
import { countManagedBlocks } from './managed-block.js'
import type { IdeChoice } from './types.js'

describe('each target’s root file', () => {
  it('is the one its adapter declares', async () => {
    for (const [ide, file] of Object.entries(ROOT_FILES)) {
      const merged = (await IDE_ADAPTERS[ide as IdeChoice]()).getManagedPaths().merged ?? []
      expect(merged, ide).toContain(file)
    }
  })

  it('has its place in the order that picks who writes a file several of them are', () => {
    expect([...new Set(Object.values(ROOT_FILES))].sort()).toEqual([...WRITER_ORDER].sort())
  })
})

describe('rootFileLink', () => {
  let root: string
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'oc-root-link-')))
    mkdirSync(join(root, 'repo'))
    writeFileSync(join(root, 'repo', 'AGENTS.md'), '# notes\n')
    writeFileSync(join(root, 'outside.md'), '# elsewhere\n')
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))
  const repo = (): string => join(root, 'repo')

  it('is the file’s own to write when it is not a link, or links to a file no selected target writes', () => {
    expect(rootFileLink(repo(), join(repo(), 'AGENTS.md'), ['codex'])).toEqual({ kind: 'own' })
    expect(rootFileLink(repo(), join(repo(), 'CLAUDE.md'), ['claude-code'])).toEqual({ kind: 'own' })
    symlinkSync('AGENTS.md', join(repo(), 'CLAUDE.md'))
    expect(rootFileLink(repo(), join(repo(), 'CLAUDE.md'), ['claude-code'])).toEqual({ kind: 'own' })
  })

  it('is the other target’s when it links to that target’s root file', () => {
    symlinkSync('AGENTS.md', join(repo(), 'CLAUDE.md'))
    expect(rootFileLink(repo(), join(repo(), 'CLAUDE.md'), ['claude-code', 'codex'])).toEqual({ kind: 'shared', file: 'AGENTS.md', ide: 'codex' })
  })

  it('is AGENTS.md’s to write when AGENTS.md is the link and CLAUDE.md the file', () => {
    rmSync(join(repo(), 'AGENTS.md'))
    writeFileSync(join(repo(), 'CLAUDE.md'), '# notes\n')
    symlinkSync('CLAUDE.md', join(repo(), 'AGENTS.md'))
    const ides = ['claude-code', 'codex']
    expect(rootFileLink(repo(), join(repo(), 'CLAUDE.md'), ides)).toEqual({ kind: 'shared', file: 'AGENTS.md', ide: 'codex' })
    expect(rootFileLink(repo(), join(repo(), 'AGENTS.md'), ides)).toEqual({ kind: 'own' })
  })

  it('is never a pointer’s to write into the file it points to', () => {
    // .cursorrules says "the instructions are in CLAUDE.md": written into
    // CLAUDE.md itself, Claude Code would read only that.
    writeFileSync(join(repo(), 'CLAUDE.md'), '# notes\n')
    symlinkSync('CLAUDE.md', join(repo(), '.cursorrules'))
    const ides = ['cursor', 'claude-code']
    expect(rootFileLink(repo(), join(repo(), 'CLAUDE.md'), ides)).toEqual({ kind: 'own' })
    expect(rootFileLink(repo(), join(repo(), '.cursorrules'), ides)).toEqual({ kind: 'shared', file: 'CLAUDE.md', ide: 'claude-code' })
    // GEMINI.md says the same of AGENTS.md.
    symlinkSync('AGENTS.md', join(repo(), 'GEMINI.md'))
    expect(rootFileLink(repo(), join(repo(), 'AGENTS.md'), ['antigravity', 'codex'])).toEqual({ kind: 'own' })
    expect(rootFileLink(repo(), join(repo(), 'GEMINI.md'), ['antigravity', 'codex'])).toEqual({ kind: 'shared', file: 'AGENTS.md', ide: 'codex' })
  })

  it('is the other target’s when it links to a root file not written yet', () => {
    rmSync(join(repo(), 'AGENTS.md'))
    symlinkSync('AGENTS.md', join(repo(), 'CLAUDE.md'))
    expect(rootFileLink(repo(), join(repo(), 'CLAUDE.md'), ['claude-code', 'codex'])).toEqual({ kind: 'shared', file: 'AGENTS.md', ide: 'codex' })
    expect(rootFileLink(repo(), join(repo(), 'AGENTS.md'), ['claude-code', 'codex'])).toEqual({ kind: 'own' })
  })

  it('is nobody’s when it leads out of the project, dangling or not', () => {
    symlinkSync('../outside.md', join(repo(), 'CLAUDE.md'))
    expect(rootFileLink(repo(), join(repo(), 'CLAUDE.md'), ['claude-code']).kind).toBe('outside')
    symlinkSync('../nowhere.md', join(repo(), 'GEMINI.md'))
    expect(rootFileLink(repo(), join(repo(), 'GEMINI.md'), ['antigravity']).kind).toBe('outside')
  })
})

const repoRoot = resolve(import.meta.dirname, '..', '..')
const cli = join(repoRoot, 'bin', 'cli.mjs')
const cliBuilt = existsSync(join(repoRoot, 'dist', 'cli', 'init.js'))

describe.skipIf(!cliBuilt)('CLAUDE.md as a link', () => {
  let base: string
  let projectRoot: string
  const run = (...args: string[]): { status: number | null; out: string } => {
    const r = spawnSync('node', [cli, ...args], { cwd: projectRoot, encoding: 'utf8', input: '' })
    return { status: r.status, out: `${r.stdout}${r.stderr}` }
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'oc-root-link-cli-'))
    projectRoot = join(base, 'repo')
    mkdirSync(projectRoot)
    execFileSync('git', ['init', '-q'], { cwd: projectRoot })
    writeFileSync(join(projectRoot, 'package.json'), JSON.stringify({ name: 'demo' }))
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  it('to AGENTS.md, with Claude Code and Codex: one block, and the check stays green sync after sync', () => {
    writeFileSync(join(projectRoot, 'AGENTS.md'), '# Team notes\n\nUse pnpm.\n')
    symlinkSync('AGENTS.md', join(projectRoot, 'CLAUDE.md'))
    mkdirSync(join(projectRoot, '.claude'))
    mkdirSync(join(projectRoot, '.codex'))
    expect(run('init', '--yes').status).toBe(0)
    expect(JSON.parse(readFileSync(join(projectRoot, '.opencastle/manifest.json'), 'utf8')).ides.sort()).toEqual(['claude-code', 'codex'])

    for (let i = 0; i < 2; i++) {
      const sync = run('sync', '--yes')
      expect(sync.status).toBe(0)
      expect(sync.out).toContain('Everything matches its sources')
    }
    expect(run('sync', '--check').status).toBe(0)
    expect(lstatSync(join(projectRoot, 'CLAUDE.md')).isSymbolicLink()).toBe(true)
    const text = readFileSync(join(projectRoot, 'AGENTS.md'), 'utf8')
    expect(text.startsWith('# Team notes\n\nUse pnpm.\n')).toBe(true)
    expect(countManagedBlocks(text)).toBe(1)
  })

  it('the other way, AGENTS.md to CLAUDE.md: one block, the complete one, and the check stays green', () => {
    writeFileSync(join(projectRoot, 'CLAUDE.md'), '# Team notes\n\nUse pnpm.\n')
    symlinkSync('CLAUDE.md', join(projectRoot, 'AGENTS.md'))
    mkdirSync(join(projectRoot, '.claude'))
    mkdirSync(join(projectRoot, '.codex'))
    expect(run('init', '--yes').status).toBe(0)
    expect(JSON.parse(readFileSync(join(projectRoot, '.opencastle/manifest.json'), 'utf8')).ides.sort()).toEqual(['claude-code', 'codex'])

    for (let i = 0; i < 2; i++) {
      const sync = run('sync', '--yes')
      expect(sync.status).toBe(0)
      expect(sync.out).toContain('Everything matches its sources')
    }
    expect(run('sync', '--check').status).toBe(0)
    expect(lstatSync(join(projectRoot, 'AGENTS.md')).isSymbolicLink()).toBe(true)
    const text = readFileSync(join(projectRoot, 'CLAUDE.md'), 'utf8')
    expect(text.startsWith('# Team notes\n\nUse pnpm.\n')).toBe(true)
    expect(countManagedBlocks(text)).toBe(1)
    // Codex's block, with the agent and skill indexes Claude Code's leaves out.
    expect(text).toContain('## Available Skills')
    expect(run('doctor').status).toBe(0)
  })

  it('out of the project: never written, and named', () => {
    writeFileSync(join(base, 'outside.md'), '# Shared outside\n')
    symlinkSync('../outside.md', join(projectRoot, 'CLAUDE.md'))
    mkdirSync(join(projectRoot, '.claude'))
    const init = run('init', '--yes')
    expect(init.status).toBe(0)
    expect(init.out).toContain('Left CLAUDE.md alone — it is a link to a file outside the project')
    expect(readFileSync(join(base, 'outside.md'), 'utf8')).toBe('# Shared outside\n')
    expect(run('sync', '--force', '--yes').status).toBe(0)
    expect(readFileSync(join(base, 'outside.md'), 'utf8')).toBe('# Shared outside\n')
    expect(run('sync', '--check').status).toBe(0)
    expect(run('doctor').out).toContain('outside the project, so sync leaves it alone')
  })
})
