/**
 * An MCP server under an integration's name is not OpenCastle's because of its
 * name.
 *
 * `Sentry`, `Linear`, `chrome-devtools` are the keys each server's own README
 * suggests, and `sync` used to delete any entry under one of them the moment
 * the stack did not include that integration — a teammate's self-hosted URL,
 * args and env gone from a committed file, with a message blaming the stack.
 * `remove` did the same. Only an entry the last compile gave the project (the
 * lock says which) that still reads as a release wrote it is ours to take out.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawnSync, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { rebuildMcpConfig, willKeepSomethingAfterStrip, isGeneratedEntry, isOurEntry } from './mcp.js'
import { auditMcpConfig } from './mcp-audit.js'
import type { StackConfig } from './types.js'

/** A teammate's own Sentry: self-hosted, its own args and env. */
const theirSentry = {
  command: 'npx',
  args: ['@sentry/mcp-server@0.42.0', '--host', 'sentry.acme.example'],
  env: { SENTRY_ACCESS_TOKEN: '${SENTRY_ACCESS_TOKEN}', SENTRY_HOST: 'sentry.acme.example' },
}
/** Sentry exactly as OpenCastle writes it into `.mcp.json`. */
const ourSentry = { command: 'npx', args: ['@sentry/mcp-server@0.42.0'], env: { SENTRY_ACCESS_TOKEN: '${SENTRY_ACCESS_TOKEN}' } }
/** chrome-devtools as its upstream README gives it — to the byte, an earlier OpenCastle default. */
const readmeChrome = { command: 'npx', args: ['-y', 'chrome-devtools-mcp@latest'] }

describe('whose entry it is', () => {
  it('is ours only while it reads as a release wrote it', () => {
    expect(isGeneratedEntry('Sentry', ourSentry, 'claude-code')).toBe(true)
    expect(isGeneratedEntry('Sentry', theirSentry, 'claude-code')).toBe(false)
    expect(isGeneratedEntry('Mine', { command: 'node' }, 'claude-code')).toBe(false)
  })

  it('is not ours if the stack never gave it to the project, however it reads', () => {
    expect(isGeneratedEntry('chrome-devtools', readmeChrome, 'claude-code')).toBe(true)
    expect(isOurEntry('chrome-devtools', readmeChrome, 'claude-code', new Set(['Sentry']))).toBe(false)
    expect(isOurEntry('chrome-devtools', readmeChrome, 'claude-code', new Set(['chrome-devtools']))).toBe(true)
    // An install from before the lock: the shape alone decides.
    expect(isOurEntry('chrome-devtools', readmeChrome, 'claude-code', null)).toBe(true)
  })
})

describe('sync, when the stack does not include the integration', () => {
  let root: string
  const stack: StackConfig = { ides: ['claude-code'], techTools: [], teamTools: [] }
  const write = (servers: Record<string, unknown>): void =>
    writeFileSync(join(root, '.mcp.json'), JSON.stringify({ mcpServers: servers }, null, 2) + '\n')
  const servers = (): Record<string, unknown> => JSON.parse(readFileSync(join(root, '.mcp.json'), 'utf8')).mcpServers

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'mcp-ownership-')))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('keeps a server someone wrote under its name, and removes the one we wrote', async () => {
    write({ Sentry: theirSentry, Linear: { type: 'http', url: 'https://mcp.linear.app/mcp' } })
    const { removed } = await rebuildMcpConfig(root, 'claude-code', stack, undefined, undefined, new Set(['Sentry', 'Linear']))
    expect(removed).toEqual(['Linear'])
    expect(servers()).toEqual({ Sentry: theirSentry })
  })

  it('keeps an exact copy of our default that the stack never gave the project', async () => {
    write({ 'chrome-devtools': readmeChrome })
    const { removed } = await rebuildMcpConfig(root, 'claude-code', stack, undefined, undefined, new Set())
    expect(removed).toEqual([])
    expect(servers()).toEqual({ 'chrome-devtools': readmeChrome })
  })

  it('keeps the VS Code input a kept server still reads', async () => {
    const theirs = { type: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer ${input:github_token}' } }
    const inputs = [{ id: 'github_token', type: 'promptString', description: 'GitHub token', password: true }]
    mkdirSync(join(root, '.vscode'))
    writeFileSync(join(root, '.vscode/mcp.json'), JSON.stringify({ servers: { GitHub: theirs }, inputs }, null, 2) + '\n')
    const vscode: StackConfig = { ides: ['vscode'], techTools: [], teamTools: [] }
    await rebuildMcpConfig(root, 'vscode', vscode, undefined, undefined, new Set(['GitHub']))
    const after = JSON.parse(readFileSync(join(root, '.vscode/mcp.json'), 'utf8'))
    expect(after.servers.GitHub).toEqual(theirs)
    expect(after.inputs).toEqual(inputs)
  })

  it('is what the audit says sync does: nothing for theirs, removal for ours', () => {
    const given = new Set(['Sentry', 'Linear'])
    const audit = auditMcpConfig(
      { mcpServers: { Sentry: theirSentry, Linear: { type: 'http', url: 'https://mcp.linear.app/mcp' } } },
      'claude-code',
      new Set(),
      undefined,
      given,
    )
    expect(audit.removed).toEqual(['Linear'])
    // Theirs, so the remedy for anything wrong with it is theirs too.
    expect(audit.findings.every((f) => f.server !== 'Sentry' || (f.sync === 'keeps' && !f.plugin))).toBe(true)
  })
})

describe('remove', () => {
  it('takes out the servers we wrote and leaves theirs', () => {
    const parsed: Record<string, unknown> = { mcpServers: { Sentry: theirSentry, 'chrome-devtools': readmeChrome, Linear: { type: 'http', url: 'https://mcp.linear.app/mcp' } } }
    const keeps = willKeepSomethingAfterStrip(parsed, 'claude-code', [], [], new Set(['Linear']))
    expect(keeps).toBe(true)
    expect(parsed).toEqual({ mcpServers: { Sentry: theirSentry, 'chrome-devtools': readmeChrome } })
  })
})

const repoRoot = resolve(import.meta.dirname, '..', '..')
const cli = join(repoRoot, 'bin', 'cli.mjs')
const cliBuilt = existsSync(join(repoRoot, 'dist', 'cli', 'init.js'))

describe.skipIf(!cliBuilt)('a teammate’s own Sentry server, through sync and remove', () => {
  let projectRoot: string
  const run = (...args: string[]): { status: number | null; out: string } => {
    const r = spawnSync('node', [cli, ...args], { cwd: projectRoot, encoding: 'utf8', input: '' })
    return { status: r.status, out: `${r.stdout}${r.stderr}` }
  }
  const servers = (): Record<string, unknown> => JSON.parse(readFileSync(join(projectRoot, '.mcp.json'), 'utf8')).mcpServers

  beforeEach(() => {
    projectRoot = mkdtempSync(join(tmpdir(), 'oc-mcp-ownership-'))
    execFileSync('git', ['init', '-q'], { cwd: projectRoot })
    writeFileSync(join(projectRoot, 'package.json'), JSON.stringify({ name: 'demo' }))
    mkdirSync(join(projectRoot, '.claude'))
    execFileSync('node', [cli, 'init', '--yes'], { cwd: projectRoot, stdio: 'ignore' })
  })
  afterEach(() => rmSync(projectRoot, { recursive: true, force: true }))

  it('keeps it through sync --yes and remove --all, and the check stays clean', () => {
    const config = JSON.parse(readFileSync(join(projectRoot, '.mcp.json'), 'utf8'))
    config.mcpServers.Sentry = theirSentry
    writeFileSync(join(projectRoot, '.mcp.json'), JSON.stringify(config, null, 2) + '\n')

    const sync = run('sync', '--yes')
    expect(sync.status).toBe(0)
    expect(sync.out).not.toContain('Sentry')
    expect(servers().Sentry).toEqual(theirSentry)
    expect(run('sync', '--check').status).toBe(0)

    expect(run('remove', '--all', '--yes').status).toBe(0)
    expect(servers()).toEqual({ Sentry: theirSentry })
  })

  it('still removes the server we wrote when the stack drops it, and not theirs beside it', () => {
    const config = JSON.parse(readFileSync(join(projectRoot, '.mcp.json'), 'utf8'))
    expect(Object.keys(config.mcpServers)).toContain('chrome-devtools')
    config.mcpServers.Sentry = theirSentry
    writeFileSync(join(projectRoot, '.mcp.json'), JSON.stringify(config, null, 2) + '\n')
    const manifestPath = join(projectRoot, '.opencastle/manifest.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    manifest.stack.techTools = manifest.stack.techTools.filter((t: string) => t !== 'chrome-devtools')
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')

    const sync = run('sync', '--yes')
    expect(sync.status).toBe(0)
    expect(sync.out).toContain("Removed 1 MCP server(s) this project's stack no longer includes: chrome-devtools")
    expect(Object.keys(servers())).toEqual(['Sentry'])

    // Added after, from its README: the stack does not give it to the project.
    writeFileSync(join(projectRoot, '.mcp.json'), JSON.stringify({ mcpServers: { ...servers(), 'chrome-devtools': readmeChrome } }, null, 2) + '\n')
    expect(run('sync', '--yes').status).toBe(0)
    expect(servers()['chrome-devtools']).toEqual(readmeChrome)
    expect(run('sync', '--check').status).toBe(0)
  })
})
