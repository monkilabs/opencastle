import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  INDEX_BUDGET_TOKENS,
  LESSONS_DIR,
  LESSONS_INDEX,
  estimateTokens,
  newestFirst,
  readLessons,
  syncLessons,
  type Lesson,
  type LessonsSync,
} from './lessons.js'

/**
 * The team's lessons, in a file each assistant loads before every task on its
 * own.
 *
 * Lessons used to reach agents through a sentence in their instructions —
 * "read the index before you start" — which an agent follows when it decides
 * to. Project facts stopped depending on that by being compiled into what
 * every assistant loads; this does the same for lessons, through the place
 * each assistant loads rules from with no instruction at all: Claude Code's
 * `.claude/rules/` (a rule with no `paths` loads at launch), VS Code's
 * instructions with `applyTo: '**'`, and Cursor's and Windsurf's always-on
 * rules. Codex, OpenCode and Antigravity have one root file and no such place;
 * their agents still read the index by instruction.
 *
 * The file is derived from the lessons, like the index, so whatever writes a
 * lesson — `opencastle lesson`, `promote memory`, a convoy run, `sync` —
 * rewrites it at once, and `sync --check` holds it to the lessons, not to the
 * compile.
 *
 * Unlike the index, it has a budget. It used to list every active lesson, and
 * one project's rule grew to over a hundred of them, many with titles
 * hundreds of characters long, paid for on every task.
 */

export const LESSON_RULES: Readonly<Record<string, { path: string; frontmatter: string }>> = {
  'claude-code': { path: '.claude/rules/opencastle-lessons.md', frontmatter: '' },
  vscode: { path: '.github/instructions/opencastle-lessons.instructions.md', frontmatter: "---\napplyTo: '**'\n---\n\n" },
  cursor: {
    path: '.cursor/rules/opencastle-lessons.mdc',
    frontmatter: '---\ndescription: "What this team learned the hard way. Read before any task."\nalwaysApply: true\n---\n\n',
  },
  windsurf: { path: '.windsurf/rules/opencastle-lessons.md', frontmatter: '---\ntrigger: always_on\n---\n\n' },
}

/** True for a path one of these files sits at, which the compile does not produce. */
export function isLessonRule(rel: string): boolean {
  const norm = rel.replace(/\\/g, '/').replace(/^\.\//, '')
  return Object.values(LESSON_RULES).some((r) => r.path === norm)
}

/** The longest title the rule shows. The index keeps every title whole. */
export const RULE_TITLE_MAX = 160

/**
 * A title as the rule shows it: one line, and past RULE_TITLE_MAX characters
 * cut at the last word that fits, ending in "…". A memory's description
 * becomes its lesson's title, and those run to several hundred characters.
 */
export function ruleTitle(title: string): string {
  const one = title.replace(/\s+/g, ' ').trim()
  if (one.length <= RULE_TITLE_MAX) return one
  // One character is kept for the ellipsis.
  const space = one.lastIndexOf(' ', RULE_TITLE_MAX - 1)
  const kept = (space > 0 ? one.slice(0, space) : one.slice(0, RULE_TITLE_MAX - 1)).replace(/[\s,;:\-–—(]+$/, '')
  return `${kept || one.slice(0, RULE_TITLE_MAX - 1)}…`
}

const HEADER = [
  '<!-- Written by OpenCastle from .opencastle/lessons/ — edit the lessons, not this file. -->',
  '',
  '# Team lessons',
  '',
  'What agents on this team confirmed the hard way. They are reviewed in pull requests, like code.',
  'Before a task, open the lessons that touch it.',
  '',
]

function entry(l: Lesson): string {
  return `- **${ruleTitle(l.title)}** — \`${l.severity}\`, ${l.category} · \`.opencastle/${LESSONS_DIR}/${l.file}\``
}

function leftOut(count: number): string {
  return (
    `${count} older ${count === 1 ? 'lesson is' : 'lessons are'} only in \`.opencastle/${LESSONS_INDEX}\`: ` +
    'search it for your task’s area before you start.'
  )
}

/**
 * The rule's lines after its frontmatter, and how many active lessons it
 * lists and leaves out.
 *
 * Every assistant loads the rule before every task, so it is held to the
 * index's budget. Every `high` lesson is listed whatever it costs; then the
 * others, newest first, while the rule stays within the budget. The ones left
 * out are still in the index, which the rule's last line points to. The
 * budget counts the rule without its frontmatter, so every assistant's rule
 * lists the same lessons.
 */
function composeRule(lessons: Lesson[]): { lines: string[]; listed: number; omitted: number } {
  const active = lessons.filter((l) => l.status === 'active').sort(newestFirst)
  const high = active.filter((l) => l.severity === 'high')
  const rest = active.filter((l) => l.severity !== 'high')
  const lines = [...HEADER]
  if (active.length === 0) lines.push('No lessons yet.')
  lines.push(...high.map(entry))
  // The text is the lines joined and ended by a newline, so a line adds its
  // length and one; the closing note adds a blank line as well.
  let chars = lines.join('\n').length + 1
  let shown = 0
  for (const l of rest) {
    const next = chars + entry(l).length + 1
    const remaining = rest.length - shown - 1
    const note = remaining > 0 ? 1 + leftOut(remaining).length + 1 : 0
    if (estimateTokens(next + note) > INDEX_BUDGET_TOKENS) break
    chars = next
    shown++
  }
  lines.push(...rest.slice(0, shown).map(entry))
  const omitted = rest.length - shown
  if (omitted > 0) lines.push('', leftOut(omitted))
  return { lines, listed: high.length + shown, omitted }
}

/**
 * The rule's text: every active `high` lesson, then the others newest first
 * while the rule stays within INDEX_BUDGET_TOKENS, each by title and path.
 */
export function renderLessonsRule(ide: string, lessons: Lesson[]): string | null {
  const rule = LESSON_RULES[ide]
  if (!rule) return null
  return `${rule.frontmatter}${composeRule(lessons).lines.join('\n')}\n`
}

/** How many active lessons the rule lists, and how many it leaves to the index alone. */
export function lessonsRuleCoverage(lessons: Lesson[]): { listed: number; omitted: number } {
  const { listed, omitted } = composeRule(lessons)
  return { listed, omitted }
}

/**
 * What the rule leaves out in this project, or null when it lists every
 * active lesson or none of the project's assistants loads a rule.
 */
export function lessonsRuleOverflow(projectRoot: string, ides: readonly string[]): { listed: number; omitted: number } | null {
  if (!ides.some((ide) => LESSON_RULES[ide])) return null
  const coverage = lessonsRuleCoverage(readLessons(join(projectRoot, '.opencastle')).lessons)
  return coverage.omitted > 0 ? coverage : null
}

/**
 * What `promote memory` and `sync` tell the person running them when the rule
 * leaves lessons out. The hook's run says nothing — a session ending reaches
 * nobody — so these are the places a person sees it.
 */
export function lessonsRuleOverflowNotice(overflow: { listed: number; omitted: number }): { detail: string; fix: string } {
  const { listed, omitted } = overflow
  return {
    detail:
      `The lessons rule agents load before every task lists ${listed} ${listed === 1 ? 'lesson' : 'lessons'} and leaves out ` +
      `${omitted} older ${omitted === 1 ? 'one' : 'ones'}, to stay within about ${INDEX_BUDGET_TOKENS.toLocaleString('en-US')} tokens; ` +
      `agents find ${omitted === 1 ? 'it' : 'them'} only by searching .opencastle/${LESSONS_INDEX}.`,
    fix: 'Merge the lessons that recur into the skill or file they are about, then run npx opencastle lesson archive <id> --into <file>.',
  }
}

/** The assistants this project compiles for, from its manifest. */
export function manifestIdes(projectRoot: string): string[] {
  try {
    const manifest = JSON.parse(readFileSync(join(projectRoot, '.opencastle', 'manifest.json'), 'utf8')) as { ides?: unknown }
    return Array.isArray(manifest.ides) ? manifest.ides.filter((i): i is string => typeof i === 'string') : []
  } catch {
    return []
  }
}

/** Write each assistant's lessons rule that differs from the lessons; returns the paths written. */
export function writeLessonRules(projectRoot: string, ides: readonly string[]): string[] {
  const { lessons } = readLessons(join(projectRoot, '.opencastle'))
  const written: string[] = []
  for (const ide of ides) {
    const text = renderLessonsRule(ide, lessons)
    if (text === null) continue
    const abs = join(projectRoot, LESSON_RULES[ide].path)
    let current: string | null = null
    try {
      current = readFileSync(abs, 'utf8')
    } catch {
      current = null
    }
    if (current === text) continue
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, text)
    written.push(LESSON_RULES[ide].path)
  }
  return written
}

/** Each assistant's lessons rule that is missing or no longer matches the lessons. */
export function lessonRulesDrift(projectRoot: string, ides: readonly string[]): Array<{ ide: string; path: string; detail: string }> {
  const { lessons } = readLessons(join(projectRoot, '.opencastle'))
  const out: Array<{ ide: string; path: string; detail: string }> = []
  for (const ide of ides) {
    const text = renderLessonsRule(ide, lessons)
    if (text === null) continue
    const rel = LESSON_RULES[ide].path
    const abs = join(projectRoot, rel)
    if (!existsSync(abs)) {
      out.push({ ide, path: rel, detail: 'the lessons rule this assistant loads is missing' })
      continue
    }
    let current = ''
    try {
      current = readFileSync(abs, 'utf8')
    } catch {
      current = ''
    }
    if (current !== text) out.push({ ide, path: rel, detail: 'no longer lists the lessons in .opencastle/lessons/' })
  }
  return out
}

/**
 * Rewrite everything derived from the lessons: the index agents read, and each
 * assistant's rule. What every writer of a lesson calls instead of the index
 * alone, so the two can never disagree.
 */
export function refreshLessons(customizationsDir: string): LessonsSync {
  const outcome = syncLessons(customizationsDir)
  const projectRoot = dirname(customizationsDir)
  writeLessonRules(projectRoot, manifestIdes(projectRoot))
  return outcome
}
