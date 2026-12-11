/**
 * `init --ides`, and a baseline that names the assistants, driven through the
 * built CLI the way CI and a teammate run it.
 *
 * Without the flag, the targets came from whatever config a checkout had: a
 * stray `.cursorrules` made Cursor a target on one machine and not on another,
 * and a baseline could not say which assistants its repositories use. The
 * order is the flag, the manifest, a baseline's `ides`, then detection.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import type { Manifest } from './types.js'
import { VALID_IDES } from './adapters/index.js'

const pkgRoot = resolve(import.meta.dirname, '..', '..')
const cli = join(pkgRoot, 'bin', 'cli.mjs')
const built = existsSync(join(pkgRoot, 'dist', 'cli', 'init.js'))

function write(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), text)
  }
}

function run(project: string, ...args: string[]): { code: number; out: string; err: string } {
  try {
    const out = execFileSync('node', [cli, ...args], { cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: 0, out, err: '' }
  } catch (e) {
    const x = e as { status?: number; stdout?: string; stderr?: string }
    return { code: x.status ?? 1, out: x.stdout ?? '', err: x.stderr ?? '' }
  }
}

function ok(project: string, ...args: string[]): string {
  const r = run(project, ...args)
  expect(r.code, `${args.join(' ')} failed:\n${r.out}${r.err}`).toBe(0)
  return r.out
}

function ides(project: string): string[] {
  return (JSON.parse(readFileSync(join(project, '.opencastle/manifest.json'), 'utf8')) as Manifest).ides ?? []
}

/** Every file under `root` but `.git/`, by relative path. */
function files(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(root, join(e.parentPath, e.name)).split('\\').join('/'))
    .filter((p) => !p.startsWith('.git/'))
    .sort()
}

/** A baseline installed where npm would put it, naming the assistants. */
function baseline(project: string, ids: string[]): void {
  write(project, {
    'node_modules/@acme/base/package.json': JSON.stringify({ name: '@acme/base', version: '1.0.0', opencastle: { baseline: '.' } }),
    'node_modules/@acme/base/config.json': JSON.stringify({ ides: ids }),
    '.opencastle/config.json': JSON.stringify({ extends: ['@acme/base'] }),
  })
}

describe.skipIf(!built)('init --ides', () => {
  let project: string
  const scratch: string[] = []
  const fresh = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'oc-ides-'))
    execFileSync('git', ['init', '-q'], { cwd: dir })
    scratch.push(dir)
    return dir
  }
  beforeEach(() => {
    project = fresh()
  })
  afterEach(() => {
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('compiles for exactly the assistants named, and for none it detects', () => {
    // Cursor's config makes Cursor a target when nothing names the targets.
    write(project, { '.cursorrules': 'mine\n' })
    const out = ok(project, 'init', '--yes', '--ides', 'claude-code,codex')
    expect(out).toContain('from --ides')
    expect(ides(project)).toEqual(['claude-code', 'codex'])
    expect(existsSync(join(project, 'CLAUDE.md'))).toBe(true)
    expect(existsSync(join(project, '.claude/agents'))).toBe(true)
    expect(existsSync(join(project, 'AGENTS.md'))).toBe(true)
    expect(existsSync(join(project, '.codex/agents'))).toBe(true)
    expect(existsSync(join(project, '.cursor'))).toBe(false)
    expect(existsSync(join(project, '.github/copilot-instructions.md'))).toBe(false)
    expect(readFileSync(join(project, '.cursorrules'), 'utf8')).toBe('mine\n')
    ok(project, 'sync', '--check')
  })

  it('takes --ides=<list>, and writes Cursor and Copilot files side by side', () => {
    ok(project, 'init', '--yes', '--ides=cursor,vscode')
    expect(ides(project)).toEqual(['cursor', 'vscode'])
    expect(readdirSync(join(project, '.cursor/rules')).length).toBeGreaterThan(0)
    expect(existsSync(join(project, '.github/copilot-instructions.md'))).toBe(true)
    expect(existsSync(join(project, 'CLAUDE.md'))).toBe(false)
    ok(project, 'sync', '--check')
  })

  it('refuses an id no adapter has, naming every valid one, and writes nothing', () => {
    write(project, { 'CLAUDE.md': '# mine\n' })
    const before = files(project)
    const r = run(project, 'init', '--yes', '--ides', 'claude-code,copilot')
    expect(r.code).toBe(1)
    expect(r.err).toContain('"copilot"')
    for (const id of VALID_IDES) expect(r.err).toContain(id)
    expect(files(project)).toEqual(before)
    expect(readFileSync(join(project, 'CLAUDE.md'), 'utf8')).toBe('# mine\n')
  })

  it('replaces the recorded set: a target left out goes, and the tree is what a fresh run writes', () => {
    write(project, { 'AGENTS.md': '# Ours\n\nKeep this.\n' })
    ok(project, 'init', '--yes', '--ides', 'claude-code,codex')
    expect(readFileSync(join(project, 'AGENTS.md'), 'utf8')).toContain('OpenCastle')

    const out = ok(project, 'init', '--yes', '--ides', 'claude-code')
    expect(out).toContain('Removing the Codex CLI files')
    expect(ides(project)).toEqual(['claude-code'])
    expect(readFileSync(join(project, 'AGENTS.md'), 'utf8')).toBe('# Ours\n\nKeep this.\n')
    expect(existsSync(join(project, '.codex/config.toml'))).toBe(false)
    expect(existsSync(join(project, '.agents/skills'))).toBe(false)
    ok(project, 'sync', '--check')

    // A teammate who runs the same command on a fresh clone gets the same files.
    const other = fresh()
    write(other, { 'AGENTS.md': '# Ours\n\nKeep this.\n' })
    ok(other, 'init', '--yes', '--ides', 'claude-code')
    expect(files(project)).toEqual(files(other))
    for (const rel of files(other)) {
      // The manifest records when each was installed, and which configs this
      // one ever created; everything compiled is the same.
      if (rel === '.opencastle/manifest.json') continue
      expect(readFileSync(join(project, rel), 'utf8'), rel).toBe(readFileSync(join(other, rel), 'utf8'))
    }
  })

  it('previews the removal under --dry-run, and removes nothing', () => {
    ok(project, 'init', '--yes', '--ides', 'claude-code,codex')
    const out = ok(project, 'init', '--yes', '--dry-run', '--ides', 'claude-code')
    expect(out).toContain('Codex CLI files')
    expect(existsSync(join(project, '.codex/agents'))).toBe(true)
    expect(ides(project)).toEqual(['claude-code', 'codex'])
  })

  it('lists every id in its help, and says it replaces the set', () => {
    const help = ok(project, 'init', '--help')
    for (const id of VALID_IDES) expect(help).toContain(id)
    expect(help).toMatch(/Replaces\s+the set the manifest records/)
  })
})

describe.skipIf(!built)("a baseline's ides", () => {
  let project: string
  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'oc-baseline-ides-'))
    execFileSync('git', ['init', '-q'], { cwd: project })
  })
  afterEach(() => rmSync(project, { recursive: true, force: true }))

  it('are the targets when the repository has none recorded, over what is detected', () => {
    write(project, { 'CLAUDE.md': '# mine\n' })
    baseline(project, ['codex', 'cursor'])
    const out = ok(project, 'init', '--yes')
    expect(out).toContain('named by @acme/base')
    expect(ides(project)).toEqual(['codex', 'cursor'])
    expect(existsSync(join(project, '.codex/agents'))).toBe(true)
    expect(existsSync(join(project, '.cursor/rules'))).toBe(true)
    expect(readFileSync(join(project, 'CLAUDE.md'), 'utf8')).toBe('# mine\n')
    ok(project, 'sync', '--check')
  })

  it('lose to the assistants the manifest already records', () => {
    ok(project, 'init', '--yes', '--ides', 'vscode')
    baseline(project, ['codex'])
    ok(project, 'init', '--yes')
    expect(ides(project)).toEqual(['vscode'])
    expect(existsSync(join(project, '.codex'))).toBe(false)
  })

  it('lose to --ides', () => {
    baseline(project, ['codex'])
    ok(project, 'init', '--yes', '--ides', 'claude-code')
    expect(ides(project)).toEqual(['claude-code'])
    expect(existsSync(join(project, 'AGENTS.md'))).toBe(false)
  })

  it('stop init, before it writes a file, when they name an id no adapter has', () => {
    baseline(project, ['codex', 'cursr'])
    const before = files(project)
    const r = run(project, 'init', '--yes')
    expect(r.code).toBe(1)
    expect(r.err).toContain('"cursr" is not an assistant id (did you mean "cursor"?)')
    expect(files(project)).toEqual(before)
  })
})
