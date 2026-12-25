import { describe, it, expect } from 'vitest'
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { readAgentPlugin } from './agent-plugin.js'

/**
 * OpenCastle's own Agent Plugin: a skill that teaches an assistant to use the
 * CLI. Marketplaces list it by a tag of this repository, so a fault in it
 * reaches people through a listing that a later commit does not repair.
 */
const root = resolve(import.meta.dirname, '..', '..', 'plugins', 'opencastle')

describe('the opencastle plugin', () => {
  it('is a conformant Agent Plugin with its one skill', () => {
    const report = readAgentPlugin(root)
    expect(report.errors).toEqual([])
    expect(report.warnings).toEqual([])
    expect(report.manifest?.name).toBe('opencastle')
    expect(report.skills).toEqual(['opencastle'])
  })

  // Its README tells a reviewer that nothing runs on install or at session start.
  it('holds text only: no hook, no MCP server, no script', () => {
    const files = readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name).slice(root.length + 1).replaceAll('\\', '/'))
      .sort()
    expect(files).toEqual(['README.md', 'plugin.json', 'skills/opencastle/SKILL.md'])
  })
})
