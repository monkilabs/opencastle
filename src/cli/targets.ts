import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { VALID_IDES } from './adapters/index.js'
import { nearest } from './nearest.js'
import { resolveSources, type Layer } from './layers.js'
import { TEAM_CONFIG_REL, type TeamIssue } from './team-config.js'
import type { IdeChoice } from './types.js'

/**
 * Which assistants `init` compiles for, and who said so.
 *
 * Highest first: `init --ides`, the assistants the project's manifest already
 * records, the highest baseline that names `ides`, then detection. The flag
 * replaces the recorded set rather than adding to it, so the same command gives
 * the same files on a fresh clone, on a teammate's machine and in CI, whatever
 * config happens to be lying around in each.
 */

export function isIdeId(id: string): id is IdeChoice {
  return VALID_IDES.includes(id)
}

/** The ids, as the error for a wrong one lists them. */
function validIds(): string {
  return VALID_IDES.join(', ')
}

/**
 * `--ides claude-code,codex`, in the order given, each once. Null when the
 * flag is absent; an error, before anything is written, when it names no
 * assistant or one OpenCastle does not compile for. Given more than once, the
 * lists join.
 */
export function parseIdesFlag(args: readonly string[]): { ides: IdeChoice[] } | { error: string } | null {
  const ides: IdeChoice[] = []
  let seen = false
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') break
    if (args[i] !== '--ides') continue
    seen = true
    const value = args[i + 1]
    if (value === undefined || value.startsWith('-')) {
      return { error: `--ides needs a comma-separated list of assistant ids, e.g. --ides claude-code,codex. The ids are ${validIds()}` }
    }
    for (const raw of value.split(',')) {
      const id = raw.trim()
      if (id === '') continue
      if (!isIdeId(id)) {
        const hint = nearest(id, VALID_IDES, { ignoreCase: true })
        return { error: `--ides names "${id}", which is not an assistant id${hint ? ` (did you mean "${hint}"?)` : ''}. The ids are ${validIds()}` }
      }
      if (!ides.includes(id)) ides.push(id)
    }
    i++
  }
  if (!seen) return null
  if (ides.length === 0) {
    return { error: `--ides names no assistant. The ids are ${validIds()}` }
  }
  return { ides }
}

export interface BaselineTargets {
  ides: IdeChoice[]
  /** The baseline that named them, as `extends` does. */
  by: string
  /** Its config file, for messages. */
  where: string
}

/**
 * The `ides` of the highest baseline that names any. A baseline above another
 * replaces its list rather than adding to it, as it replaces an item of the
 * same name; the project's own layer is not asked, since its manifest is its
 * answer.
 */
export function baselineTargets(layers: readonly Layer[]): BaselineTargets | null {
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i]
    if (layer.kind !== 'baseline') continue
    const ides = (layer.config.ides ?? []).filter(isIdeId)
    if (ides.length === 0) continue
    return { ides: [...new Set(ides)], by: layer.id, where: layer.configFile ?? layer.id }
  }
  return null
}

/**
 * The team's sources before an assistant or an integration is chosen: what
 * the baselines say to compile for, and what is wrong with the sources. Only a
 * project with a `.opencastle/config.json` extends anything.
 *
 * `init` reads this before its first question. A baseline that named an id no
 * adapter has stopped it only after the plan and "Set this up?". Resolved with
 * no stack, which leaves nothing out, so an error here is one every stack has.
 */
export function readTeamTargets(pkgRoot: string, projectRoot: string): { targets: BaselineTargets | null; issues: TeamIssue[] } {
  if (!existsSync(join(projectRoot, TEAM_CONFIG_REL))) return { targets: null, issues: [] }
  const resolved = resolveSources({ pkgRoot, projectRoot })
  return { targets: baselineTargets(resolved.layers), issues: resolved.issues }
}

/** What the project's baselines say to compile for, or null. */
export function targetsFromBaselines(pkgRoot: string, projectRoot: string): BaselineTargets | null {
  return readTeamTargets(pkgRoot, projectRoot).targets
}
