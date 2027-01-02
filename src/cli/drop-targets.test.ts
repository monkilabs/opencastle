/**
 * How a drop describes itself, and what stops one before it starts. The
 * removal itself runs through the built CLI in init-ides.test.ts.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, afterEach } from 'vitest'
import { checkDrop, describeDrop, keptFiles, noDrop, offLimits, outsideProject, type DropPlan } from './drop-targets.js'

const plan = (over: Partial<DropPlan>): DropPlan => ({ ...noDrop(), ides: ['cursor'], ...over })

describe('a drop, described', () => {
  it('says why each kept file stays, and that a copy went to the team', () => {
    const kept = keptFiles(
      plan({ keep: ['.cursor/rules/mine.mdc', '.agents/skills/x/SKILL.md'], edited: ['.cursor/rules/ours.mdc'] }),
      new Map([['.agents/skills/x', '.opencastle/skills/x/']]),
    )
    expect(kept).toEqual([
      { path: '.agents/skills/x/SKILL.md', why: 'not written by OpenCastle; copied to .opencastle/skills/x/ for every assistant' },
      { path: '.cursor/rules/mine.mdc', why: 'not written by OpenCastle' },
      { path: '.cursor/rules/ours.mdc', why: 'differs from what OpenCastle generated' },
    ])
  })

  it('names files it cannot place as unknown when the previous sources do not compile, and removes none of them', () => {
    const lines = describeDrop(
      plan({ unknown: ['.cursor/rules/a.mdc'], unresolved: '.opencastle/config.json: unknown setting "x"' }),
      '--ides no longer names it',
      new Map(),
      false,
    ).join('\n')
    expect(lines).toContain('do not compile (.opencastle/config.json: unknown setting "x")')
    expect(lines).toContain('removes none of them')
    expect(lines).toContain(".cursor/rules/a.mdc (not known to be OpenCastle's)")
    expect(lines).not.toContain('not written by OpenCastle')
  })

  it('counts by folder, lists each file in full, and says when another release compiled the project', () => {
    const p = plan({
      folders: ['.cursor/rules/'],
      remove: ['.cursor/rules/a.mdc', '.cursor/rules/b.mdc'],
      edited: ['.cursor/rules/c.mdc'],
      compiledBy: '1.2.0',
    })
    const short = describeDrop(p, 'why', new Map(), false).join('\n')
    expect(short).toContain('.cursor/rules/: 2 files')
    expect(short).toContain('OpenCastle 1.2.0 compiled this project')
    const full = describeDrop(p, 'why', new Map(), true).join('\n')
    expect(full).toContain('- .cursor/rules/a.mdc')
    expect(full).toContain('- .cursor/rules/b.mdc')
  })
})

describe('checkDrop', () => {
  let dir: string
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('stops a drop that would meet a folder where it expects a file', () => {
    dir = mkdtempSync(join(tmpdir(), 'oc-drop-'))
    mkdirSync(join(dir, '.cursor', 'rules', 'a.mdc'), { recursive: true })
    writeFileSync(join(dir, '.cursor', 'rules', 'b.mdc'), 'b\n')
    expect(checkDrop(dir, plan({ remove: ['.cursor/rules/a.mdc', '.cursor/rules/b.mdc', '.cursor/rules/gone.mdc'] }))).toEqual([
      '.cursor/rules/a.mdc is a folder where a file was expected',
    ])
  })

  it('stops a plan that names a path outside the project, whoever made it', () => {
    dir = mkdtempSync(join(tmpdir(), 'oc-drop-'))
    expect(checkDrop(dir, plan({ remove: ['/etc/hosts'], blocks: ['../AGENTS.md'] }))).toEqual([
      '/etc/hosts: not a path inside the project',
      '../AGENTS.md: not a path inside the project',
    ])
  })

  it('stops a plan whose folders to prune lead outside the project', () => {
    dir = mkdtempSync(join(tmpdir(), 'oc-drop-'))
    expect(checkDrop(dir, plan({ folders: ['../elsewhere/'], legacy: ['/tmp/skills/'] }))).toEqual([
      '../elsewhere/: not a path inside the project',
      '/tmp/skills/: not a path inside the project',
    ])
  })
})

describe('offLimits', () => {
  let dir: string
  let away = ''
  afterEach(() => {
    for (const d of [dir, away]) if (d) rmSync(d, { recursive: true, force: true })
    away = ''
  })

  it('lets a drop touch a path in the project, there or not yet', () => {
    // The temp folder is reached through a link on macOS (/var is one): the
    // project's own path is not held against it.
    dir = mkdtempSync(join(tmpdir(), 'oc-drop-'))
    writeFileSync(join(dir, 'AGENTS.md'), 'a\n')
    expect(offLimits(dir, 'AGENTS.md', true)).toBeNull()
    expect(offLimits(dir, '.cursor/rules/', false)).toBeNull()
    expect(offLimits(dir, '.cursor/rules/x.mdc', true)).toBeNull()
  })

  it('refuses an absolute path and one with ..', () => {
    dir = mkdtempSync(join(tmpdir(), 'oc-drop-'))
    expect(offLimits(dir, '/etc/hosts', false)).toBe('not a path inside the project')
    expect(offLimits(dir, '../x/AGENTS.md', true)).toBe('not a path inside the project')
    expect(offLimits(dir, '.codex/../../x/', false)).toBe('not a path inside the project')
  })

  it('refuses the project folder itself, however it is written', () => {
    dir = mkdtempSync(join(tmpdir(), 'oc-drop-'))
    for (const rel of ['', '.', './', '/', '//', '\\', './.']) {
      for (const through of [false, true]) expect(offLimits(dir, rel, through), JSON.stringify(rel)).toBe('not a path inside the project')
      expect(outsideProject(dir, rel), JSON.stringify(rel)).toBe('not a path inside the project')
    }
  })

  it('refuses a path a manifest written on Windows calls absolute, on any host', () => {
    dir = mkdtempSync(join(tmpdir(), 'oc-drop-'))
    for (const rel of ['C:\\Users\\x\\AGENTS.md', 'C:/x/', 'C:x', '\\\\server\\share\\x', '\\x']) {
      expect(offLimits(dir, rel, false), rel).toBe('not a path inside the project')
    }
  })

  it.skipIf(process.platform === 'win32')('refuses a path through a link, out of the project or inside it, and a link that leads nowhere', () => {
    dir = mkdtempSync(join(tmpdir(), 'oc-drop-'))
    away = mkdtempSync(join(tmpdir(), 'oc-away-'))
    mkdirSync(join(dir, '.claude'))
    writeFileSync(join(dir, 'AGENTS.md'), 'a\n')
    symlinkSync(away, join(dir, '.codex'))
    symlinkSync('.claude', join(dir, '.cursor'))
    symlinkSync('AGENTS.md', join(dir, 'CLAUDE.md'))
    symlinkSync('nowhere.md', join(dir, 'GEMINI.md'))

    expect(offLimits(dir, '.codex/agents/', false)).toMatch(/^leads outside the project, to .*oc-away-[^/]+\/agents$/)
    expect(offLimits(dir, '.cursor/rules/x.mdc', false)).toBe('goes through a link, to .claude/rules/x.mdc')
    // Rewritten in place, a root file that is a link is another file.
    expect(offLimits(dir, 'CLAUDE.md', true)).toBe('goes through a link, to AGENTS.md')
    expect(offLimits(dir, 'GEMINI.md', true)).toBe('a link that leads nowhere')
    // Unlinked, a link is only itself: the folder it sits in is what counts.
    expect(offLimits(dir, 'CLAUDE.md', false)).toBeNull()
    expect(offLimits(dir, '.codex', false)).toBeNull()

    // With no assistant kept, a link that stays inside the project is followed.
    expect(outsideProject(dir, 'CLAUDE.md')).toBeNull()
    expect(outsideProject(dir, '.cursor/mcp.json')).toBeNull()
    expect(outsideProject(dir, '.codex/config.toml')).toMatch(/^leads outside the project, to /)
    expect(outsideProject(dir, 'GEMINI.md')).toBe('a link that leads nowhere')
    // A link in the folder outside that leads back in is still deleted there.
    symlinkSync(join(dir, '.claude'), join(away, 'agents'))
    expect(outsideProject(dir, '.codex/agents/')).toMatch(/^leads outside the project, to .*oc-away-[^/]+\/agents$/)
    expect(outsideProject(dir, '../x/AGENTS.md')).toBe('not a path inside the project')
  })
})
