/**
 * Which assistants `init` compiles for: `--ides`, then the manifest, then a
 * baseline's `ides`, then detection. These cover the parts that need no CLI:
 * reading the flag, reading a baseline's choice, and validating the field.
 * `init-ides.test.ts` drives the order through the built CLI.
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { parseIdesFlag, baselineTargets, targetsFromBaselines } from './targets.js'
import { resolveSources } from './layers.js'
import { VALID_IDES } from './adapters/index.js'
import { pluginSchemaUrl } from './agent-plugin.js'

const pkgRoot = resolve(import.meta.dirname, '..', '..')

function write(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const abs = join(root, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, text)
  }
}

/** A baseline installed where npm would put it, its layer at the package root. */
function baseline(project: string, name: string, config: Record<string, unknown>): void {
  write(project, {
    [`node_modules/${name}/package.json`]: JSON.stringify({ name, version: '1.0.0', opencastle: { baseline: '.' } }),
    [`node_modules/${name}/config.json`]: JSON.stringify(config),
  })
}

describe('--ides', () => {
  it('is absent unless given', () => {
    expect(parseIdesFlag(['--yes'])).toBeNull()
  })

  it('keeps the order given, each id once, and joins a repeated flag', () => {
    expect(parseIdesFlag(['--ides', 'codex, claude-code,codex', '--yes'])).toEqual({ ides: ['codex', 'claude-code'] })
    expect(parseIdesFlag(['--ides', 'cursor', '--ides', 'vscode'])).toEqual({ ides: ['cursor', 'vscode'] })
  })

  it('refuses an id no adapter has, suggests the near one, and lists them all', () => {
    const r = parseIdesFlag(['--ides', 'claude-code,cursr'])
    expect(r).toHaveProperty('error')
    const error = (r as { error: string }).error
    expect(error).toContain('"cursr"')
    expect(error).toContain('did you mean "cursor"?')
    for (const id of VALID_IDES) expect(error).toContain(id)
  })

  it('refuses a flag with no list, or a list with no id', () => {
    expect(parseIdesFlag(['--ides'])).toHaveProperty('error')
    expect(parseIdesFlag(['--ides', '--yes'])).toHaveProperty('error')
    expect(parseIdesFlag(['--ides', ' , '])).toHaveProperty('error')
  })

  it('stops reading at --', () => {
    expect(parseIdesFlag(['--', '--ides', 'codex'])).toBeNull()
  })
})

describe("a baseline's ides", () => {
  let project: string
  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'oc-targets-'))
  })
  afterEach(() => rmSync(project, { recursive: true, force: true }))

  it('come from the highest baseline that names any', () => {
    baseline(project, '@acme/org', { ides: ['vscode'] })
    baseline(project, '@acme/team', { extends: ['@acme/org'], ides: ['codex', 'cursor', 'codex'] })
    baseline(project, '@acme/none', {})
    write(project, { '.opencastle/config.json': JSON.stringify({ extends: ['@acme/team', '@acme/none'] }) })
    expect(targetsFromBaselines(pkgRoot, project)).toEqual({
      ides: ['codex', 'cursor'],
      by: '@acme/team',
      where: '@acme/team/config.json',
    })
  })

  it('are read from dev.opencastle/config.json in a baseline that is an Agent Plugin', () => {
    write(project, {
      'node_modules/@acme/plugin/package.json': JSON.stringify({ name: '@acme/plugin', version: '1.0.0', opencastle: { baseline: '.' } }),
      'node_modules/@acme/plugin/plugin.json': JSON.stringify({ $schema: pluginSchemaUrl(), name: 'acme.plugin', version: '1.0.0' }),
      'node_modules/@acme/plugin/dev.opencastle/config.json': JSON.stringify({ ides: ['antigravity'] }),
      '.opencastle/config.json': JSON.stringify({ extends: ['@acme/plugin'] }),
    })
    expect(targetsFromBaselines(pkgRoot, project)?.ides).toEqual(['antigravity'])
  })

  it('are none without a config, and none from the project layer', () => {
    expect(targetsFromBaselines(pkgRoot, project)).toBeNull()
    write(project, { '.opencastle/config.json': JSON.stringify({ ides: ['codex'] }) })
    const r = resolveSources({ pkgRoot, projectRoot: project })
    expect(baselineTargets(r.layers)).toBeNull()
    // Said, not silently ignored: the manifest is the repository's answer.
    expect(r.issues).toContainEqual(expect.objectContaining({
      level: 'warning',
      where: '.opencastle/config.json',
      message: expect.stringContaining('"ides" is read only from a baseline'),
      fix: expect.stringContaining('npx opencastle init --ides codex'),
    }))
    expect(r.issues.filter((i) => i.level === 'error')).toEqual([])
  })

  it('must be ids an adapter has, and at least one', () => {
    baseline(project, '@acme/typo', { ides: ['claude-code', 'cursr'] })
    baseline(project, '@acme/empty', { ides: [] })
    write(project, { '.opencastle/config.json': JSON.stringify({ extends: ['@acme/typo', '@acme/empty'] }) })
    const errors = resolveSources({ pkgRoot, projectRoot: project }).issues.filter((i) => i.level === 'error')
    expect(errors).toContainEqual(expect.objectContaining({
      where: '@acme/typo/config.json',
      message: expect.stringMatching(/ides\.1: "cursr" is not an assistant id \(did you mean "cursor"\?\); the ids are vscode, cursor/),
    }))
    expect(errors).toContainEqual(expect.objectContaining({
      where: '@acme/empty/config.json',
      message: expect.stringContaining('names no assistant'),
    }))
  })

  it('are published in the JSON schema with exactly the adapters\' ids', () => {
    const schema = JSON.parse(readFileSync(join(pkgRoot, 'website', 'public', 'schema', 'config.json'), 'utf8'))
    expect([...schema.properties.ides.items.enum].sort()).toEqual([...VALID_IDES].sort())
  })
})
