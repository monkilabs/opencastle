import { readManifest, writeManifest } from './manifest.js'
import { TECH_PLUGINS, TEAM_PLUGINS, getSelectedSkillNames } from '../orchestrator/plugins/index.js'
import type { PluginConfig } from '../orchestrator/plugins/types.js'
import { nearest } from './nearest.js'
import { c, closePrompts } from './prompt.js'
import type { CliContext, Manifest, StackConfig, TechTool, TeamTool } from './types.js'

/**
 * Add an integration to an existing install, or take one out.
 *
 * Before this, the only way to pick up a tool you adopted after init was to
 * re-run the whole nine-screen selection via `update --reconfigure`. This edits
 * the manifest's stack and recompiles, so adopting a tool is one command, and
 * so is dropping it.
 */

const ADD_HELP = `
  npx opencastle add <integration>...

  Add an integration to this project and recompile the generated config: its
  skill, its MCP server, and the agents that may use it.

  Examples:
    npx opencastle add supabase
    npx opencastle add nextjs vercel sentry
    npx opencastle add --list

  Options:
    --list          Show every integration
    --dry-run       Show what it would add, and change nothing
    --help, -h      Show this help
`

const ALL: readonly PluginConfig[] = [...TECH_PLUGINS, ...TEAM_PLUGINS]
const isTeam = (id: string): boolean => TEAM_PLUGINS.some((p) => p.id === id)

function listIntegrations(): void {
  console.log(`\n  ${c.bold('Integrations')}\n`)
  console.log(`  ${c.dim('Stack')}`)
  for (const p of TECH_PLUGINS) {
    console.log(`    ${p.id.padEnd(16)} ${c.dim(p.name)}`)
  }
  console.log(`\n  ${c.dim('Team')}`)
  for (const p of TEAM_PLUGINS) {
    console.log(`    ${p.id.padEnd(16)} ${c.dim(p.name)}`)
  }
  console.log(`\n  ${c.dim('Add one with:')} ${c.cyan('npx opencastle add <name>')}\n`)
}

/** The names as ids, whatever their case; stops at one that is none, with what was probably meant. */
export function integrationsNamed(names: readonly string[], among: readonly string[] = ALL.map((p) => p.id)): string[] {
  const ids: string[] = []
  for (const name of names) {
    const lower = name.toLowerCase()
    const found = among.find((id) => id === lower) ?? ALL.find((p) => p.name.toLowerCase() === lower && among.includes(p.id))?.id
    if (!found) {
      const all = ALL.map((p) => p.id)
      const hint = nearest(name, among, { ignoreCase: true }) ?? (among.length < all.length && !all.includes(lower) ? nearest(name, all, { ignoreCase: true }) : null)
      const known = ALL.some((p) => p.id === lower)
      console.error(`\n  ${c.red('✗')} ${known ? `This project doesn't have the integration "${lower}".` : `There is no integration "${name}".`}${hint ? ` Did you mean ${hint}?` : ''}`)
      if (known) console.error(`  ${c.dim('It has:')} ${among.length > 0 ? among.join(', ') : 'none'}\n`)
      else console.error(`  ${c.dim('All of them:')} ${c.cyan('npx opencastle add --list')}\n`)
      closePrompts()
      process.exit(1)
    }
    if (!ids.includes(found)) ids.push(found)
  }
  return ids
}

/** What an integration brings: its skill and its MCP server. */
function brings(id: string): string {
  const plugin = ALL.find((p) => p.id === id)
  const parts = [
    ...getSelectedSkillNames([id]).map((skill) => `the skill ${skill}`),
    ...(plugin?.mcpServerKey ? [`the MCP server ${plugin.mcpServerKey}`] : []),
  ]
  return parts.join(', ') || 'its name in the agents and the skill matrix'
}

async function installedManifest(): Promise<Manifest> {
  const manifest = await readManifest(process.cwd())
  if (!manifest) {
    console.error(`\n  ${c.red('✗')} OpenCastle isn't set up here.`)
    console.error(`  ${c.dim('Run')} ${c.cyan('npx opencastle init')} ${c.dim('first.')}\n`)
    process.exit(1)
  }
  return manifest
}

/** The changed stack written, and every target compiled from it. */
async function recompile(pkgRoot: string, manifest: Manifest, stack: StackConfig): Promise<void> {
  manifest.stack = stack
  manifest.updatedAt = new Date().toISOString()
  await writeManifest(process.cwd(), manifest)
  console.log(`\n  ${c.dim('Recompiling…')}`)
  const { default: sync } = await import('./sync.js')
  await sync({ pkgRoot, args: ['--yes'] })
}

export default async function add({ pkgRoot, args }: CliContext): Promise<void> {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(ADD_HELP)
    return
  }

  if (args.includes('--list')) {
    listIntegrations()
    return
  }

  const names = args.filter((a) => !a.startsWith('--'))
  if (names.length === 0) {
    console.log(ADD_HELP)
    listIntegrations()
    return
  }

  const manifest = await installedManifest()
  const requested = integrationsNamed(names)
  const stack: StackConfig = manifest.stack ?? { ides: [], techTools: [], teamTools: [] }
  const has = (id: string): boolean => stack.techTools.includes(id as TechTool) || stack.teamTools.includes(id as TeamTool)
  const added = requested.filter((id) => !has(id))

  console.log(`\n  🏰 ${c.bold('OpenCastle add')}\n`)
  for (const id of requested) {
    if (added.includes(id)) console.log(`    ${c.green('+')} ${id} ${c.dim(`— ${brings(id)}`)}`)
    else console.log(`    ${c.dim('=')} ${c.dim(`${id} (already added)`)}`)
  }

  if (added.length === 0 || args.includes('--dry-run')) {
    console.log(`\n  ${c.dim(added.length === 0 ? 'Nothing to do.' : 'Nothing was written.')}\n`)
    closePrompts()
    return
  }

  for (const id of added) {
    if (isTeam(id)) stack.teamTools.push(id as TeamTool)
    else stack.techTools.push(id as TechTool)
  }
  await recompile(pkgRoot, manifest, stack)
}

/** `opencastle remove <integration>…`: the opposite of `add`. */
export async function removeIntegrations({ pkgRoot, args }: CliContext, names: readonly string[]): Promise<void> {
  const manifest = await installedManifest()
  const stack: StackConfig = manifest.stack ?? { ides: [], techTools: [], teamTools: [] }
  const ids = integrationsNamed(names, [...stack.techTools, ...stack.teamTools])

  console.log(`\n  🏰 ${c.bold('OpenCastle remove')}\n`)
  for (const id of ids) console.log(`    ${c.red('-')} ${id} ${c.dim(`— ${brings(id)}`)}`)
  if (args.includes('--dry-run')) {
    console.log(`\n  ${c.dim('Nothing was written.')}\n`)
    closePrompts()
    return
  }
  await recompile(pkgRoot, manifest, {
    ...stack,
    techTools: stack.techTools.filter((id) => !ids.includes(id)),
    teamTools: stack.teamTools.filter((id) => !ids.includes(id)),
  })
}
