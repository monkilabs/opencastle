/**
 * How a drop describes itself, and what stops one before it starts. The
 * removal itself runs through the built CLI in init-ides.test.ts.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, afterEach } from 'vitest'
import { checkDrop, describeDrop, keptFiles, noDrop, type DropPlan } from './drop-targets.js'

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
})
