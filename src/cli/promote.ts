import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { checkSkill } from './agent-plugin.js'
import { LESSONS_DIR, newLessonId, newestFirst, readLessons, renderLesson, today, type Lesson } from './lessons.js'
import { lessonsRuleOverflow, lessonsRuleOverflowNotice, manifestIdes, refreshLessons } from './lessons-rules.js'
import { memoryKey, readMemoryDir, readRepositoryMemory, type MemoryCandidate, type MemorySource } from './memory-sources.js'
import { scanForSecrets } from './secret-scan.js'
import { getOrchestratorRoot } from './copy.js'
import { c } from './prompt.js'
import type { CliContext } from './types.js'

/**
 * `opencastle promote`: what one person's assistant learned, made the team's.
 *
 * Knowledge starts personal. A developer writes a skill for their own
 * assistant, or the assistant remembers a correction it was given — Claude
 * Code, VS Code and Codex keep those on one machine, in one person's home
 * directory, and no teammate's agent ever sees them (memory-sources.ts). Productboard's Spark
 * draws the same line between personal and workspace skills, and makes the
 * step between them an explicit promotion after the author has tried it.
 *
 * This is that step. A skill is checked against the Agent Skills spec and
 * scanned for credentials, then copied into the team's sources — this
 * repository's `.opencastle/`, or a baseline every repository extends — where
 * the next sync compiles it into every assistant. A memory becomes a lesson
 * file. Either way it lands as a change in the working tree, and the pull
 * request that commits it is where the team says yes.
 */

const HELP = `
  npx opencastle promote <skill|memory> [name|path] [options]

  Make what one person's assistant learned the team's: copy it into the
  team's sources, where the next sync compiles it into every assistant.

  skill <name|path>   A skill you use yourself, found by name in your personal
                      skill directories (~/.claude/skills, ~/.agents/skills,
                      ~/.codex/skills, ~/.cursor/skills, ~/.copilot/skills) or
                      given as a path. It is checked against the Agent Skills
                      spec and for credentials, then copied to
                      .opencastle/skills/<name>/ — or with --to, into a
                      baseline or Agent Plugin every repository extends.
  memory              What your assistant remembered about this repository,
                      written as lessons in .opencastle/lessons/: Claude
                      Code's auto memory (corrections and project notes),
                      VS Code's repository memory (Copilot Chat), and the
                      Codex memories whose directory is this repository.
                      Memories about you, credentials, and ones already
                      promoted are left out; a memory edited since it was
                      promoted updates its lesson in place. Your home
                      directory is written as ~. Cursor keeps its memories
                      on its servers and Copilot Memory lives on GitHub;
                      neither can be read.

  Options:
    --to <dir>      skill: a baseline or Agent Plugin directory to put it in
    --from <dir>    memory: read memory files from this directory instead
    --force         skill: replace a team skill with the same name
    --dry-run       Say what would be written, and write nothing
    --json          memory: one line of JSON and exit 0, as the assistants'
                    memory hooks run it
    --help, -h      Show this help
`

function fail(message: string): never {
  console.error(`  ${c.red('✗')} ${message}`)
  process.exit(1)
}

function flag(args: string[], name: string): string | undefined {
  const at = args.indexOf(name)
  if (at === -1) return undefined
  const v = args[at + 1]
  if (!v || v.startsWith('--')) fail(`${name} needs a value`)
  return v
}

function home(): string {
  return process.env.HOME || homedir()
}

function tilde(path: string): string {
  const h = home()
  return path === h ? '~' : path.startsWith(`${h}/`) ? `~${path.slice(h.length)}` : path
}

function projectRootFrom(cwd: string): string {
  let dir = cwd
  for (;;) {
    if (existsSync(join(dir, '.opencastle'))) return dir
    const parent = dirname(dir)
    if (parent === dir) return cwd
    dir = parent
  }
}

/** Every file under a directory, relative to it. */
function filesIn(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string, prefix: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name), `${prefix}${e.name}/`)
      else if (e.isFile()) out.push(`${prefix}${e.name}`)
    }
  }
  walk(dir, '')
  return out
}

// ── skill ─────────────────────────────────────────────────────

/**
 * Where assistants keep a person's own skills.
 *
 * Claude Code's and Codex's under their config homes when those are moved:
 * `promote memory` read `CLAUDE_CONFIG_DIR` and this did not, so one person's
 * memories and skills were looked for in two different places.
 */
export function personalSkillDirs(): string[] {
  const h = home()
  const claude = process.env.CLAUDE_CONFIG_DIR || join(h, '.claude')
  const codex = process.env.CODEX_HOME || join(h, '.codex')
  return [
    join(claude, 'skills'),
    join(h, '.agents', 'skills'),
    join(codex, 'skills'),
    join(h, '.cursor', 'skills'),
    join(h, '.copilot', 'skills'),
  ]
}

function findSkill(ref: string, cwd: string): string {
  const asPath = resolve(cwd, ref.replace(/^~(?=\/|$)/, home()))
  if (ref.includes('/') || ref.startsWith('.')) {
    if (existsSync(join(asPath, 'SKILL.md'))) return asPath
    fail(`${ref} is not a skill directory — it has no SKILL.md`)
  }
  const found = personalSkillDirs().map((d) => join(d, ref)).filter((d) => existsSync(join(d, 'SKILL.md')))
  if (found.length === 0) {
    fail(`no skill named ${ref} in ${personalSkillDirs().map(tilde).join(', ')} — give its path instead`)
  }
  if (found.length > 1) {
    const differ = new Set(found.map((d) => createHash('sha256').update(readFileSync(join(d, 'SKILL.md'))).digest('hex'))).size > 1
    if (differ) fail(`${ref} is in ${found.map(tilde).join(' and ')}, and they differ — give the path of the one to promote`)
  }
  return found[0]
}

/** The `skills/` directory of a baseline or Agent Plugin. */
function skillsDirOf(target: string): string {
  const pkgFile = join(target, 'package.json')
  if (existsSync(pkgFile)) {
    try {
      const baseline = (JSON.parse(readFileSync(pkgFile, 'utf8')) as { opencastle?: { baseline?: unknown } }).opencastle?.baseline
      if (typeof baseline === 'string') return join(resolve(target, baseline), 'skills')
    } catch {
      // Not ours to judge here; the copy below names the directory it used.
    }
  }
  if (existsSync(join(target, 'plugin.json')) || existsSync(join(target, 'config.json'))) return join(target, 'skills')
  fail(`${target} is neither a baseline nor an Agent Plugin — it has no package.json declaring a baseline, no plugin.json and no config.json`)
}

function promoteSkill(pkgRoot: string, args: string[], dryRun: boolean): void {
  const ref = args.find((a, i) => !a.startsWith('--') && !['--to', '--from'].includes(args[i - 1]))
  if (!ref) fail('promote skill needs the skill — its name, or the path to its directory')
  const cwd = process.cwd()
  const source = findSkill(ref, cwd)
  const name = basename(source)

  const skill = checkSkill(source)
  if (skill.errors.length > 0) {
    for (const e of skill.errors) console.error(`  ${c.red('✗')} ${e.replace(/^skills\//, `${tilde(dirname(source))}/`)}`)
    fail('fix it where it is, then promote it — every assistant that follows the Agent Skills spec would skip it as it stands')
  }
  for (const w of skill.warnings) console.log(`  ${c.yellow('!')} ${c.dim(w)}`)

  for (const rel of filesIn(source)) {
    let text: string
    try {
      text = readFileSync(join(source, rel), 'utf8')
    } catch {
      continue
    }
    const scan = scanForSecrets(text, rel)
    if (!scan.clean) {
      const f = scan.findings[0]
      fail(`${name}/${rel} line ${f.line} holds what looks like a ${f.pattern} — the team's sources are committed, so take it out first`)
    }
  }

  const to = flag(args, '--to')
  const projectRoot = projectRootFrom(cwd)
  const destSkills = to ? skillsDirOf(resolve(cwd, to)) : join(projectRoot, '.opencastle', 'skills')
  if (!to && !existsSync(join(projectRoot, '.opencastle'))) fail('no .opencastle/ here — run npx opencastle init first, or promote it into a baseline with --to <dir>')
  const dest = join(destSkills, name)
  const shown = relative(cwd, dest) || '.'
  if (existsSync(dest) && !args.includes('--force')) {
    fail(`${shown} already exists — compare them, then pass --force to replace it`)
  }
  const core = existsSync(join(getOrchestratorRoot(pkgRoot), 'skills', name))

  if (dryRun) {
    console.log(`  [dry-run] Would copy ${tilde(source)} to ${shown}/ (${filesIn(source).length} file(s))`)
    return
  }
  mkdirSync(destSkills, { recursive: true })
  cpSync(source, dest, { recursive: true, force: true })
  console.log(`\n  ${c.green('✓')} Promoted ${c.bold(name)} from ${tilde(source)} to ${shown}/`)
  if (core) console.log(`  ${c.yellow('!')} OpenCastle ships a skill of that name; this one replaces it for everyone it reaches`)
  console.log(
    to
      ? `  ${c.dim('Next:')} ${c.cyan(`npx opencastle baseline check ${relative(cwd, resolve(cwd, to)) || '.'}`)}${c.dim(', then publish a new version.')}\n`
      : `  ${c.dim('Next:')} ${c.cyan('npx opencastle sync')} ${c.dim('compiles it into every assistant; commit it, and the pull request is where the team agrees.')}\n`,
  )
}

// ── memory ────────────────────────────────────────────────────

export { claudeMemoryDir } from './memory-sources.js'

/** What `promote memory` does with one memory. */
type MemoryPlan =
  /** A lesson records its exact source: it has not changed since. */
  | { kind: 'unchanged' }
  | { kind: 'new' }
  /** A lesson written from an earlier version of it: rewritten in place. */
  | { kind: 'update'; lesson: Lesson }
  /** Its lesson was merged into a skill or file, which is where it changes now. */
  | { kind: 'archived'; lesson: Lesson }

/** An older lesson from the same memory as the one kept, written before lessons were updated in place. */
interface Duplicate {
  lesson: Lesson
  of: Lesson
}

/**
 * What to do with each memory, and the duplicate lessons to report.
 *
 * A memory's source ends in a hash of its text, so the source alone sees an
 * edited memory as a new one, and every edit used to write another lesson. Its
 * key — the source without the hash — finds the lesson an earlier version
 * became, which is updated instead. Lessons from before that share a key are
 * duplicates: the newest active one is kept, and the others are reported so
 * someone can archive them.
 */
function planMemories(sources: MemorySource[], lessons: Lesson[]): { plans: Map<MemoryCandidate, MemoryPlan>; duplicates: Map<MemoryCandidate, Duplicate[]> } {
  const byKey = new Map<string, Lesson[]>()
  for (const l of [...lessons].sort(newestFirst)) {
    if (!l.source) continue
    const key = memoryKey(l.source)
    byKey.set(key, [...(byKey.get(key) ?? []), l])
  }
  const candidates = sources.flatMap((s) => s.candidates)
  const plans = new Map<MemoryCandidate, MemoryPlan>()
  // Each lesson belongs to one memory. One assistant can keep two stores for a
  // folder, each with a file of the same name, and those must not take turns
  // rewriting one lesson.
  const claimed = new Set<Lesson>()
  const kept = new Map<string, { memory: MemoryCandidate; lesson: Lesson }>()
  const claim = (memory: MemoryCandidate, lesson: Lesson): void => {
    claimed.add(lesson)
    const key = memoryKey(memory.source)
    if (!kept.has(key)) kept.set(key, { memory, lesson })
  }
  // Unchanged memories first, wherever they are in the list: the lesson that
  // records a memory's exact source is that memory's, and no other's to update.
  for (const memory of candidates) {
    const exact = (byKey.get(memoryKey(memory.source)) ?? []).find((l) => l.source === memory.source)
    if (!exact) continue
    plans.set(memory, { kind: 'unchanged' })
    claim(memory, exact)
  }
  const planned = new Set<string>()
  for (const memory of candidates) {
    if (plans.has(memory)) continue
    // The same memory twice in one run, from two stores: one lesson.
    if (planned.has(memory.source)) {
      plans.set(memory, { kind: 'unchanged' })
      continue
    }
    planned.add(memory.source)
    const same = byKey.get(memoryKey(memory.source)) ?? []
    const earlier = same.find((l) => l.status === 'active' && !claimed.has(l))
    if (earlier) {
      plans.set(memory, { kind: 'update', lesson: earlier })
      claim(memory, earlier)
      continue
    }
    const archived = same.find((l) => l.status === 'archived')
    if (archived && !same.some((l) => l.status === 'active')) plans.set(memory, { kind: 'archived', lesson: archived })
    else plans.set(memory, { kind: 'new' })
  }
  const duplicates = new Map<MemoryCandidate, Duplicate[]>()
  for (const [key, { memory, lesson: of }] of kept) {
    const others = (byKey.get(key) ?? []).filter((l) => l.status === 'active' && !claimed.has(l))
    if (others.length > 0) duplicates.set(memory, others.map((lesson) => ({ lesson, of })))
  }
  return { plans, duplicates }
}

function archivedWhy(lesson: Lesson): string {
  return lesson.mergedInto
    ? `its lesson is archived into ${lesson.mergedInto}, so update that file instead`
    : `its lesson .opencastle/${LESSONS_DIR}/${lesson.file} is archived, so update the file it was merged into instead`
}

interface MemoryReport {
  shared: Array<{ assistant: string; lesson: string }>
  updated: Array<{ assistant: string; lesson: string }>
  left: Array<{ assistant: string; memory: string; why: string }>
  duplicates: Array<{ assistant: string; lesson: string; of: string }>
}

const lessonPath = (file: string): string => `.opencastle/${LESSONS_DIR}/${file}`

function promoteMemory(args: string[], dryRun: boolean): void {
  // --json is how the assistants' hooks run it: one line of JSON, no prose,
  // and exit 0 whatever happens, because a hook's exit code means something to
  // the assistant (on Stop, 2 tells the agent to keep going) and a session
  // ending is no time to report a missing memory directory.
  const json = args.includes('--json')
  const stop = (message: string): void => {
    if (!json) fail(message)
    console.log(JSON.stringify({ ...emptyReport(), note: message }))
  }
  const projectRoot = projectRootFrom(process.cwd())
  const customizations = join(projectRoot, '.opencastle')
  if (!existsSync(customizations)) return stop('no .opencastle/ here — run npx opencastle init first')
  const from = flag(args, '--from')
  let sources: MemorySource[]
  if (from) {
    const dir = resolve(process.cwd(), from.replace(/^~(?=\/|$)/, home()))
    if (!existsSync(dir)) return stop(`no memory at ${tilde(dir)}`)
    sources = [readMemoryDir(dir, 'Memory')]
  } else {
    const found = readRepositoryMemory(projectRoot)
    sources = found.sources
    if (sources.length === 0) {
      return stop(
        `no memory at ${tilde(found.looked[0])}, in VS Code's storage for this folder, or in ${tilde(dirname(found.looked[found.looked.length - 1]))}/memories — ` +
          'each assistant writes it once it has saved one for this repository; --from <dir> reads another. ' +
          'Cursor keeps its memories on its servers and Copilot Memory lives on GitHub, so neither can be read here.',
      )
    }
  }

  refreshLessons(customizations)
  const { lessons } = readLessons(customizations)
  const { plans, duplicates } = planMemories(sources, lessons)
  const taken = new Set(lessons.map((l) => l.id))
  const report = emptyReport()
  let changed = 0

  if (!json) console.log(`\n  🏰 ${c.bold('Promote memory')}`)
  for (const source of sources) {
    const wrote: string[] = []
    const rewrote: Array<[string, string]> = []
    const repeats: Array<Duplicate & { memory: string }> = []
    const skipped = [...source.skipped]
    for (const memory of source.candidates) {
      repeats.push(...(duplicates.get(memory) ?? []).map((d) => ({ ...d, memory: memory.label })))
      const plan = plans.get(memory) ?? { kind: 'new' }
      if (plan.kind === 'unchanged') {
        skipped.push([memory.label, 'already a lesson'])
        continue
      }
      if (plan.kind === 'archived') {
        skipped.push([memory.label, archivedWhy(plan.lesson)])
        continue
      }
      if (plan.kind === 'update') {
        // The memory is the lesson's source of truth: what it says now replaces
        // what it said. What the team set on the lesson — its category,
        // severity, citations and when they were verified — stays.
        const lesson: Lesson = { ...plan.lesson, title: memory.title, body: memory.body, source: memory.source }
        rewrote.push([lessonPath(lesson.file), memory.label])
        if (!dryRun) writeFileSync(join(customizations, LESSONS_DIR, lesson.file), renderLesson(lesson))
        continue
      }
      const id = newLessonId(memory.title, today(), taken)
      taken.add(id)
      const lesson: Omit<Lesson, 'file'> = {
        id,
        title: memory.title,
        category: 'general',
        severity: 'medium',
        added: today(),
        citations: [],
        status: 'active',
        source: memory.source,
        body: memory.body,
      }
      wrote.push(lessonPath(`${id}.md`))
      if (!dryRun) {
        mkdirSync(join(customizations, LESSONS_DIR), { recursive: true })
        writeFileSync(join(customizations, LESSONS_DIR, `${id}.md`), renderLesson(lesson))
      }
    }
    changed += wrote.length + rewrote.length
    report.shared.push(...wrote.map((lesson) => ({ assistant: source.assistant, lesson })))
    report.updated.push(...rewrote.map(([lesson]) => ({ assistant: source.assistant, lesson })))
    report.left.push(...skipped.filter(([, why]) => why !== 'already a lesson').map(([memory, why]) => ({ assistant: source.assistant, memory, why })))
    report.duplicates.push(...repeats.map((d) => ({ assistant: source.assistant, lesson: lessonPath(d.lesson.file), of: lessonPath(d.of.file) })))
    if (json) continue
    console.log(`\n  ${c.bold(source.assistant)} ${c.dim(`from ${tilde(source.where)}`)}`)
    for (const w of wrote) console.log(`  ${c.green(dryRun ? '+' : '✓')} ${dryRun ? 'Would write' : 'Wrote'} ${w}`)
    for (const [lesson, memory] of rewrote) {
      console.log(`  ${c.green(dryRun ? '~' : '✓')} ${dryRun ? 'Would update' : 'Updated'} ${lesson} ${c.dim(`(${memory} has changed)`)}`)
    }
    for (const [file, why] of skipped) console.log(`  ${c.dim(`- ${file}: ${why}`)}`)
    for (const d of repeats) {
      console.log(
        `  ${c.yellow('!')} ${lessonPath(d.lesson.file)} is an older copy of ${d.memory}, which ${lessonPath(d.of.file)} holds — archive it: ` +
          c.cyan(`npx opencastle lesson archive ${d.lesson.id} --into ${lessonPath(d.of.file)}`),
      )
    }
  }
  if (!dryRun && changed > 0) refreshLessons(customizations)

  if (json) {
    console.log(JSON.stringify(report))
    return
  }
  if (changed === 0) console.log(`\n  ${c.dim('Nothing new to promote.')}`)
  else if (!dryRun) {
    if (report.shared.length > 0) {
      console.log(`\n  ${c.dim('Each new lesson is category general, severity medium: set them, and add --cite where a lesson is about code.')}`)
    }
    console.log(`${report.shared.length > 0 ? '' : '\n'}  ${c.dim('The pull request that commits them is where the team agrees.')}`)
  }
  // Said here and by sync, which a person runs. The hook's run reaches nobody.
  const overflow = lessonsRuleOverflow(projectRoot, manifestIdes(projectRoot))
  if (overflow) {
    const notice = lessonsRuleOverflowNotice(overflow)
    console.log(`\n  ${c.yellow('!')} ${notice.detail}\n    ${c.dim(notice.fix)}`)
  }
  console.log('')
}

function emptyReport(): MemoryReport {
  return { shared: [], updated: [], left: [], duplicates: [] }
}

export default async function promote({ pkgRoot, args }: CliContext): Promise<void> {
  const [sub, ...rest] = args
  if (!sub || args.includes('--help') || args.includes('-h') || !['skill', 'memory'].includes(sub)) {
    console.log(HELP)
    if (sub && !['skill', 'memory', '--help', '-h'].includes(sub)) process.exit(1)
    return
  }
  const dryRun = rest.includes('--dry-run')
  if (sub === 'skill') return promoteSkill(pkgRoot, rest, dryRun)
  if (!rest.includes('--json')) return promoteMemory(rest, dryRun)
  try {
    promoteMemory(rest, dryRun)
  } catch (err) {
    console.log(JSON.stringify({ ...emptyReport(), note: (err as Error).message }))
  }
}

