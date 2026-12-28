import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readLock } from './lock.js'
import { isLessonRule } from './lessons-rules.js'

/**
 * Which files in a folder of rules OpenCastle wrote, and which are somebody's.
 *
 * `.cursor/rules/`, `.windsurf/rules/` and `.github/instructions/` are where
 * their assistants tell people to put rules, so a project often has some before
 * OpenCastle comes. The folders used to count as generated output, whole: the
 * first `sync` deleted a team's own rules, and `uninstall` did too. A rule is
 * OpenCastle's only when a source of that name was compiled, now or before.
 */

/** Every instruction file a release has shipped, or writes by itself. */
const SHIPPED = new Set(['general', 'ai-optimization', 'project'])
/** Folders inside a rules folder that OpenCastle makes. Nobody else has a reason to. */
const FOLDERS = new Set(['agents', 'agent-workflows', 'prompts', 'skills'])
const MARKER = /managed by OpenCastle|OpenCastle managed|(?:generated|written) by OpenCastle/i

/** `rel` is relative to the project, with forward slashes; `folder` ends in one. */
export function isCompiledRule(rel: string, folder: string, projectRoot: string): boolean {
  if (isLessonRule(rel)) return true
  const [first, ...deeper] = rel.slice(folder.length).split('/')
  if (deeper.length > 0) return FOLDERS.has(first)
  const name = first.replace(/(\.instructions)?\.(md|mdc)$/, '')
  if (SHIPPED.has(name)) return true
  const lock = readLock(projectRoot)
  const key = `instructions/${name}`
  if (key in (lock?.content ?? {}) || key in (lock?.excluded ?? {})) return true
  try {
    return MARKER.test(readFileSync(join(projectRoot, rel), 'utf8'))
  } catch {
    return false
  }
}
