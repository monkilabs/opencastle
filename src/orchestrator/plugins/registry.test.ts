import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLUGINS, TECH_PLUGINS, TEAM_PLUGINS } from './index.js'
import { getMcpConfigRelPath } from '../../cli/mcp.js'
import { IDE_ADAPTERS, VALID_IDES } from '../../cli/adapters/index.js'
import type { IdeChoice } from '../../cli/types.js'

/**
 * Facts written down twice, held to each other.
 *
 * `TechTool` and `TeamTool` are hand-written unions beside the registry, and
 * `hetzner` was in the registry and missing from `TechTool`. Each target's MCP
 * config path is in its adapter and again in `getMcpConfigRelPath`, which the
 * rebuild, strip and audit read — the two must name the same file, or `sync`
 * writes one file and `remove` cleans another.
 */
const types = readFileSync(join(import.meta.dirname, '..', '..', 'cli', 'types.ts'), 'utf8')

function union(name: string): string[] {
  const m = new RegExp(`export type ${name} = ([^;]+);`).exec(types)
  expect(m, `${name} not found in types.ts`).toBeTruthy()
  return [...m![1].matchAll(/'([^']+)'/g)].map((x) => x[1]).sort()
}

describe('the plugin registry and the types that name it', () => {
  it('TechTool names every tech integration', () => {
    expect(union('TechTool')).toEqual(TECH_PLUGINS.map((p) => p.id).sort())
  })

  it('TeamTool names every team integration', () => {
    expect(union('TeamTool')).toEqual(TEAM_PLUGINS.map((p) => p.id).sort())
  })
})

describe('MCP config paths', () => {
  it.each(VALID_IDES)('%s: the adapter and getMcpConfigRelPath name the same file', async (ide) => {
    const adapter = await IDE_ADAPTERS[ide]()
    const configs = adapter.getManagedPaths().customizable.filter((p) => !p.endsWith('/'))
    expect(configs).toEqual([getMcpConfigRelPath(ide as IdeChoice)])
  })
})

/**
 * An integration's tools, by the name VS Code gives them.
 *
 * VS Code calls a server's tool set by its key in `mcp.json` lower-cased, with
 * each run of spaces turned into a hyphen, and compares a name in an agent's
 * `tools:` with it exactly; the Copilot agent ignores case. So the lower-case
 * name is the one both resolve. A name neither resolves is ignored without a
 * word: eight integrations gave agents names with no server in front, or
 * another server's, and six more the key as written (`GitHub/*`).
 */
describe('the MCP tools an integration gives an agent', () => {
  const toolSetOf = (key: string): string => key.toLowerCase().replace(/\s+/g, '-')
  const plugins = Object.values(PLUGINS).map((p) => [p.id, p] as const)

  it.each(plugins)('%s: every tool is named under its own server', (_id, plugin) => {
    const tools = Object.values(plugin.agentToolMap ?? {}).flat()
    if (!plugin.mcpServerKey) {
      expect(tools).toEqual([])
      return
    }
    const prefix = `${toolSetOf(plugin.mcpServerKey)}/`
    expect(tools.filter((t) => !t.startsWith(prefix) || !/^(?:\*|[\w-]+)$/.test(t.slice(prefix.length)))).toEqual([])
  })

  it.each(plugins.filter(([, p]) => p.mcpServerKey))('%s: its server key has no spaces', (_id, plugin) => {
    // The Copilot agent matches the key itself, spaces and all, where VS Code
    // matches it hyphenated: a key with a space has no one name for its tools.
    expect(plugin.mcpServerKey).toMatch(/^[\w-]+$/)
  })

  /**
   * The tools our agents use, as read in the package each integration pins.
   *
   * No target reports a tool its server does not have, so a guessed name looks
   * right for as long as nobody calls it: six of eight for Trello, and all five
   * for Next.js, whose names are its dev server's, called through `nextjs_call`.
   *
   * After a new pin or a new name: `npm pack <spec>` in an empty folder, read
   * what the server registers (do not run it), and correct the entry here.
   * Hosted servers and those the project installs have no package to read.
   */
  const READ_IN_PACKAGE: Record<string, string> = {
    '@contentful/mcp-server@1.23.2': `
      create_content_type create_entry create_environment create_locale create_tag delete_asset delete_content_type
      delete_entry delete_environment delete_locale get_asset get_content_type get_editor_interface get_entry
      get_initial_context get_locale get_org get_space list_assets list_content_types list_editor_interfaces
      list_environments list_locales list_orgs list_spaces list_tags publish_asset publish_content_type publish_entry
      search_entries unpublish_asset unpublish_content_type unpublish_entry update_asset update_content_type
      update_editor_interface update_entry update_locale upload_asset`,
    '@delorenj/mcp-server-trello@1.8.1': `
      add_card_to_list add_checklist_item add_comment create_checklist get_card get_cards_by_list_id get_lists
      list_boards move_card update_card_details`,
    '@masonator/coolify-mcp@3.7.0': `
      application_logs control deploy diagnose_app diagnose_server find_issues get_application
      get_infrastructure_overview list_applications restart_project_apps`,
    '@sentry/mcp-server@0.42.0': `
      analyze_issue_with_seer find_organizations find_projects get_sentry_resource search_events search_issues
      update_issue`,
    'next-devtools-mcp@0.4.0': 'nextjs_call nextjs_index',
    'resend-mcp@2.24.0': `
      cancel-email create-api-key create-broadcast create-contact create-domain create-webhook get-broadcast
      get-contact get-domain get-email get-webhook list-api-keys list-broadcasts list-contacts list-domains list-emails
      list-webhooks remove-api-key remove-contact remove-domain remove-webhook send-batch-emails send-broadcast
      send-email update-contact update-domain update-email update-webhook verify-domain`,
    'strapi-mcp@0.2.3': `
      connect_relation create_component create_content_type create_entry delete_content_type delete_entry
      disconnect_relation get_component_schema get_content_type_schema get_entries get_entry list_components
      list_content_types publish_entry unpublish_entry update_component update_content_type update_entry upload_media
      upload_media_from_path`,
  }

  it.each(plugins)('%s: a tool named alone is one its pinned package has', (_id, plugin) => {
    const named = [...new Set(Object.values(plugin.agentToolMap ?? {}).flat())]
      .map((t) => t.slice(t.indexOf('/') + 1))
      .filter((t) => t !== '*')
    const args = plugin.mcpConfig && 'args' in plugin.mcpConfig ? plugin.mcpConfig.args ?? [] : []
    const spec = args.find((a) => /.@\d/.test(a))
    if (!spec || named.length === 0) return
    expect(READ_IN_PACKAGE, `${spec} is not read yet`).toHaveProperty([spec])
    expect(named.sort()).toEqual(READ_IN_PACKAGE[spec].trim().split(/\s+/))
  })

  it("the Nx skill sends an agent to no tool `nx mcp` hides", () => {
    // Read in nx-mcp 0.25.5: `--minimal`, on unless someone turns it off,
    // removes these. `nx mcp` runs the newest nx-mcp, so there is no pin here.
    const hidden = /nx_(?:available_plugins|workspace_path|workspace|project_details|generators|generator_schema)\b/g
    const skill = readFileSync(join(import.meta.dirname, 'nx', 'skills', 'nx-workspace', 'SKILL.md'), 'utf8')
    expect(skill.match(hidden) ?? []).toEqual([])
  })
})
