import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { routeMemory } from './memory-routes.js'

/**
 * Whatever a memory's `repository` holds, a lesson goes only to a project that
 * is a real folder beside this one.
 *
 * The field is text an agent wrote, and the folders around the projects are
 * full of places it must not reach: projects one level up and one level down,
 * links to a project, and a file. Each is reachable by some path these pieces
 * can spell.
 */
const PIECES = ['api', 'web', 'docs', 'nested', 'linked', 'outside', 'a-file', 'acme', '..', '.', '/', '//', '\\', '~', ' ', '\n', '\0', '%2e%2e', ':', '$HOME', '-', '_', 'x'.repeat(300), '["api"]', '/etc']

function lcg(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 0x100000000
  }
}

function makeName(seed: number, root: string): string {
  const rand = lcg(seed)
  // One piece alone is the shape that resolves, so it is common.
  const count = rand() < 0.3 ? 1 : 1 + Math.floor(rand() * 5)
  let name = rand() < 0.05 ? root : ''
  for (let i = 0; i < count; i++) name += PIECES[Math.floor(rand() * PIECES.length)]
  return name
}

describe('a memory’s repository is a name, whatever is in it', () => {
  let root: string
  let src: string

  const project = (dir: string): void => {
    mkdirSync(join(dir, '.opencastle'), { recursive: true })
    writeFileSync(join(dir, '.opencastle', 'manifest.json'), '{"ides":["claude-code"]}')
  }

  beforeAll(() => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'oc-routes-prop-')))
    src = join(root, 'src')
    for (const dir of ['src/web', 'src/api', 'src/docs', 'src/api/nested', 'outside', '.']) project(join(root, dir))
    symlinkSync(join(root, 'outside'), join(src, 'linked'))
    writeFileSync(join(src, 'a-file'), '')
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('reaches only the projects beside this one, never throws, and says why when it holds one back', () => {
    const reached = new Set<string>()
    const kinds = new Map<string, number>()
    for (let seed = 1; seed <= 4000; seed++) {
      const repository = makeName(seed, root)
      const route = routeMemory({ repository }, join(src, 'web'))
      kinds.set(route.kind, (kinds.get(route.kind) ?? 0) + 1)
      if (route.kind === 'there') {
        reached.add(route.root)
        expect(dirname(route.root), JSON.stringify(repository)).toBe(src)
        expect(readdirSync(src, { withFileTypes: true }).find((e) => join(src, e.name) === route.root)?.isDirectory()).toBe(true)
      }
      if (route.kind === 'held') {
        expect(route.why).not.toBe('')
        // It is printed, so nothing of the control characters may be left in it.
        // eslint-disable-next-line no-control-regex
        expect(route.repository).not.toMatch(/[\0-\x1f]/)
      }
      if (route.kind === 'here') expect(repository).toBe('web')
    }
    expect([...reached].sort()).toEqual([join(src, 'api'), join(src, 'docs')])
    expect([...kinds.keys()].sort()).toEqual(['held', 'here', 'there'])
  })
})
