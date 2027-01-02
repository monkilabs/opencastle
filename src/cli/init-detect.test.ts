/**
 * Tests for the detected init flow.
 *
 * The default flow replaced an IDE picker plus nine multiselect screens with
 * detection and a single confirmation, so these cases cover what it infers:
 * which assistants become compile targets, and which integrations come from the
 * repository rather than from a question.
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { detectSelection } from './init.js'
import { detectAssistantConfigs, detectRepoInfo } from './detect.js'

describe('assistant config detection', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'init-detect-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('finds nothing in an empty project', () => {
    expect(detectAssistantConfigs(dir)).toEqual([])
  })

  it('detects Claude Code from CLAUDE.md', () => {
    writeFileSync(join(dir, 'CLAUDE.md'), '# Project\n')
    const found = detectAssistantConfigs(dir)
    expect(found).toHaveLength(1)
    expect(found[0].ide).toBe('claude-code')
    expect(found[0].paths).toEqual(['CLAUDE.md'])
  })

  it('collapses several files for one assistant into a single entry', () => {
    writeFileSync(join(dir, 'CLAUDE.md'), '# Project\n')
    mkdirSync(join(dir, '.claude'), { recursive: true })
    const found = detectAssistantConfigs(dir)
    expect(found).toHaveLength(1)
    expect(found[0].paths).toEqual(['CLAUDE.md', '.claude'])
  })

  it('detects several assistants at once', () => {
    writeFileSync(join(dir, 'CLAUDE.md'), '# Project\n')
    writeFileSync(join(dir, '.cursorrules'), 'rules\n')
    writeFileSync(join(dir, 'GEMINI.md'), '# Project\n')

    const ides = detectAssistantConfigs(dir).map((a) => a.ide)
    expect(ides).toContain('claude-code')
    expect(ides).toContain('cursor')
    expect(ides).toContain('antigravity')
  })

  it('detects Copilot from its nested instructions file', () => {
    mkdirSync(join(dir, '.github'), { recursive: true })
    writeFileSync(join(dir, '.github', 'copilot-instructions.md'), '# rules\n')
    expect(detectAssistantConfigs(dir).map((a) => a.ide)).toEqual(['vscode'])
  })
})

describe('detected selection', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'init-sel-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('makes every already-configured assistant a compile target', async () => {
    writeFileSync(join(dir, 'CLAUDE.md'), '# Project\n')
    writeFileSync(join(dir, '.cursorrules'), 'rules\n')
    writeFileSync(join(dir, 'package.json'), '{"name":"x"}')

    const repoInfo = await detectRepoInfo(dir)
    const selection = detectSelection(dir, repoInfo)

    expect(selection.ides).toContain('claude-code')
    expect(selection.ides).toContain('cursor')
  })

  it('never repeats an ide', async () => {
    writeFileSync(join(dir, 'CLAUDE.md'), '# Project\n')
    mkdirSync(join(dir, '.claude'), { recursive: true })
    writeFileSync(join(dir, 'package.json'), '{"name":"x"}')

    const repoInfo = await detectRepoInfo(dir)
    const selection = detectSelection(dir, repoInfo)

    expect(selection.ides).toEqual([...new Set(selection.ides)])
  })

  it('falls back to a single target when no assistant config exists', async () => {
    writeFileSync(join(dir, 'package.json'), '{"name":"x"}')
    const repoInfo = await detectRepoInfo(dir)
    const selection = detectSelection(dir, repoInfo)
    expect(selection.ides).toHaveLength(1)
  })

  it('picks up integrations from dependencies without asking', async () => {
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        name: 'x',
        dependencies: { next: '^15.0.0', '@supabase/supabase-js': '^2.0.0' },
        devDependencies: { vitest: '^2.0.0' },
      }),
    )

    const repoInfo = await detectRepoInfo(dir)
    const selection = detectSelection(dir, repoInfo)

    expect(selection.techTools).toContain('nextjs')
    expect(selection.techTools).toContain('supabase')
    expect(selection.techTools).toContain('vitest')
  })

  it('picks up Sosie from its sosie.yml, and leaves the database to what the project uses', async () => {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', dependencies: { 'drizzle-orm': '^0.45.0' } }))
    writeFileSync(join(dir, 'sosie.yml'), 'sources:\n  app:\n    upstream: ${APP_URL}\n')

    const repoInfo = await detectRepoInfo(dir)

    expect(repoInfo.databases).toEqual(['drizzle'])
    expect(detectSelection(dir, repoInfo).techTools).toEqual(expect.arrayContaining(['sosie', 'drizzle']))
  })

  it('does not invent integrations that are not in the project', async () => {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', dependencies: {} }))
    const repoInfo = await detectRepoInfo(dir)
    const selection = detectSelection(dir, repoInfo)

    expect(selection.techTools).not.toContain('supabase')
    expect(selection.techTools).not.toContain('sanity')
    expect(selection.techTools).not.toContain('stripe')
    expect(selection.techTools).not.toContain('sosie')
  })

  it('keeps tech and team integrations in their own buckets', async () => {
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'x', dependencies: { next: '^15.0.0' } }),
    )
    const repoInfo = await detectRepoInfo(dir)
    const selection = detectSelection(dir, repoInfo)

    // Team tools are services, never npm dependencies, so a package.json-only
    // project should produce no team selections.
    expect(selection.teamTools).toEqual([])
    expect(selection.techTools.length).toBeGreaterThan(0)
  })

  it.each([
    ['github', 'https://github.com/acme/web.git'],
    ['gitlab', 'git@gitlab.com:acme/web.git'],
  ])('selects %s when the repository is hosted there', async (host, url) => {
    mkdirSync(join(dir, '.git'))
    writeFileSync(join(dir, '.git', 'config'), `[remote "origin"]\n\turl = ${url}\n`)
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x' }))

    const selection = detectSelection(dir, await detectRepoInfo(dir))

    expect(selection.teamTools).toEqual([host])
    expect(selection.techTools).not.toContain(host)
  })

  it('selects neither code host for a repository with no sign of one', async () => {
    mkdirSync(join(dir, '.git'))
    writeFileSync(join(dir, '.git', 'config'), '[core]\n\tbare = false\n')
    const selection = detectSelection(dir, await detectRepoInfo(dir))
    expect(selection.teamTools).not.toContain('github')
    expect(selection.teamTools).not.toContain('gitlab')
  })
})

/**
 * AGENTS.md is a convention several tools read, so on its own it says only
 * "some assistant". The table said as much in a comment while the loop treated
 * it like any other signal, so a repo using CLAUDE.md plus AGENTS.md was told it
 * used Codex CLI, and `init --yes` compiled a `.codex/` tree nobody asked for.
 */
describe('AGENTS.md only counts when nothing more specific matched', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'agents-md-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('identifies Codex when AGENTS.md is the only signal', () => {
    writeFileSync(join(dir, 'AGENTS.md'), '# Rules\n')
    expect(detectAssistantConfigs(dir).map((a) => a.ide)).toEqual(['codex'])
  })

  it('does not add Codex to a project that also has CLAUDE.md', () => {
    writeFileSync(join(dir, 'CLAUDE.md'), '# Rules\n')
    writeFileSync(join(dir, 'AGENTS.md'), '# Rules\n')
    expect(detectAssistantConfigs(dir).map((a) => a.ide)).toEqual(['claude-code'])
  })

  it('still identifies Codex from its own directory alongside others', () => {
    writeFileSync(join(dir, 'CLAUDE.md'), '# Rules\n')
    mkdirSync(join(dir, '.codex'), { recursive: true })
    expect(detectAssistantConfigs(dir).map((a) => a.ide).sort()).toEqual(['claude-code', 'codex'])
  })
})
