/**
 * `opencastle sync` on an install that still has its own files in the folder a
 * release before `.opencastle/` kept them in, through the built CLI.
 *
 * It moves them, and it was the one part of `sync` no test ran: it emptied
 * folders in projects OpenCastle was never set up in, and it deleted a file it
 * had not copied because another had its name.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'

const pkgRoot = resolve(import.meta.dirname, '..', '..')
const cli = join(pkgRoot, 'bin', 'cli.mjs')
const built = existsSync(join(pkgRoot, 'dist', 'cli', 'update.js'))

describe.skipIf(!built)('moving old customizations into .opencastle/', () => {
  let root: string
  let dir: string

  const write = (files: Record<string, string>): void => {
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true })
      writeFileSync(join(dir, rel), text)
    }
  }
  const read = (rel: string): string => readFileSync(join(dir, rel), 'utf8')
  const run = (...args: string[]): { status: number | null; out: string } => {
    const r = spawnSync('node', [cli, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, HOME: root } })
    // eslint-disable-next-line no-control-regex
    return { status: r.status, out: `${r.stdout}${r.stderr}`.replace(/\x1b\[[0-9;]*m/g, '') }
  }
  const tree = (rel = ''): Record<string, string> =>
    Object.assign(
      {},
      ...readdirSync(join(dir, rel), { withFileTypes: true }).map((e) => {
        const path = join(rel, e.name)
        return e.isDirectory() ? { [`${path}/`]: '', ...tree(path) } : { [path]: read(path) }
      }),
    ) as Record<string, string>

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'oc-old-custom-'))
    dir = join(root, 'app')
    mkdirSync(dir)
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const install = (): void => {
    write({ 'CLAUDE.md': '# App\n' })
    expect(run('init', '--yes').status).toBe(0)
  }

  it('changes nothing in a folder OpenCastle is not set up in', () => {
    write({ '.claude/customizations/notes.md': 'MINE\n', '.github/customizations/empty/.gitkeep': '' })
    const before = tree()
    const sync = run('sync', '--yes')
    expect(sync.status).toBe(1)
    expect(tree()).toEqual(before)
  })

  it('changes nothing when a newer release compiled the project', () => {
    install()
    write({ '.claude/customizations/notes.md': 'MINE\n' })
    const manifest = JSON.parse(read('.opencastle/manifest.json')) as Record<string, unknown>
    write({ '.opencastle/manifest.json': JSON.stringify({ ...manifest, version: '999.0.0' }) })
    const before = tree()
    expect(run('sync', '--yes').status).toBe(1)
    expect(tree()).toEqual(before)
  })

  it('moves every old folder, and leaves none behind', () => {
    install()
    write({
      '.github/customizations/project/one.md': 'ONE\n',
      '.cursor/rules/customizations/two.md': 'TWO\n',
      '.claude/customizations/project/deep/three.md': 'THREE\n',
      '.opencode/customizations/four.md': 'FOUR\n',
    })
    const sync = run('sync', '--yes')
    expect(sync.status, sync.out).toBe(0)
    expect(sync.out).toContain('Migrated customizations to .opencastle/')
    expect(sync.out).not.toContain('Not moved')
    expect([read('.opencastle/project/one.md'), read('.opencastle/two.md'), read('.opencastle/project/deep/three.md'), read('.opencastle/four.md')]).toEqual(['ONE\n', 'TWO\n', 'THREE\n', 'FOUR\n'])
    for (const old of ['.github', '.cursor/rules', '.claude', '.opencode']) expect(existsSync(join(dir, old, 'customizations')), old).toBe(false)
  })

  it('finds them from the old flat manifest too', () => {
    install()
    write({ '.opencastle.json': read('.opencastle/manifest.json'), '.github/customizations/one.md': 'ONE\n' })
    rmSync(join(dir, '.opencastle', 'manifest.json'))
    const sync = run('sync', '--yes')
    expect(sync.status, sync.out).toBe(0)
    expect(read('.opencastle/one.md')).toBe('ONE\n')
    expect(existsSync(join(dir, '.opencastle.json'))).toBe(false)
  })

  it('keeps and names a file whose place another one has, and only that', () => {
    install()
    write({
      '.opencastle/project/decisions.md': 'THE TEAM’S\n',
      '.opencastle/same.md': 'SAME\n',
      '.opencastle/folder': 'a file\n',
      '.github/customizations/project/decisions.md': 'MINE\n',
      '.github/customizations/same.md': 'SAME\n',
      '.github/customizations/folder/inner.md': 'INNER\n',
      '.github/customizations/new.md': 'NEW\n',
      // The earlier folder's is moved, so this one has nowhere to go.
      '.claude/customizations/new.md': 'ANOTHER\n',
    })
    const sync = run('sync', '--yes')
    expect(sync.status, sync.out).toBe(0)
    expect(read('.opencastle/project/decisions.md')).toBe('THE TEAM’S\n')
    expect(read('.opencastle/new.md')).toBe('NEW\n')
    expect(tree('.github/customizations')).toEqual({
      '.github/customizations/project/': '',
      '.github/customizations/project/decisions.md': 'MINE\n',
      '.github/customizations/folder/': '',
      '.github/customizations/folder/inner.md': 'INNER\n',
    })
    expect(read('.claude/customizations/new.md')).toBe('ANOTHER\n')
    const named = sync.out.slice(sync.out.indexOf('Not moved to .opencastle/'))
    for (const rel of ['.github/customizations/project/decisions.md', '.github/customizations/folder', '.claude/customizations/new.md']) expect(named).toContain(`      ${rel}\n`)
    expect(named).not.toContain('same.md')

    // A moved file deleted since stays deleted.
    rmSync(join(dir, '.opencastle', 'new.md'))
    rmSync(join(dir, '.claude', 'customizations'), { recursive: true })
    expect(run('sync', '--yes').status).toBe(0)
    expect(existsSync(join(dir, '.opencastle', 'new.md'))).toBe(false)
    expect(read('.github/customizations/project/decisions.md')).toBe('MINE\n')
  })

  it.skipIf(process.platform === 'win32')('never deletes a file it finds in both places because they are one', () => {
    install()
    write({ '.opencastle/project/decisions.md': 'THE ONLY COPY\n', '.github/customizations/other.md': 'OTHER\n', '.github/customizations/skills/mine.md': 'MINE\n' })
    symlinkSync('../.opencastle', join(dir, '.claude', 'customizations'))
    mkdirSync(join(dir, '.opencastle', 'skills'), { recursive: true })
    rmSync(join(dir, '.opencastle', 'skills'), { recursive: true })
    symlinkSync('../.github/customizations/skills', join(dir, '.opencastle', 'skills'))

    const sync = run('sync', '--yes')
    expect(read('.opencastle/project/decisions.md')).toBe('THE ONLY COPY\n')
    expect(read('.github/customizations/skills/mine.md')).toBe('MINE\n')
    expect(read('.opencastle/other.md')).toBe('OTHER\n')
    expect(lstatSync(join(dir, '.claude', 'customizations')).isSymbolicLink()).toBe(true)
    expect(sync.out).toContain('Did not move .claude/customizations/ to .opencastle/: one of them goes through a link, to .opencastle')
  })

  it('--dry-run moves nothing', () => {
    install()
    write({ '.github/customizations/one.md': 'ONE\n' })
    const before = tree()
    expect(run('sync', '--dry-run').status).toBe(0)
    expect(tree()).toEqual(before)
  })
})
