import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { INDEX_BUDGET_TOKENS, renderIndex, renderLesson, type Lesson } from './lessons.js'
import {
  LESSON_RULES,
  RULE_TITLE_MAX,
  isLessonRule,
  lessonRulesDrift,
  lessonsRuleCoverage,
  lessonsRuleOverflow,
  lessonsRuleOverflowNotice,
  refreshLessons,
  renderLessonsRule,
  ruleTitle,
  writeLessonRules,
} from './lessons-rules.js'

const lesson = (over: Partial<Lesson> = {}): Omit<Lesson, 'file'> => ({
  id: '2026-10-07-quote-paths',
  title: 'Quote paths with spaces',
  category: 'terminal',
  severity: 'medium',
  added: '2026-10-07',
  citations: [],
  status: 'active',
  body: 'Unquoted paths break.',
  ...over,
})

describe('the lessons every assistant loads', () => {
  let dir: string
  const addLesson = (l: Omit<Lesson, 'file'>): void => {
    mkdirSync(join(dir, '.opencastle', 'lessons'), { recursive: true })
    writeFileSync(join(dir, '.opencastle', 'lessons', `${l.id}.md`), renderLesson(l))
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'oc-lessons-rules-'))
    mkdirSync(join(dir, '.opencastle'), { recursive: true })
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('lists the active lessons in each assistant’s own always-on form, and none for a root-file-only one', () => {
    const lessons: Lesson[] = [
      { ...lesson(), file: '2026-10-07-quote-paths.md' },
      { ...lesson({ id: 'old', title: 'Merged long ago', status: 'archived', mergedInto: 'skills/x' }), file: 'old.md' },
    ]
    const vscode = renderLessonsRule('vscode', lessons) ?? ''
    expect(vscode.startsWith("---\napplyTo: '**'\n---\n")).toBe(true)
    expect(vscode).toContain('- **Quote paths with spaces** — `medium`, terminal · `.opencastle/lessons/2026-10-07-quote-paths.md`')
    expect(vscode).not.toContain('Merged long ago')
    expect(renderLessonsRule('claude-code', lessons)?.startsWith('<!--')).toBe(true)
    expect(renderLessonsRule('cursor', lessons)).toContain('alwaysApply: true')
    expect(renderLessonsRule('windsurf', lessons)).toContain('trigger: always_on')
    expect(renderLessonsRule('codex', lessons)).toBeNull()
  })

  it('writes what differs, and holds each file to the lessons', () => {
    addLesson(lesson())
    expect(writeLessonRules(dir, ['claude-code', 'vscode', 'codex'])).toEqual([LESSON_RULES['claude-code'].path, LESSON_RULES.vscode.path])
    expect(writeLessonRules(dir, ['claude-code', 'vscode'])).toEqual([])
    expect(lessonRulesDrift(dir, ['claude-code', 'vscode'])).toEqual([])
    addLesson(lesson({ id: '2026-10-08-ci-flag', title: 'Set CI=1 before the build' }))
    expect(lessonRulesDrift(dir, ['claude-code', 'vscode']).map((d) => d.path)).toEqual([LESSON_RULES['claude-code'].path, LESSON_RULES.vscode.path])
  })

  it('refreshes the index and the rules of the assistants the manifest names, in one call', () => {
    writeFileSync(join(dir, '.opencastle', 'manifest.json'), JSON.stringify({ version: '1.8.0', ides: ['vscode'] }))
    addLesson(lesson())
    refreshLessons(join(dir, '.opencastle'))
    expect(readFileSync(join(dir, '.opencastle', 'LESSONS-LEARNED.md'), 'utf8')).toContain('Quote paths with spaces')
    expect(readFileSync(join(dir, LESSON_RULES.vscode.path), 'utf8')).toContain('Quote paths with spaces')
    expect(lessonRulesDrift(dir, ['vscode'])).toEqual([])
  })

  it('knows its own paths, which the compile does not produce', () => {
    expect(isLessonRule('.github/instructions/opencastle-lessons.instructions.md')).toBe(true)
    expect(isLessonRule('./.cursor/rules/opencastle-lessons.mdc')).toBe(true)
    expect(isLessonRule('.github/instructions/general.instructions.md')).toBe(false)
  })
})

describe('the lessons rule’s budget', () => {
  // A title of about the length memory descriptions reach, and a body that
  // never shows: only titles and paths go into the rule.
  const many = (n: number, over: Partial<Lesson> = {}): Lesson[] =>
    Array.from({ length: n }, (_, i) => {
      const day = String(1 + (i % 28)).padStart(2, '0')
      const month = String(1 + Math.floor(i / 28)).padStart(2, '0')
      const id = `2026-${month}-${day}-quirk-${String(i).padStart(3, '0')}`
      return {
        ...lesson({ id, title: `The build needs one more environment variable set, quirk number ${i}`, added: `2026-${month}-${day}` }),
        ...over,
        id,
        file: `${id}.md`,
      }
    })
  const body = (text: string): string => text.replace(/^---\n[\s\S]*?\n---\n\n/, '')
  const listed = (text: string): string[] => [...text.matchAll(/`\.opencastle\/lessons\/([^`]+)\.md`/g)].map((m) => m[1])

  it('lists every lesson, newest first, while they fit', () => {
    const lessons = many(5)
    const text = renderLessonsRule('claude-code', lessons) ?? ''
    expect(listed(text)).toEqual(lessons.map((l) => l.id).reverse())
    expect(text).not.toContain('LESSONS-LEARNED.md')
    expect(lessonsRuleCoverage(lessons)).toEqual({ listed: 5, omitted: 0 })
  })

  it('lists every high lesson first, then the newest others within the budget, and points to the index for the rest', () => {
    const lessons = [...many(120), ...many(3, { severity: 'high', added: '2025-01-01' }).map((l) => ({ ...l, id: `old-high-${l.id}`, file: `old-high-${l.file}` }))]
    const text = renderLessonsRule('claude-code', lessons) ?? ''
    const ids = listed(text)
    // The high lessons, though older than every other, come first.
    expect(ids.slice(0, 3).every((id) => id.startsWith('old-high-'))).toBe(true)
    const others = lessons.filter((l) => l.severity !== 'high').sort((a, b) => (a.added < b.added ? 1 : a.added > b.added ? -1 : 0))
    const shown = ids.slice(3)
    expect(shown.length).toBeGreaterThan(10)
    expect(shown.length).toBeLessThan(others.length)
    // Newest first, and none older than one left out.
    expect(shown).toEqual(others.slice(0, shown.length).map((l) => l.id))
    const omitted = others.length - shown.length
    expect(text.trimEnd().split('\n').at(-1)).toBe(
      `${omitted} older lessons are only in \`.opencastle/LESSONS-LEARNED.md\`: search it for your task’s area before you start.`,
    )
    expect(lessonsRuleCoverage(lessons)).toEqual({ listed: 3 + shown.length, omitted })
    // Within INDEX_BUDGET_TOKENS by the chars/4 estimate, and full: one more
    // line of about 35 tokens would not have fitted.
    const tokens = Math.ceil(body(text).length / 4)
    expect(tokens).toBeLessThanOrEqual(INDEX_BUDGET_TOKENS)
    expect(tokens).toBeGreaterThan(INDEX_BUDGET_TOKENS - 40)
  })

  it('lists every high lesson even past the budget, and none of the others', () => {
    const lessons = [...many(150, { severity: 'high' }), ...many(2).map((l) => ({ ...l, id: `low-${l.id}`, file: `low-${l.file}` }))]
    const text = renderLessonsRule('vscode', lessons) ?? ''
    expect(listed(text)).toHaveLength(150)
    expect(text).toContain('2 older lessons are only in')
    expect(lessonsRuleCoverage(lessons)).toEqual({ listed: 150, omitted: 2 })
  })

  it('says one older lesson in the singular', () => {
    const lessons = [...many(150, { severity: 'high' }), { ...lesson({ id: 'one-left' }), file: 'one-left.md' }]
    expect(renderLessonsRule('claude-code', lessons)).toContain('1 older lesson is only in `.opencastle/LESSONS-LEARNED.md`')
  })

  it('lists the same lessons for every assistant, whatever its frontmatter', () => {
    const lessons = many(120)
    const rules = Object.keys(LESSON_RULES).map((ide) => body(renderLessonsRule(ide, lessons) ?? ''))
    expect(new Set(rules).size).toBe(1)
  })

  it('cuts a long title at the last word before 160 characters, and the index keeps it whole', () => {
    const long = `${'Every memory description becomes a lesson title, '.repeat(6)}and this one runs on.`
    expect(long.length).toBeGreaterThan(RULE_TITLE_MAX)
    const shown = ruleTitle(long)
    expect(shown.length).toBeLessThanOrEqual(RULE_TITLE_MAX)
    expect(shown.endsWith('…')).toBe(true)
    // At a word boundary, with the trailing comma dropped.
    expect(long.startsWith(shown.slice(0, -1))).toBe(true)
    expect(long[shown.length - 1]).toMatch(/[ ,]/)
    expect(shown).toBe(`${'Every memory description becomes a lesson title, '.repeat(3)}Every memory…`)
    // A comma or dash before the cut goes with it.
    expect(ruleTitle(`${'a'.repeat(150)}, ${'b'.repeat(20)}`)).toBe(`${'a'.repeat(150)}…`)
    expect(ruleTitle('Short\n  title')).toBe('Short title')
    expect(ruleTitle('x'.repeat(170))).toBe(`${'x'.repeat(RULE_TITLE_MAX - 1)}…`)

    const l = { ...lesson({ title: long }), file: '2026-10-07-quote-paths.md' }
    expect(renderLessonsRule('claude-code', [l])).toContain(`**${shown}**`)
    expect(renderIndex([l])).toContain(long)
  })

  describe('in a project', () => {
    let dir: string
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'oc-lessons-budget-'))
      mkdirSync(join(dir, '.opencastle', 'lessons'), { recursive: true })
      for (const l of many(120)) writeFileSync(join(dir, '.opencastle', 'lessons', l.file), renderLesson(l))
    })
    afterEach(() => rmSync(dir, { recursive: true, force: true }))

    it('writes the budgeted rule, and the drift check agrees with it', () => {
      expect(writeLessonRules(dir, ['claude-code', 'cursor'])).toHaveLength(2)
      expect(lessonRulesDrift(dir, ['claude-code', 'cursor'])).toEqual([])
      expect(readFileSync(join(dir, LESSON_RULES['claude-code'].path), 'utf8')).toContain('older lessons are only in')
    })

    it('reports what the rule leaves out, only for assistants that load one, with the fix', () => {
      const overflow = lessonsRuleOverflow(dir, ['codex', 'claude-code'])
      expect(overflow?.omitted).toBeGreaterThan(0)
      expect(overflow!.listed + overflow!.omitted).toBe(120)
      expect(lessonsRuleOverflow(dir, ['codex'])).toBeNull()
      const notice = lessonsRuleOverflowNotice(overflow!)
      expect(notice.detail).toContain(`leaves out ${overflow!.omitted} older ones`)
      expect(notice.detail).toContain('.opencastle/LESSONS-LEARNED.md')
      expect(notice.fix).toBe('Merge the lessons that recur into the skill or file they are about, then run npx opencastle lesson archive <id> --into <file>.')
    })

    it('reports nothing while every lesson fits', () => {
      rmSync(join(dir, '.opencastle', 'lessons'), { recursive: true })
      mkdirSync(join(dir, '.opencastle', 'lessons'))
      for (const l of many(3)) writeFileSync(join(dir, '.opencastle', 'lessons', l.file), renderLesson(l))
      expect(lessonsRuleOverflow(dir, ['claude-code'])).toBeNull()
    })
  })
})
