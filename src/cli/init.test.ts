/**
 * Tests for the init command — validates that all IDE adapters generate
 * correct files based on stack selections (tech tools, team tools, IDEs).
 *
 * Tests the dynamic parts:
 *   - Excluded agents (no CMS → no content-engineer, no DB → no data-engineer)
 *   - Excluded skills (only selected plugin skills are installed)
 *   - Plugin skills (SKILL.md from plugin dirs)
 *   - MCP config generation per IDE format
 *   - Agent tool injection from plugin agentToolMap
 *   - Skill matrix transform (database/cms rows filled)
 *   - Gitignore block generation
 *   - Single-file root documents (CLAUDE.md, AGENTS.md)
 *   - Cursor .mdc conversion
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { existsSync } from 'node:fs'
import { parse as parseToml } from 'smol-toml'
import type { StackConfig, RepoInfo } from './types.js'
import { updateGitignore } from './gitignore.js'
import {
  getExcludedSkills,
  getExcludedAgents,
  getIncludedMcpServers,
  getRequiredMcpEnvVars,
  getAgentToolInjections,
  getCustomizationsTransform,
} from './stack-config.js'
import { ALL_PLUGIN_SKILL_NAMES } from '../orchestrator/plugins/index.js'
import { IDE_ADAPTERS } from './adapters/index.js'
import { copyDir, getOrchestratorRoot } from './copy.js'

// ── Helpers ────────────────────────────────────────────────────

/** The real package root — tests run against the actual source tree. */
const PKG_ROOT = resolve(import.meta.dirname, '../..')

/** Read a JSON file from disk. */
async function readJson<T = unknown>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T
}

/** Simulate the init.ts customizations scaffold step (copies customizations to .opencastle/). */
async function scaffoldCustomizations(pkgRoot: string, projectRoot: string, stack: StackConfig): Promise<void> {
  const custSrcDir = resolve(getOrchestratorRoot(pkgRoot), 'customizations')
  if (existsSync(custSrcDir)) {
    const custDestDir = join(projectRoot, '.opencastle')
    const custTransform = getCustomizationsTransform(stack)
    await copyDir(custSrcDir, custDestDir, { transform: custTransform })
  }
}

// ── Stack fixtures ─────────────────────────────────────────────

const STACK_EMPTY: StackConfig = {
  ides: ['vscode'],
  techTools: [],
  teamTools: [],
}

const STACK_SANITY_LINEAR: StackConfig = {
  ides: ['vscode'],
  techTools: ['sanity'],
  teamTools: ['linear'],
}

/** One remote server and one launched through npx, for the format tests. */
const STACK_SANITY_PLAYWRIGHT: StackConfig = {
  ides: ['vscode'],
  techTools: ['sanity', 'playwright'],
  teamTools: [],
}

const STACK_SUPABASE_SLACK: StackConfig = {
  ides: ['vscode'],
  techTools: ['supabase'],
  teamTools: ['slack'],
}

const STACK_TRELLO_NOTION: StackConfig = {
  ides: ['vscode'],
  techTools: [],
  teamTools: ['trello', 'notion'],
}

const STACK_FULL: StackConfig = {
  ides: ['vscode', 'cursor', 'claude-code', 'opencode', 'windsurf', 'codex', 'antigravity'],
  techTools: ['sanity', 'supabase', 'vercel'],
  teamTools: ['linear', 'slack'],
}

const EMPTY_REPO_INFO: RepoInfo = {}

// ═══════════════════════════════════════════════════════════════
// § 1  Stack Config Logic (pure functions — no filesystem)
// ═══════════════════════════════════════════════════════════════

describe('stack-config: getExcludedAgents', () => {
  it('excludes content-engineer when no CMS tool is selected', () => {
    const excluded = getExcludedAgents(STACK_EMPTY)
    expect(excluded.has('content-engineer.agent.md')).toBe(true)
    expect(excluded.has('data-engineer.agent.md')).toBe(true)
  })

  it('includes content-engineer when a CMS tool is selected', () => {
    const excluded = getExcludedAgents(STACK_SANITY_LINEAR)
    expect(excluded.has('content-engineer.agent.md')).toBe(false)
    // No DB selected → data-engineer still excluded
    expect(excluded.has('data-engineer.agent.md')).toBe(true)
  })

  it('includes data-engineer when a DB tool is selected', () => {
    const excluded = getExcludedAgents(STACK_SUPABASE_SLACK)
    expect(excluded.has('data-engineer.agent.md')).toBe(false)
    // No CMS selected → content-engineer still excluded
    expect(excluded.has('content-engineer.agent.md')).toBe(true)
  })

  it('includes both when CMS and DB are selected', () => {
    const excluded = getExcludedAgents(STACK_FULL)
    expect(excluded.has('content-engineer.agent.md')).toBe(false)
    expect(excluded.has('data-engineer.agent.md')).toBe(false)
  })
})

describe('stack-config: getExcludedSkills', () => {
  it('excludes all plugin skills when nothing is selected', () => {
    const excluded = getExcludedSkills(STACK_EMPTY)
    // Every plugin-specific skill should be excluded
    for (const skill of ALL_PLUGIN_SKILL_NAMES) {
      expect(excluded.has(skill)).toBe(true)
    }
  })

  it('includes only selected plugin skills', () => {
    const excluded = getExcludedSkills(STACK_SANITY_LINEAR)
    expect(excluded.has('sanity-cms')).toBe(false)
    expect(excluded.has('linear-task-management')).toBe(false)
    // Unselected skills should still be excluded
    expect(excluded.has('supabase-database')).toBe(true)
    expect(excluded.has('slack-notifications')).toBe(true)
    expect(excluded.has('vercel-deployment')).toBe(true)
  })

  it('includes trello and notion skills when selected', () => {
    const excluded = getExcludedSkills(STACK_TRELLO_NOTION)
    expect(excluded.has('trello-task-management')).toBe(false)
    expect(excluded.has('notion-knowledge-management')).toBe(false)
    expect(excluded.has('linear-task-management')).toBe(true)
    expect(excluded.has('slack-notifications')).toBe(true)
  })
})

describe('stack-config: getIncludedMcpServers', () => {
  it('returns empty set when nothing selected', () => {
    const servers = getIncludedMcpServers(STACK_EMPTY)
    expect(servers.size).toBe(0)
  })

  it('includes servers for selected tech and team tools', () => {
    const servers = getIncludedMcpServers(STACK_SANITY_LINEAR)
    expect(servers.has('Sanity')).toBe(true)
    expect(servers.has('Linear')).toBe(true)
    expect(servers.has('Supabase')).toBe(false)
  })

  it('auto-includes Vercel when detected in deployment', () => {
    const repoInfo: RepoInfo = { deployment: ['vercel'] }
    const servers = getIncludedMcpServers(STACK_EMPTY, repoInfo)
    expect(servers.has('Vercel')).toBe(true)
  })

  it('auto-includes NX when monorepo detected and not in stack', () => {
    const repoInfo: RepoInfo = { monorepo: 'nx' }
    const servers = getIncludedMcpServers(STACK_EMPTY, repoInfo)
    expect(servers.has('Nx')).toBe(true)
  })
})

describe('stack-config: getRequiredMcpEnvVars', () => {
  it('returns empty when no tools need env vars', () => {
    // Sanity uses OAuth (no env vars), so only Linear needs one
    const vars = getRequiredMcpEnvVars({
      ides: ['vscode'],
      techTools: ['sanity'],
      teamTools: [],
    })
    expect(vars).toHaveLength(0)
  })

  it('asks for no Linear key — Linear’s own server signs in with OAuth', () => {
    const vars = getRequiredMcpEnvVars(STACK_SANITY_LINEAR)
    expect(vars.map((v) => v.envVar)).not.toContain('LINEAR_API_KEY')
  })

  it('returns SLACK_MCP_XOXB_TOKEN when slack is selected', () => {
    const vars = getRequiredMcpEnvVars(STACK_SUPABASE_SLACK)
    expect(vars).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ envVar: 'SLACK_MCP_XOXB_TOKEN' }),
      ])
    )
  })

  it('returns trello env vars when trello is selected', () => {
    const vars = getRequiredMcpEnvVars({
      ides: ['vscode'],
      techTools: [],
      teamTools: ['trello'],
    })
    expect(vars).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ envVar: 'TRELLO_API_KEY' }),
        expect.objectContaining({ envVar: 'TRELLO_TOKEN' }),
      ])
    )
  })

  it('asks for the GitHub token only when a target cannot sign in with OAuth', () => {
    // GitHub's server completes OAuth in VS Code alone; the rest send the token.
    const github = (ides: StackConfig['ides']) =>
      getRequiredMcpEnvVars({ ides, techTools: [], teamTools: ['github'] }).map((v) => v.envVar)
    expect(github(['vscode'])).toEqual([])
    expect(github(['vscode', 'claude-code'])).toEqual(['GITHUB_PERSONAL_ACCESS_TOKEN'])
    expect(github(['cursor'])).toEqual(['GITHUB_PERSONAL_ACCESS_TOKEN'])
  })

  it('asks for no GitLab token — GitLab’s server signs in with OAuth', () => {
    expect(getRequiredMcpEnvVars({ ides: ['claude-code'], techTools: [], teamTools: ['gitlab'] })).toEqual([])
  })
})

describe('stack-config: getAgentToolInjections', () => {
  it('returns empty map when no tools selected', () => {
    const injections = getAgentToolInjections(STACK_EMPTY)
    expect(injections.size).toBe(0)
  })

  it('injects sanity tools into content-engineer when sanity selected', () => {
    const injections = getAgentToolInjections(STACK_SANITY_LINEAR)
    const contentTools = injections.get('content-engineer')
    expect(contentTools).toBeDefined()
    expect(contentTools).toContain('sanity/get_schema')
    expect(contentTools).toContain('sanity/query_documents')
  })

  it('injects linear tools into team-lead when linear selected', () => {
    const injections = getAgentToolInjections(STACK_SANITY_LINEAR)
    const teamLeadTools = injections.get('team-lead')
    expect(teamLeadTools).toBeDefined()
    expect(teamLeadTools).toContain('linear/*')
  })

  it('injects supabase tools into data-engineer when supabase selected', () => {
    const injections = getAgentToolInjections(STACK_SUPABASE_SLACK)
    const dbTools = injections.get('data-engineer')
    expect(dbTools).toBeDefined()
    expect(dbTools).toContain('supabase/apply_migration')
    expect(dbTools).toContain('supabase/execute_sql')
  })

  it('aggregates tools from multiple plugins per agent', () => {
    const injections = getAgentToolInjections(STACK_FULL)
    const teamLeadTools = injections.get('team-lead')!
    // Linear + Slack tools on team-lead
    expect(teamLeadTools).toContain('linear/*')
    expect(teamLeadTools).toContain('slack/*')
  })

  it('injects notion tools into relevant agents when notion selected', () => {
    const injections = getAgentToolInjections({
      ides: ['vscode'],
      techTools: [],
      teamTools: ['notion'],
    })

    const teamLeadTools = injections.get('team-lead')
    expect(teamLeadTools).toBeDefined()
    expect(teamLeadTools).toContain('notion/notion-search')
    expect(teamLeadTools).toContain('notion/notion-query-data-sources')

    const architectTools = injections.get('architect')
    expect(architectTools).toBeDefined()
    expect(architectTools).toContain('notion/notion-create-pages')
    expect(architectTools).toContain('notion/notion-update-page')
  })
})

describe('stack-config: getCustomizationsTransform', () => {
  const emptyMatrix = JSON.stringify({
    bindings: {
      database: { entries: [], description: 'Schema' },
      cms: { entries: [], description: 'CMS' },
    },
    agents: {},
  }, null, 2) + '\n'

  it('fills database slot in skill-matrix.json when DB tool is selected', () => {
    const transform = getCustomizationsTransform(STACK_SUPABASE_SLACK)
    const result = transform(emptyMatrix, 'skill-matrix.json')
    expect(result).toContain('Supabase')
    expect(result).toContain('supabase-database')
  })

  it('fills CMS slot in skill-matrix.json when CMS tool is selected', () => {
    const transform = getCustomizationsTransform(STACK_SANITY_LINEAR)
    const result = transform(emptyMatrix, 'skill-matrix.json')
    expect(result).toContain('Sanity')
    expect(result).toContain('sanity-cms')
  })

  it('leaves slots empty when no DB or CMS selected', () => {
    const transform = getCustomizationsTransform(STACK_EMPTY)
    const result = transform(emptyMatrix, 'skill-matrix.json')
    const data = JSON.parse(result as string)
    expect(data.bindings.database.entries).toEqual([])
    expect(data.bindings.cms.entries).toEqual([])
  })

  it('passes through non-skill-matrix files unchanged', () => {
    const transform = getCustomizationsTransform(STACK_FULL)
    const input = '# Some other file\nContent here'
    const result = transform(input, 'something-else.md')
    expect(result).toBe(input)
  })
})

// ═══════════════════════════════════════════════════════════════
// § 2  Gitignore Generation
// ═══════════════════════════════════════════════════════════════

describe('gitignore generation', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'opencastle-init-test-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('does not ignore generated config — it must be committed for teammates and CI', async () => {
    await updateGitignore(tempDir)
    const content = await readFile(join(tempDir, '.gitignore'), 'utf8')

    // The compiled output is committed, like a lockfile.
    expect(content).not.toContain('.github/copilot-instructions.md')
    expect(content).not.toContain('CLAUDE.md')
    expect(content).not.toMatch(/^\.claude\/agents\/$/m)
    // Secrets and run artefacts stay local.
    expect(content).toContain('.env')
    expect(content).toContain('.opencastle/logs/')
    expect(content).toContain('.opencastle/*.db')
    expect(content).toContain('# >>> OpenCastle managed (do not edit) >>>')
    expect(content).toContain('# <<< OpenCastle managed <<<')
  })

  it('replaces existing block on re-init', async () => {
    await updateGitignore(tempDir)
    const result = await updateGitignore(tempDir)
    expect(result).toBe('unchanged')

    const content = await readFile(join(tempDir, '.gitignore'), 'utf8')
    const startCount = (content.match(/>>> OpenCastle managed/g) ?? []).length
    expect(startCount).toBe(1)
  })

  it('rewrites an untouched block of an earlier release without a backup', async () => {
    await updateGitignore(tempDir)
    const path = join(tempDir, '.gitignore')
    const earlier = (await readFile(path, 'utf8')).replace('`opencastle sync --check`', '`npx opencastle sync --check`')
    expect(earlier).toContain('npx opencastle')
    await writeFile(path, earlier)
    expect(await updateGitignore(tempDir)).toBe('updated')
    expect(existsSync(`${path}.opencastle-backup`)).toBe(false)

    // A rule someone put inside that block is still theirs.
    await writeFile(path, earlier.replace('.env\n', '.env\nsecrets/\n'))
    expect(await updateGitignore(tempDir)).toBe('repaired')
    expect(await readFile(`${path}.opencastle-backup`, 'utf8')).toContain('secrets/')
  })

  it('keeps the user\'s own gitignore rules when adding the block', async () => {
    await writeFile(join(tempDir, '.gitignore'), 'node_modules\ndist/\n')
    await updateGitignore(tempDir)
    const content = await readFile(join(tempDir, '.gitignore'), 'utf8')
    expect(content).toContain('node_modules')
    expect(content).toContain('dist/')
    expect(content).toContain('.opencastle/logs/')
  })
})

// ═══════════════════════════════════════════════════════════════
// § 3  VS Code Adapter — Full Install Validation
// ═══════════════════════════════════════════════════════════════

describe('VS Code adapter install', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'opencastle-vscode-test-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('creates all expected framework directories', async () => {
    const adapter = await IDE_ADAPTERS['vscode']()
    await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)

    const githubDir = join(tempDir, '.github')
    expect(existsSync(join(githubDir, 'copilot-instructions.md'))).toBe(true)
    expect(existsSync(join(githubDir, 'agents'))).toBe(true)
    expect(existsSync(join(githubDir, 'instructions'))).toBe(true)
    expect(existsSync(join(githubDir, 'skills'))).toBe(true)
    expect(existsSync(join(githubDir, 'agent-workflows'))).toBe(true)
    expect(existsSync(join(githubDir, 'prompts'))).toBe(true)
    expect(existsSync(join(tempDir, '.vscode', 'mcp.json'))).toBe(true)
  })

  it('installs no empty logs or ledgers: the first record creates them', async () => {
    const adapter = await IDE_ADAPTERS['vscode']()
    await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)
    await scaffoldCustomizations(PKG_ROOT, tempDir, STACK_EMPTY)

    const dir = join(tempDir, '.opencastle')
    for (const file of ['logs', 'AGENT-FAILURES.md', 'DISPUTES.md', 'AGENT-EXPERTISE.md', 'AGENT-PERFORMANCE.md', 'KNOWLEDGE-GRAPH.md']) {
      expect(existsSync(join(dir, file)), file).toBe(false)
    }
  })

  it('excludes content-engineer and data-engineer agents when no CMS/DB', async () => {
    const adapter = await IDE_ADAPTERS['vscode']()
    await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)

    const agentsDir = join(tempDir, '.github', 'agents')
    const agents = await readdir(agentsDir)

    expect(agents).not.toContain('content-engineer.agent.md')
    expect(agents).not.toContain('data-engineer.agent.md')
    // Others should still be present
    expect(agents).toContain('developer.agent.md')
    expect(agents).toContain('team-lead.agent.md')
    expect(agents).toContain('architect.agent.md')
  })

  it('includes content-engineer when CMS tool is selected', async () => {
    const adapter = await IDE_ADAPTERS['vscode']()
    await adapter.install(PKG_ROOT, tempDir, STACK_SANITY_LINEAR, EMPTY_REPO_INFO)

    const agents = await readdir(join(tempDir, '.github', 'agents'))
    expect(agents).toContain('content-engineer.agent.md')
    expect(agents).not.toContain('data-engineer.agent.md')
  })

  it('includes data-engineer when DB tool is selected', async () => {
    const adapter = await IDE_ADAPTERS['vscode']()
    await adapter.install(PKG_ROOT, tempDir, STACK_SUPABASE_SLACK, EMPTY_REPO_INFO)

    const agents = await readdir(join(tempDir, '.github', 'agents'))
    expect(agents).toContain('data-engineer.agent.md')
    expect(agents).not.toContain('content-engineer.agent.md')
  })

  it('excludes unselected plugin skills from skills directory', async () => {
    const adapter = await IDE_ADAPTERS['vscode']()
    await adapter.install(PKG_ROOT, tempDir, STACK_SANITY_LINEAR, EMPTY_REPO_INFO)

    const skillsDir = join(tempDir, '.github', 'skills')
    const skills = await readdir(skillsDir)

    // Selected plugin skills should be present
    expect(skills).toContain('sanity-cms')
    expect(skills).toContain('linear-task-management')
    // Unselected plugin skills should NOT be present
    expect(skills).not.toContain('supabase-database')
    expect(skills).not.toContain('slack-notifications')
    expect(skills).not.toContain('vercel-deployment')

    // Core skills (non-plugin) should always be present
    expect(skills).toContain('accessibility-standards')
    expect(skills).toContain('self-improvement')
    expect(skills).toContain('testing-workflow')
  })

  it('excludes unselected core skills that map to plugins', async () => {
    const adapter = await IDE_ADAPTERS['vscode']()
    await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)

    const skills = await readdir(join(tempDir, '.github', 'skills'))
    // Plugin-linked skill directories should be absent if tool not selected
    // (The core skills directory names don't match plugin IDs — they're separate)
    // But plugin SKILL.md dirs should not exist
    expect(skills).not.toContain('sanity-cms')
    expect(skills).not.toContain('linear-task-management')
    expect(skills).not.toContain('supabase-database')
  })

  it('injects plugin tools into agent frontmatter', async () => {
    const adapter = await IDE_ADAPTERS['vscode']()
    await adapter.install(PKG_ROOT, tempDir, STACK_SANITY_LINEAR, EMPTY_REPO_INFO)

    // Read content-engineer agent — should have sanity tools injected
    const contentEngineer = await readFile(
      join(tempDir, '.github', 'agents', 'content-engineer.agent.md'),
      'utf8'
    )
    expect(contentEngineer).toContain("'sanity/get_schema'")
    expect(contentEngineer).toContain("'sanity/query_documents'")
    expect(contentEngineer).toContain("'sanity/deploy_schema'")

    // Read team-lead agent — should have linear tools injected
    const teamLead = await readFile(
      join(tempDir, '.github', 'agents', 'team-lead.agent.md'),
      'utf8'
    )
    expect(teamLead).toContain("'linear/*'")
  })

  it('gives an agent Cloudflare’s own tools, not VS Code’s terminal and search', async () => {
    // Cloudflare's server names its tools `search` and `execute`, which are also
    // VS Code's names for the built-in search and terminal tools.
    const adapter = await IDE_ADAPTERS['vscode']()
    await adapter.install(PKG_ROOT, tempDir, { ides: ['vscode'], techTools: ['cloudflare'], teamTools: [] }, EMPTY_REPO_INFO)

    const toolsOf = async (dir: string, agent: string): Promise<string[]> => {
      const text = await readFile(join(dir, `${agent}.agent.md`), 'utf8')
      return [...(/^tools: \[(.*)\]$/m.exec(text)?.[1] ?? '').matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1])
    }
    for (const agent of ['developer', 'devops-expert']) {
      const shipped = await toolsOf(join(PKG_ROOT, 'src', 'orchestrator', 'agents'), agent)
      const compiled = await toolsOf(join(tempDir, '.github', 'agents'), agent)
      expect(compiled).toEqual([...shipped, 'cloudflare/*'])
      expect(compiled).not.toContain('execute')
    }
    // The key the tools are named after is the one the server is written under.
    const mcpConfig = await readJson<{ servers: Record<string, unknown> }>(join(tempDir, '.vscode', 'mcp.json'))
    expect(Object.keys(mcpConfig.servers)).toEqual(['Cloudflare'])
  })

  it('does NOT inject tools when no plugins selected', async () => {
    const adapter = await IDE_ADAPTERS['vscode']()
    await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)

    const teamLead = await readFile(
      join(tempDir, '.github', 'agents', 'team-lead.agent.md'),
      'utf8'
    )
    expect(teamLead).not.toContain('linear/')
    expect(teamLead).not.toContain('sanity/')
    expect(teamLead).not.toContain('supabase/')
  })

  it('generates VS Code MCP config with correct format (servers + inputs)', async () => {
    const adapter = await IDE_ADAPTERS['vscode']()
    await adapter.install(PKG_ROOT, tempDir, STACK_SANITY_LINEAR, EMPTY_REPO_INFO)

    const mcpConfig = await readJson<Record<string, unknown>>(
      join(tempDir, '.vscode', 'mcp.json')
    )

    // VS Code format uses "servers" key
    expect(mcpConfig).toHaveProperty('servers')
    const servers = mcpConfig.servers as Record<string, unknown>
    expect(servers).toHaveProperty('Sanity')
    expect(servers).toHaveProperty('Linear')

    // Sanity uses HTTP
    const sanityServer = servers.Sanity as Record<string, unknown>
    expect(sanityServer.type).toBe('http')
    expect(sanityServer.url).toBe('https://mcp.sanity.io')

    // Linear is Linear's own remote server
    const linearServer = servers.Linear as Record<string, unknown>
    expect(linearServer.type).toBe('http')
    expect(linearServer.url).toBe('https://mcp.linear.app/mcp')
  })

  it('generates empty MCP config when no tools selected', async () => {
    const adapter = await IDE_ADAPTERS['vscode']()
    await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)

    const mcpConfig = await readJson<Record<string, unknown>>(
      join(tempDir, '.vscode', 'mcp.json')
    )
    expect(mcpConfig).toHaveProperty('servers')
    const servers = mcpConfig.servers as Record<string, unknown>
    expect(Object.keys(servers)).toHaveLength(0)
  })

  it('fills skill-matrix.json with selected DB and CMS', async () => {
    const adapter = await IDE_ADAPTERS['vscode']()
    await adapter.install(PKG_ROOT, tempDir, STACK_FULL, EMPTY_REPO_INFO)
    await scaffoldCustomizations(PKG_ROOT, tempDir, STACK_FULL)

    const skillMatrix = await readFile(
      join(tempDir, '.opencastle', 'agents', 'skill-matrix.json'),
      'utf8'
    )
    const data = JSON.parse(skillMatrix)
    expect(data.bindings.database.entries).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'Supabase', skill: 'supabase-database' })])
    )
    expect(data.bindings.cms.entries).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'Sanity', skill: 'sanity-cms' })])
    )
  })

  it('leaves skill-matrix.json database/cms slots empty when none selected', async () => {
    const adapter = await IDE_ADAPTERS['vscode']()
    await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)
    await scaffoldCustomizations(PKG_ROOT, tempDir, STACK_EMPTY)

    const skillMatrix = await readFile(
      join(tempDir, '.opencastle', 'agents', 'skill-matrix.json'),
      'utf8'
    )
    const data = JSON.parse(skillMatrix)
    expect(data.bindings.database.entries).toEqual([])
    expect(data.bindings.cms.entries).toEqual([])
  })

  it('getManagedPaths returns expected structure', async () => {
    const adapter = await IDE_ADAPTERS['vscode']()
    const paths = adapter.getManagedPaths()

    expect(paths.merged).toContain('.github/copilot-instructions.md')
    expect(paths.framework).not.toContain('.github/copilot-instructions.md')
    expect(paths.framework).toContain('.github/agents/')
    expect(paths.framework).toContain('.github/instructions/')
    expect(paths.framework).toContain('.github/skills/')
    expect(paths.framework).toContain('.github/agent-workflows/')
    expect(paths.framework).toContain('.github/prompts/')

    expect(paths.customizable).toContain('.opencastle/')
    expect(paths.customizable).toContain('.vscode/mcp.json')
  })
})

// ═══════════════════════════════════════════════════════════════
// § 4  Cursor Adapter — .mdc Conversion & Format Validation
// ═══════════════════════════════════════════════════════════════

describe('Cursor adapter install', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'opencastle-cursor-test-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('creates .cursorrules with intro text', async () => {
    const adapter = await IDE_ADAPTERS['cursor']()
    await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)

    const content = await readFile(join(tempDir, '.cursorrules'), 'utf8')
    expect(content).toContain('# Project Instructions')
    expect(content).toContain('.cursor/rules/')
  })

  it('converts instruction files to .mdc with alwaysApply: true', async () => {
    const adapter = await IDE_ADAPTERS['cursor']()
    await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)

    const rulesDir = join(tempDir, '.cursor', 'rules')
    const generalMdc = await readFile(join(rulesDir, 'general.mdc'), 'utf8')

    // Should have .mdc frontmatter
    expect(generalMdc).toMatch(/^---\n/)
    expect(generalMdc).toContain('alwaysApply: true')
    // Should still contain the original body content
    expect(generalMdc).toContain('Coding Standards')
  })

  it('converts agent files to .mdc in agents/ subdirectory', async () => {
    const adapter = await IDE_ADAPTERS['cursor']()
    await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)

    const agentsDir = join(tempDir, '.cursor', 'rules', 'agents')
    const agents = await readdir(agentsDir)

    // .agent.md → .mdc
    expect(agents).toContain('developer.mdc')
    expect(agents).toContain('team-lead.mdc')
    expect(agents).not.toContain('content-engineer.mdc') // no CMS
    expect(agents).not.toContain('data-engineer.mdc') // no DB

    // Validate .mdc structure
    const devAgent = await readFile(join(agentsDir, 'developer.mdc'), 'utf8')
    expect(devAgent).toMatch(/^---\n/)
    expect(devAgent).toContain('description:')
  })

  it('includes content-engineer.mdc when CMS selected', async () => {
    const adapter = await IDE_ADAPTERS['cursor']()
    await adapter.install(PKG_ROOT, tempDir, STACK_SANITY_LINEAR, EMPTY_REPO_INFO)

    const agents = await readdir(join(tempDir, '.cursor', 'rules', 'agents'))
    expect(agents).toContain('content-engineer.mdc')
  })

  it('writes skills as Agent Skills in .agents/skills/, which Cursor reads', async () => {
    const adapter = await IDE_ADAPTERS['cursor']()
    await adapter.install(PKG_ROOT, tempDir, STACK_SANITY_LINEAR, EMPTY_REPO_INFO)

    const skillsDir = join(tempDir, '.agents', 'skills')
    const skills = await readdir(skillsDir)

    // Core skills should be present
    expect(skills).toContain('self-improvement')
    expect(skills).toContain('testing-workflow')
    expect(existsSync(join(skillsDir, 'testing-workflow', 'SKILL.md'))).toBe(true)

    // Selected plugin skills
    expect(skills).toContain('sanity-cms')
    expect(skills).toContain('linear-task-management')

    // Unselected plugin skills should not be present
    expect(skills).not.toContain('supabase-database')
    expect(skills).not.toContain('slack-notifications')

    // Not as rules any more
    expect(existsSync(join(tempDir, '.cursor', 'rules', 'skills'))).toBe(false)
  })

  it('generates Cursor MCP config with mcpServers format', async () => {
    const adapter = await IDE_ADAPTERS['cursor']()
    await adapter.install(PKG_ROOT, tempDir, STACK_SANITY_PLAYWRIGHT, EMPTY_REPO_INFO)

    const mcpConfig = await readJson<Record<string, unknown>>(
      join(tempDir, '.cursor', 'mcp.json')
    )

    // Cursor format uses "mcpServers" key (not "servers")
    expect(mcpConfig).toHaveProperty('mcpServers')
    expect(mcpConfig).not.toHaveProperty('servers')

    const servers = mcpConfig.mcpServers as Record<string, Record<string, unknown>>

    // HTTP servers get url only (no type field)
    expect(servers.Sanity).toBeDefined()
    expect(servers.Sanity.url).toBe('https://mcp.sanity.io')
    expect(servers.Sanity).not.toHaveProperty('type')

    // stdio servers get command + args (no type field), pinned
    expect(servers.Playwright).toBeDefined()
    expect(servers.Playwright.command).toBe('npx')
    expect((servers.Playwright.args as string[]).some((a) => /^@playwright\/mcp@\d/.test(a))).toBe(true)
    expect(servers.Playwright).not.toHaveProperty('type')
  })

  it('getManagedPaths returns expected Cursor paths', async () => {
    const adapter = await IDE_ADAPTERS['cursor']()
    const paths = adapter.getManagedPaths()

    expect(paths.merged).toContain('.cursorrules')
    expect(paths.framework).not.toContain('.cursorrules')
    // The whole rules directory, because `update` clears every rule file in it.
    expect(paths.framework).toContain('.cursor/rules/')

    expect(paths.customizable).toContain('.opencastle/')
    expect(paths.customizable).toContain('.cursor/mcp.json')
  })
})

// ═══════════════════════════════════════════════════════════════
// § 5  Claude Code Adapter — Single-File Root Document
// ═══════════════════════════════════════════════════════════════

describe('Claude Code adapter install', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'opencastle-claude-test-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('moves an integration skill from its old directory and leaves no empty folder behind', async () => {
    const adapter = await IDE_ADAPTERS['claude-code']()
    await adapter.install(PKG_ROOT, tempDir, STACK_SANITY_LINEAR, EMPTY_REPO_INFO)
    // As releases before integration skills took their own names left it.
    const skills = join(tempDir, '.claude', 'skills')
    await rename(join(skills, 'sanity-cms'), join(skills, 'sanity'))
    const result = await adapter.update(PKG_ROOT, tempDir, STACK_SANITY_LINEAR, EMPTY_REPO_INFO)
    const entries = await readdir(skills)
    expect(entries).toContain('sanity-cms')
    expect(entries).not.toContain('sanity')
    expect(result.deleted).toContain('.claude/skills/sanity/SKILL.md')
  })

  it('creates CLAUDE.md with embedded instructions', async () => {
    const adapter = await IDE_ADAPTERS['claude-code']()
    await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)

    expect(existsSync(join(tempDir, 'CLAUDE.md'))).toBe(true)

    const content = await readFile(join(tempDir, 'CLAUDE.md'), 'utf8')
    // Should contain merged instruction content
    expect(content).toContain('# Project Instructions')
    expect(content).toContain('Coding Standards')
    expect(content).toContain('.claude/skills/')
    expect(content).toContain('.claude/agents/')
  })

  // Claude Code lists its subagents and skills itself, from `.claude/agents/`
  // and `.claude/skills/`. CLAUDE.md repeated both — about 3k tokens loaded
  // twice in every session — so what is compiled is checked where it is read.
  it('compiles the agents the stack keeps as subagents, and does not list them again in CLAUDE.md', async () => {
    const adapter = await IDE_ADAPTERS['claude-code']()
    await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)

    const agents = await readdir(join(tempDir, '.claude', 'agents'))
    expect(agents).toContain('developer.agent.md')
    expect(agents).toContain('team-lead.agent.md')
    expect(agents).not.toContain('content-engineer.agent.md')
    expect(agents).not.toContain('data-engineer.agent.md')
    const content = await readFile(join(tempDir, 'CLAUDE.md'), 'utf8')
    expect(content).not.toContain('## Agent Definitions')
    expect(content).not.toContain('**Developer**')
  })

  it('compiles the content engineer when a CMS is selected', async () => {
    const adapter = await IDE_ADAPTERS['claude-code']()
    await adapter.install(PKG_ROOT, tempDir, STACK_SANITY_LINEAR, EMPTY_REPO_INFO)

    const agents = await readdir(join(tempDir, '.claude', 'agents'))
    expect(agents).toContain('content-engineer.agent.md')
    expect(agents).not.toContain('data-engineer.agent.md')
  })

  it('compiles the selected skills, and does not list them again in CLAUDE.md', async () => {
    const adapter = await IDE_ADAPTERS['claude-code']()
    await adapter.install(PKG_ROOT, tempDir, STACK_SANITY_LINEAR, EMPTY_REPO_INFO)

    const skills = await readdir(join(tempDir, '.claude', 'skills'))
    expect(skills).toContain('self-improvement')
    expect(skills).toContain('sanity-cms')
    expect(skills).toContain('linear-task-management')
    expect(skills).not.toContain('supabase-database')
    const content = await readFile(join(tempDir, 'CLAUDE.md'), 'utf8')
    expect(content).not.toContain('## Available Skills')
    expect(content).toContain('listed by the assistant itself')
  })

  it('writes agent files in .claude/agents/ with only the frontmatter Claude Code reads', async () => {
    const adapter = await IDE_ADAPTERS['claude-code']()
    await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)

    const agentsDir = join(tempDir, '.claude', 'agents')
    const agents = await readdir(agentsDir)
    expect(agents).toContain('developer.agent.md')
    expect(agents).not.toContain('content-engineer.agent.md')
    expect(agents).not.toContain('data-engineer.agent.md')

    const devAgent = await readFile(join(agentsDir, 'developer.agent.md'), 'utf8')
    // A name and a description make it a subagent; the source's VS Code fields
    // (tools, tier, handoffs) are not carried over.
    expect(devAgent).toMatch(/^---\nname: developer\ndescription: "[^"\n]+"\n---\n/)
    expect(devAgent).not.toMatch(/^tier:/m)
    expect(devAgent).toContain('Developer')
  })

  it('creates skills as <name>/SKILL.md subfolders with frontmatter preserved', async () => {
    const adapter = await IDE_ADAPTERS['claude-code']()
    await adapter.install(PKG_ROOT, tempDir, STACK_SANITY_LINEAR, EMPTY_REPO_INFO)

    const skillsDir = join(tempDir, '.claude', 'skills')
    const entries = await readdir(skillsDir)

    // Skills are subdirectories (Anthropic's Claude Code Skills format)
    expect(entries).toContain('self-improvement')
    expect(entries).toContain('sanity-cms')
    expect(entries).toContain('linear-task-management')
    expect(entries).not.toContain('supabase-database')

    // SKILL.md exists inside each skill subdirectory
    const skillContent = await readFile(
      join(skillsDir, 'self-improvement', 'SKILL.md'),
      'utf8'
    )
    // Frontmatter is preserved — Claude Code uses the description: field for skill discovery
    expect(skillContent).toMatch(/^---\n/)
    expect(skillContent).toMatch(/\ndescription:/)
  })

  it('generates Claude Code MCP config with mcpServers format', async () => {
    const adapter = await IDE_ADAPTERS['claude-code']()
    await adapter.install(PKG_ROOT, tempDir, STACK_SANITY_LINEAR, EMPTY_REPO_INFO)

    const mcpConfig = await readJson<Record<string, unknown>>(
      join(tempDir, '.mcp.json')
    )
    expect(mcpConfig).toHaveProperty('mcpServers')
    expect(mcpConfig).not.toHaveProperty('servers')
  })

  it('creates prompts in .claude/commands/oc/, the oc: namespace', async () => {
    const adapter = await IDE_ADAPTERS['claude-code']()
    await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)

    const commandsDir = join(tempDir, '.claude', 'commands', 'oc')
    expect(existsSync(commandsDir)).toBe(true)
    const commands = await readdir(commandsDir)
    // Should have prompt files
    expect(commands.length).toBeGreaterThan(0)
    expect(commands).toContain('bug-fix.md')
    // All should be .md files
    expect(commands.every((f) => f.endsWith('.md'))).toBe(true)
    // Nothing outside the namespace: the rest of the directory is the user's.
    const top = await readdir(join(tempDir, '.claude', 'commands'))
    expect(top).toEqual(['oc'])
  })

  it('creates workflows as commands with workflow- prefix', async () => {
    const adapter = await IDE_ADAPTERS['claude-code']()
    await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)

    const commandsDir = join(tempDir, '.claude', 'commands', 'oc')
    const commands = await readdir(commandsDir)
    // Workflow files should have the "workflow-" prefix
    const workflows = commands.filter((f) => f.startsWith('workflow-'))
    expect(workflows.length).toBeGreaterThan(0)
  })

  it('getManagedPaths includes CLAUDE.md and .claude dirs', async () => {
    const adapter = await IDE_ADAPTERS['claude-code']()
    const paths = adapter.getManagedPaths()

    expect(paths.merged).toContain('CLAUDE.md')
    expect(paths.framework).not.toContain('CLAUDE.md')
    expect(paths.framework).toContain('.claude/agents/')
    expect(paths.framework).toContain('.claude/skills/')
    expect(paths.framework).toContain('.claude/commands/oc/')
    expect(paths.framework).not.toContain('.claude/commands/')

    expect(paths.customizable).toContain('.opencastle/')
    expect(paths.customizable).toContain('.mcp.json')
  })
})

// ═══════════════════════════════════════════════════════════════
// § 6  OpenCode Adapter — Single-File Root Document
// ═══════════════════════════════════════════════════════════════

describe('OpenCode adapter install', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'opencastle-opencode-test-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('creates AGENTS.md with embedded instructions', async () => {
    const adapter = await IDE_ADAPTERS['opencode']()
    await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)

    expect(existsSync(join(tempDir, 'AGENTS.md'))).toBe(true)

    const content = await readFile(join(tempDir, 'AGENTS.md'), 'utf8')
    expect(content).toContain('# Project Instructions')
    expect(content).toContain('.agents/skills/')
    expect(content).toContain('.opencode/agents/')
  })

  it('removes the .opencode/skills/ an earlier release wrote', async () => {
    const adapter = await IDE_ADAPTERS['opencode']()
    await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)
    await mkdir(join(tempDir, '.opencode', 'skills', 'testing-workflow'), { recursive: true })
    await writeFile(join(tempDir, '.opencode', 'skills', 'testing-workflow', 'SKILL.md'), 'old')
    const result = await adapter.update(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)
    expect(existsSync(join(tempDir, '.opencode', 'skills'))).toBe(false)
    expect(result.deleted).toContain('.opencode/skills/')
  })

  it('creates files in .opencode/ directory structure', async () => {
    const adapter = await IDE_ADAPTERS['opencode']()
    await adapter.install(PKG_ROOT, tempDir, STACK_SANITY_LINEAR, EMPTY_REPO_INFO)

    expect(existsSync(join(tempDir, '.opencode', 'agents'))).toBe(true)
    expect(existsSync(join(tempDir, '.agents', 'skills', 'sanity-cms', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(tempDir, '.opencode', 'skills'))).toBe(false)
    expect(existsSync(join(tempDir, '.opencode', 'prompts'))).toBe(true)
    expect(existsSync(join(tempDir, '.opencode', 'workflows'))).toBe(true)
  })

  it('generates OpenCode MCP config with mcp format', async () => {
    const adapter = await IDE_ADAPTERS['opencode']()
    await adapter.install(PKG_ROOT, tempDir, STACK_SANITY_PLAYWRIGHT, EMPTY_REPO_INFO)

    const mcpConfig = await readJson<Record<string, unknown>>(
      join(tempDir, 'opencode.json')
    )

    // OpenCode format uses "mcp" key
    expect(mcpConfig).toHaveProperty('mcp')
    expect(mcpConfig).not.toHaveProperty('servers')
    expect(mcpConfig).not.toHaveProperty('mcpServers')

    const mcp = mcpConfig.mcp as Record<string, Record<string, unknown>>

    // HTTP servers → type: 'remote'
    expect(mcp.Sanity).toBeDefined()
    expect(mcp.Sanity.type).toBe('remote')
    expect(mcp.Sanity.url).toBe('https://mcp.sanity.io')

    // stdio servers → type: 'local', command as array
    expect(mcp.Playwright).toBeDefined()
    expect(mcp.Playwright.type).toBe('local')
    const command = mcp.Playwright.command as string[]
    expect(command.slice(0, 2)).toEqual(['npx', '-y'])
    expect(command[2]).toMatch(/^@playwright\/mcp@\d/)
  })

  it('workflows do NOT have prefix in opencode adapter', async () => {
    const adapter = await IDE_ADAPTERS['opencode']()
    await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)

    const wfDir = join(tempDir, '.opencode', 'workflows')
    if (existsSync(wfDir)) {
      const workflows = await readdir(wfDir)
      // OpenCode config has workflowPrefix: '' — no prefix
      const prefixed = workflows.filter((f) => f.startsWith('workflow-'))
      expect(prefixed).toHaveLength(0)
    }
  })

  it('getManagedPaths includes AGENTS.md and .opencode dirs', async () => {
    const adapter = await IDE_ADAPTERS['opencode']()
    const paths = adapter.getManagedPaths()

    expect(paths.merged).toContain('AGENTS.md')
    expect(paths.framework).not.toContain('AGENTS.md')
    expect(paths.framework).toContain('.opencode/agents/')
    expect(paths.framework).toContain('.agents/skills/')
    expect(paths.framework).toContain('.opencode/prompts/')
    expect(paths.framework).toContain('.opencode/workflows/')

    expect(paths.customizable).toContain('.opencastle/')
    expect(paths.customizable).toContain('opencode.json')
  })
})

// ═══════════════════════════════════════════════════════════════
// § 6b  Windsurf Adapter — Rule Conversion & Trigger Validation
// ═══════════════════════════════════════════════════════════════

describe('Windsurf adapter install', () => {
  let tmpDir: string

  beforeEach(async () => { tmpDir = await mkdtemp(join(tmpdir(), 'oc-windsurf-')) })
  afterEach(async () => { await rm(tmpDir, { recursive: true }) })

  it('creates .windsurfrules with intro text', async () => {
    const adapter = await IDE_ADAPTERS['windsurf']()
    await adapter.install(PKG_ROOT, tmpDir, STACK_SANITY_LINEAR)
    const content = await readFile(join(tmpDir, '.windsurfrules'), 'utf8')
    expect(content).toContain('Project Instructions')
    expect(content).toContain('.windsurf/rules/')
  })

  it('creates .windsurf/rules/ with .md instruction files (not .mdc)', async () => {
    const adapter = await IDE_ADAPTERS['windsurf']()
    await adapter.install(PKG_ROOT, tmpDir, STACK_SANITY_LINEAR)
    const rulesDir = join(tmpDir, '.windsurf', 'rules')
    expect(existsSync(rulesDir)).toBe(true)
    const mdFiles = (await readdir(rulesDir)).filter(f => f.endsWith('.md'))
    expect(mdFiles.length).toBeGreaterThan(0)
    // Should NOT have .mdc files
    const mdcFiles = (await readdir(rulesDir)).filter(f => f.endsWith('.mdc'))
    expect(mdcFiles.length).toBe(0)
  })

  it('uses trigger frontmatter instead of alwaysApply', async () => {
    const adapter = await IDE_ADAPTERS['windsurf']()
    await adapter.install(PKG_ROOT, tmpDir, STACK_SANITY_LINEAR)
    const rulesDir = join(tmpDir, '.windsurf', 'rules')
    const mdFiles = (await readdir(rulesDir)).filter(f => f.endsWith('.md'))
    const content = await readFile(join(rulesDir, mdFiles[0]), 'utf8')
    expect(content).toContain('trigger:')
    expect(content).not.toContain('alwaysApply:')
  })

  it('instruction rules use trigger: always_on', async () => {
    const adapter = await IDE_ADAPTERS['windsurf']()
    await adapter.install(PKG_ROOT, tmpDir, STACK_SANITY_LINEAR)
    const rulesDir = join(tmpDir, '.windsurf', 'rules')
    const mdFiles = (await readdir(rulesDir)).filter(f => f.endsWith('.md'))
    // All instruction-level rules should be always_on
    for (const file of mdFiles) {
      const content = await readFile(join(rulesDir, file), 'utf8')
      expect(content).toContain('trigger: always_on')
    }
  })

  it('creates agent rules in .windsurf/rules/agents/', async () => {
    const adapter = await IDE_ADAPTERS['windsurf']()
    await adapter.install(PKG_ROOT, tmpDir, STACK_FULL)
    const agentsDir = join(tmpDir, '.windsurf', 'rules', 'agents')
    expect(existsSync(agentsDir)).toBe(true)
    const files = await readdir(agentsDir)
    expect(files.length).toBeGreaterThan(0)
  })

  it('writes skills as Agent Skills in .agents/skills/, which Devin Desktop reads', async () => {
    const adapter = await IDE_ADAPTERS['windsurf']()
    await adapter.install(PKG_ROOT, tmpDir, STACK_SANITY_LINEAR)
    expect(existsSync(join(tmpDir, '.agents', 'skills', 'sanity-cms', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(tmpDir, '.windsurf', 'rules', 'skills'))).toBe(false)
  })

  it('writes MCP servers to .devin/mcp_config.json, the project file Devin Local reads', async () => {
    const adapter = await IDE_ADAPTERS['windsurf']()
    await adapter.install(PKG_ROOT, tmpDir, STACK_SANITY_LINEAR)
    expect(existsSync(join(tmpDir, '.windsurf', 'mcp.json'))).toBe(false)
    const mcp = await readJson(join(tmpDir, '.devin', 'mcp_config.json'))
    expect(mcp).toHaveProperty('mcpServers')
  })

  it('getManagedPaths returns expected Windsurf paths', async () => {
    const adapter = await IDE_ADAPTERS['windsurf']()
    const paths = adapter.getManagedPaths()
    expect(paths.merged).toContain('.windsurfrules')
    expect(paths.framework).not.toContain('.windsurfrules')
    expect(paths.framework.some(p => p.includes('.windsurf/rules/'))).toBe(true)
    expect(paths.customizable).toContain('.devin/mcp_config.json')
    expect(paths.framework).toContain('.agents/skills/')
  })
})

// ═══════════════════════════════════════════════════════════════
// § 6c  Codex Adapter — Single-File Root Document
// ═══════════════════════════════════════════════════════════════

describe('Codex adapter install', () => {
  let tmpDir: string

  beforeEach(async () => { tmpDir = await mkdtemp(join(tmpdir(), 'oc-codex-')) })
  afterEach(async () => { await rm(tmpDir, { recursive: true }) })

  it('creates AGENTS.md root file', async () => {
    const adapter = await IDE_ADAPTERS['codex']()
    await adapter.install(PKG_ROOT, tmpDir, STACK_SANITY_LINEAR)
    const content = await readFile(join(tmpDir, 'AGENTS.md'), 'utf8')
    expect(content).toContain('Project Instructions')
    expect(content).toContain('.codex/')
  })

  it('puts agents in .codex/ and skills where Codex reads them, .agents/skills/', async () => {
    const adapter = await IDE_ADAPTERS['codex']()
    await adapter.install(PKG_ROOT, tmpDir, STACK_SANITY_LINEAR)
    expect(existsSync(join(tmpDir, '.codex', 'agents'))).toBe(true)
    expect(existsSync(join(tmpDir, '.agents', 'skills', 'testing-workflow', 'SKILL.md'))).toBe(true)
    // Codex has never read this; nothing should be written there.
    expect(existsSync(join(tmpDir, '.codex', 'skills'))).toBe(false)
    const root = await readFile(join(tmpDir, 'AGENTS.md'), 'utf8')
    expect(root).toContain('`.agents/skills/testing-workflow/SKILL.md`')
  })

  it('writes MCP servers as [mcp_servers] tables in .codex/config.toml', async () => {
    const adapter = await IDE_ADAPTERS['codex']()
    await adapter.install(PKG_ROOT, tmpDir, STACK_SANITY_LINEAR)
    expect(existsSync(join(tmpDir, '.codex', 'mcp.json'))).toBe(false)
    const text = await readFile(join(tmpDir, '.codex', 'config.toml'), 'utf8')
    const config = parseToml(text) as { mcp_servers: Record<string, Record<string, unknown>> }
    expect(Object.keys(config.mcp_servers).length).toBeGreaterThan(0)
    for (const entry of Object.values(config.mcp_servers)) {
      // Codex expands no variables, so none may be written as text.
      expect(JSON.stringify(entry)).not.toMatch(/\$\{[A-Z_]+\}/)
      expect('url' in entry || 'command' in entry).toBe(true)
    }
  })

  it('getManagedPaths includes AGENTS.md, the .codex dirs and .agents/skills/', async () => {
    const adapter = await IDE_ADAPTERS['codex']()
    const paths = adapter.getManagedPaths()
    expect(paths.merged).toContain('AGENTS.md')
    expect(paths.framework).not.toContain('AGENTS.md')
    expect(paths.framework).toContain('.codex/agents/')
    expect(paths.framework).toContain('.agents/skills/')
    expect(paths.framework).not.toContain('.codex/skills/')
    expect(paths.customizable).toContain('.codex/config.toml')
  })
})

// ═══════════════════════════════════════════════════════════════
// § 6d  Antigravity Adapter — Single-File Root Document
// ═══════════════════════════════════════════════════════════════

describe('Antigravity adapter install', () => {
  let tmpDir: string

  beforeEach(async () => { tmpDir = await mkdtemp(join(tmpdir(), 'oc-antigravity-')) })
  afterEach(async () => { await rm(tmpDir, { recursive: true }) })

  it('creates GEMINI.md root file', async () => {
    const adapter = await IDE_ADAPTERS['antigravity']()
    await adapter.install(PKG_ROOT, tmpDir, STACK_SANITY_LINEAR)
    const content = await readFile(join(tmpDir, 'GEMINI.md'), 'utf8')
    expect(content).toContain('Project Instructions')
    expect(content).toContain('.agents/')
  })

  it('points GEMINI.md at AGENTS.md when Codex or OpenCode writes it, so instructions load once', async () => {
    const both: StackConfig = { ...STACK_SANITY_LINEAR, ides: ['antigravity', 'codex'] }
    for (const ide of ['antigravity', 'codex'] as const) await (await IDE_ADAPTERS[ide]()).install(PKG_ROOT, tmpDir, both)
    const gemini = await readFile(join(tmpDir, 'GEMINI.md'), 'utf8')
    expect(gemini).toContain('are in `AGENTS.md`, which this assistant also reads')
    expect(gemini).not.toContain('## Available Skills')
    expect(await readFile(join(tmpDir, 'AGENTS.md'), 'utf8')).toContain('## Available Skills')

    // Alone, it carries everything itself.
    await rm(join(tmpDir, 'GEMINI.md'))
    await (await IDE_ADAPTERS['antigravity']()).install(PKG_ROOT, tmpDir, { ...both, ides: ['antigravity'] })
    expect(await readFile(join(tmpDir, 'GEMINI.md'), 'utf8')).toContain('## Available Skills')
  })

  it('creates files in .agents/ directory structure', async () => {
    const adapter = await IDE_ADAPTERS['antigravity']()
    await adapter.install(PKG_ROOT, tmpDir, STACK_SANITY_LINEAR)
    expect(existsSync(join(tmpDir, '.agents', 'agents'))).toBe(true)
    expect(existsSync(join(tmpDir, '.agents', 'skills'))).toBe(true)
  })

  it('generates Antigravity MCP config with mcpServers format', async () => {
    const adapter = await IDE_ADAPTERS['antigravity']()
    await adapter.install(PKG_ROOT, tmpDir, STACK_SANITY_LINEAR)
    const mcpPath = join(tmpDir, '.agents', 'mcp_config.json')
    expect(existsSync(mcpPath)).toBe(true)
    const mcp = await readJson(mcpPath)
    expect(mcp).toHaveProperty('mcpServers')
  })

  it('getManagedPaths includes GEMINI.md and .agents dirs', async () => {
    const adapter = await IDE_ADAPTERS['antigravity']()
    const paths = adapter.getManagedPaths()
    expect(paths.merged).toContain('GEMINI.md')
    expect(paths.framework).not.toContain('GEMINI.md')
    expect(paths.framework.some(p => p.includes('.agents/'))).toBe(true)
    expect(paths.customizable).toContain('.agents/mcp_config.json')
  })
})

// ═══════════════════════════════════════════════════════════════
// § 7  Cross-Adapter MCP Format Consistency
// ═══════════════════════════════════════════════════════════════

describe('MCP config format per IDE', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'opencastle-mcp-test-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  const stack = STACK_SANITY_LINEAR

  it('all IDEs include the same MCP servers (same tools = same servers)', async () => {
    const serversByIde: Record<string, string[]> = {}

    for (const ideId of ['vscode', 'cursor', 'claude-code', 'opencode'] as const) {
      const dir = await mkdtemp(join(tmpdir(), `opencastle-mcp-${ideId}-`))
      try {
        const adapter = await IDE_ADAPTERS[ideId]()
        await adapter.install(PKG_ROOT, dir, stack, EMPTY_REPO_INFO)

        const paths: Record<string, string> = {
          vscode: join(dir, '.vscode', 'mcp.json'),
          cursor: join(dir, '.cursor', 'mcp.json'),
          'claude-code': join(dir, '.mcp.json'),
          opencode: join(dir, 'opencode.json'),
        }

        const config = await readJson<Record<string, unknown>>(paths[ideId])
        const containerKey =
          ideId === 'opencode' ? 'mcp' :
          ideId === 'vscode' ? 'servers' :
          'mcpServers'

        const servers = config[containerKey] as Record<string, unknown>
        serversByIde[ideId] = Object.keys(servers).sort()
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }

    // All IDEs should have the same server names
    const vsCodeServers = serversByIde['vscode']
    expect(serversByIde['cursor']).toEqual(vsCodeServers)
    expect(serversByIde['claude-code']).toEqual(vsCodeServers)
    expect(serversByIde['opencode']).toEqual(vsCodeServers)
  })
})

// ═══════════════════════════════════════════════════════════════
// § 8  Cross-Adapter Agent/Skill Parity
// ═══════════════════════════════════════════════════════════════

describe('agent and skill parity across adapters', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'opencastle-parity-test-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('all IDEs install the same number of agents for a given stack', async () => {
    const agentCountByIde: Record<string, number> = {}

    for (const ideId of ['vscode', 'cursor', 'claude-code', 'opencode', 'windsurf', 'codex', 'antigravity'] as const) {
      const dir = await mkdtemp(join(tmpdir(), `opencastle-parity-${ideId}-`))
      try {
        const adapter = await IDE_ADAPTERS[ideId]()
        await adapter.install(PKG_ROOT, dir, STACK_SANITY_LINEAR, EMPTY_REPO_INFO)

        const agentPaths: Record<string, string> = {
          vscode: join(dir, '.github', 'agents'),
          cursor: join(dir, '.cursor', 'rules', 'agents'),
          'claude-code': join(dir, '.claude', 'agents'),
          opencode: join(dir, '.opencode', 'agents'),
          windsurf: join(dir, '.windsurf', 'rules', 'agents'),
          codex: join(dir, '.codex', 'agents'),
          antigravity: join(dir, '.agents', 'agents'),
        }

        const agents = await readdir(agentPaths[ideId])
        agentCountByIde[ideId] = agents.length
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }

    // All IDEs should have the same agent count
    const vscodeCount = agentCountByIde['vscode']
    expect(agentCountByIde['cursor']).toBe(vscodeCount)
    expect(agentCountByIde['claude-code']).toBe(vscodeCount)
    expect(agentCountByIde['opencode']).toBe(vscodeCount)
    expect(agentCountByIde['windsurf']).toBe(vscodeCount)
    expect(agentCountByIde['codex']).toBe(vscodeCount)
    expect(agentCountByIde['antigravity']).toBe(vscodeCount)
  })
})

// ═══════════════════════════════════════════════════════════════
// § 9  Idempotency — Re-install Does Not Duplicate
// ═══════════════════════════════════════════════════════════════

describe('install idempotency', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'opencastle-idempotent-test-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('second install skips already-existing files (scaffold-once semantics)', async () => {
    const adapter = await IDE_ADAPTERS['vscode']()

    // First install
    const firstResult = await adapter.install(PKG_ROOT, tempDir, STACK_SANITY_LINEAR, EMPTY_REPO_INFO)
    expect(firstResult.created.length).toBeGreaterThan(0)

    // Second install — same stack
    const secondResult = await adapter.install(PKG_ROOT, tempDir, STACK_SANITY_LINEAR, EMPTY_REPO_INFO)
    // Created files should now be skipped
    expect(secondResult.created.length).toBe(0)
    expect(secondResult.skipped.length).toBeGreaterThan(0)
  })
})

// ═══════════════════════════════════════════════════════════════
// § 10  Full Stack — Complex Configuration
// ═══════════════════════════════════════════════════════════════

describe('full stack configuration', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'opencastle-fullstack-test-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('installs with sanity + supabase + vercel + linear + slack', async () => {
    const stack: StackConfig = {
      ides: ['vscode'],
      techTools: ['sanity', 'supabase', 'vercel'],
      teamTools: ['linear', 'slack'],
    }

    const adapter = await IDE_ADAPTERS['vscode']()
    const result = await adapter.install(PKG_ROOT, tempDir, stack, EMPTY_REPO_INFO)
    await scaffoldCustomizations(PKG_ROOT, tempDir, stack)

    expect(result.created.length).toBeGreaterThan(0)

    // Both conditional agents should be included
    const agents = await readdir(join(tempDir, '.github', 'agents'))
    expect(agents).toContain('content-engineer.agent.md')
    expect(agents).toContain('data-engineer.agent.md')

    // All 5 plugin skills should be installed
    const skills = await readdir(join(tempDir, '.github', 'skills'))
    expect(skills).toContain('sanity-cms')
    expect(skills).toContain('supabase-database')
    expect(skills).toContain('vercel-deployment')
    expect(skills).toContain('linear-task-management')
    expect(skills).toContain('slack-notifications')

    // MCP config should have all 5 servers
    const mcpConfig = await readJson<Record<string, unknown>>(
      join(tempDir, '.vscode', 'mcp.json')
    )
    const servers = mcpConfig.servers as Record<string, unknown>
    expect(Object.keys(servers).sort()).toEqual(
      ['Linear', 'Sanity', 'Slack', 'Supabase', 'Vercel'].sort()
    )

    // Agent tool injection — content-engineer should have sanity tools
    const ceContent = await readFile(
      join(tempDir, '.github', 'agents', 'content-engineer.agent.md'),
      'utf8'
    )
    expect(ceContent).toContain("'sanity/get_schema'")

    // Agent tool injection — data-engineer should have supabase tools
    const deContent = await readFile(
      join(tempDir, '.github', 'agents', 'data-engineer.agent.md'),
      'utf8'
    )
    expect(deContent).toContain("'supabase/apply_migration'")

    // Skill matrix should be filled
    const skillMatrix = await readFile(
      join(tempDir, '.opencastle', 'agents', 'skill-matrix.json'),
      'utf8'
    )
    const matrixData = JSON.parse(skillMatrix)
    expect(matrixData.bindings.database.entries).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'Supabase', skill: 'supabase-database' })])
    )
    expect(matrixData.bindings.cms.entries).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'Sanity', skill: 'sanity-cms' })])
    )
  })

  it('auto-detected vercel in repoInfo adds Vercel MCP server without explicit selection', async () => {
    const stack: StackConfig = {
      ides: ['vscode'],
      techTools: ['sanity'],
      teamTools: [],
    }
    const repoInfo: RepoInfo = { deployment: ['vercel'] }

    const adapter = await IDE_ADAPTERS['vscode']()
    await adapter.install(PKG_ROOT, tempDir, stack, repoInfo)

    const mcpConfig = await readJson<Record<string, unknown>>(
      join(tempDir, '.vscode', 'mcp.json')
    )
    const servers = mcpConfig.servers as Record<string, unknown>
    expect(servers).toHaveProperty('Vercel')
    expect(servers).toHaveProperty('Sanity')
  })
})

// ═══════════════════════════════════════════════════════════════
// § 11  Orphaned Installation Handling
// ═══════════════════════════════════════════════════════════════

describe('init: orphaned installation handling', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'opencastle-orphan-test-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('skips all files when .github/ exists but no .opencastle.json (fresh install path)', async () => {
    // Simulate orphaned installation — files exist but no manifest
    const adapter = await IDE_ADAPTERS['vscode']()

    // First install — creates files
    const firstResult = await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)
    expect(firstResult.created.length).toBeGreaterThan(0)

    // Second install (without reinit cleanup) — all files skipped
    const secondResult = await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)
    expect(secondResult.created.length).toBe(0)
    expect(secondResult.skipped.length).toBeGreaterThan(0)
  })

  it('creates files after framework dirs are cleaned up (reinit path)', async () => {
    const adapter = await IDE_ADAPTERS['vscode']()

    // First install
    await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)

    // Simulate reinit cleanup — delete framework dirs
    const managed = adapter.getManagedPaths()
    for (const p of managed.framework) {
      const fullPath = join(tempDir, p)
      if (p.endsWith('/')) {
        if (existsSync(fullPath)) await rm(fullPath, { recursive: true })
      } else if (existsSync(fullPath)) {
        await unlink(fullPath)
      }
    }

    // Second install after cleanup — creates framework files
    const secondResult = await adapter.install(PKG_ROOT, tempDir, STACK_EMPTY, EMPTY_REPO_INFO)
    expect(secondResult.created.length).toBeGreaterThan(0)
  })
})
