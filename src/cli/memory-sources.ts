import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml } from 'yaml'
import { scanForSecrets } from './secret-scan.js'

/**
 * What each assistant remembered about one repository, read from where it
 * keeps it on this machine.
 *
 * Every assistant now has a memory, and almost none of it reaches a teammate:
 * Claude Code's auto memory, VS Code's repository memory and Codex's memories
 * are files in one person's home directory. These readers find the ones that
 * belong to this repository so `promote memory` can turn them into lessons the
 * team reviews, and the status screen can say how many are not shared yet.
 *
 * Cursor keeps its memories on its own servers, and Copilot Memory lives on
 * GitHub; neither is on disk, so neither has a reader.
 */

export interface MemoryCandidate {
  /** The file, or the file and block, the memory came from — for messages. */
  label: string
  title: string
  /** The lesson body: home directory written as ~, checked for credentials. */
  body: string
  /**
   * Recorded on the lesson, so the same memory is never promoted twice:
   * `<assistant>-memory:<file or block>#<hash of its text>`.
   */
  source: string
  /**
   * The repository its frontmatter says it is about, as written there; absent
   * when it names none, which means the one whose memory this is.
   */
  repository?: string
  /**
   * For a memory recorded with its store's id, the source without it: what an
   * earlier promotion of the same text, by hand, left on the lesson.
   */
  before?: string
}

/** A memory's source with the id of the store its file is in: `<assistant>-memory:<store>/<file>#<hash>`. */
export function inStore(source: string, store: string): string {
  return source.replace(':', `:${digest(store)}/`)
}

/**
 * A memory's source without its hash: which assistant, and which file or
 * block. It stays the same when the memory is edited, so `promote memory`
 * finds the lesson it wrote before and updates it, rather than writing
 * another beside it. A lesson an earlier release wrote can name a block with a
 * path from this machine in full, which is written as ~ now.
 */
export function memoryKey(source: string): string {
  const shared = withoutHome(source)
  const hash = shared.lastIndexOf('#')
  return hash === -1 ? shared : shared.slice(0, hash + 1)
}

export interface MemorySource {
  assistant: string
  /** Where it was read, for the reader of the output. */
  where: string
  candidates: MemoryCandidate[]
  skipped: Array<[string, string]>
}

export function home(): string {
  return process.env.HOME || homedir()
}

/** A path for the reader, the home directory written as ~. */
export function tilde(path: string): string {
  const h = home()
  return path === h ? '~' : path.startsWith(`${h}/`) ? `~${path.slice(h.length)}` : path
}

function expandHome(path: string): string {
  return path.replace(/^~(?=\/|\\|$)/, home())
}

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 12)
}

/** One title line from free text, capitalised. */
function asTitle(raw: string): string {
  const one = raw.replace(/[\r\n]+/g, ' ').trim()
  return one.charAt(0).toUpperCase() + one.slice(1)
}

/**
 * The checkout every worktree of this repository belongs to: assistants that
 * key memory by repository share one store across worktrees.
 */
const checkouts = new Map<string, string>()

export function mainCheckout(projectRoot: string): string {
  const known = checkouts.get(projectRoot)
  if (known) return known
  const found = findMainCheckout(projectRoot)
  checkouts.set(projectRoot, found)
  return found
}

function findMainCheckout(projectRoot: string): string {
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd: projectRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    return basename(common) === '.git' ? dirname(common) : projectRoot
  } catch {
    return projectRoot
  }
}

/**
 * A path as given and as resolved, so a symlinked checkout still matches. A
 * path that no longer exists, such as a memory's directory since deleted, is
 * resolved through its nearest existing parent.
 */
function forms(path: string): string[] {
  const given = path.replace(/[\\/]+$/, '')
  const out = new Set([given])
  let existing = given
  let rest = ''
  for (;;) {
    try {
      out.add(join(realpathSync(existing), rest))
      break
    } catch {
      const parent = dirname(existing)
      if (parent === existing) break
      rest = join(basename(existing), rest)
      existing = parent
    }
  }
  return [...out]
}

/** True when `path` is the repository or a directory inside it. */
function within(path: string, roots: string[]): boolean {
  const p = forms(path)
  return roots.some((r) => p.some((x) => x === r || x.startsWith(r + sep)))
}

/** Text with the paths on its author's machine written as ~. */
function withoutHome(text: string): string {
  return text.split(home()).join('~').trim()
}

/** A name with its words apart: `use-tabs_here` as `use tabs here`. */
function spaced(name: string): string {
  return name.replace(/[-_]+/g, ' ')
}

/**
 * A name as the scan for credentials has to see it: as it is, since a key
 * without its underscore is one the scan does not know, and with its words
 * apart, since `password-is-…` only then reads as a password.
 */
function bothWays(name: string): string {
  return `${name}\n${spaced(name)}`
}

/**
 * A memory's title and text, ready to be a lesson: paths on its author's
 * machine written as ~, and nothing that looks like a credential. The title
 * counts as much as the text: it is committed too, in the lesson, the index and
 * every assistant's rules. It is scanned on one line, as it will be written, and
 * before its first letter is a capital, which is enough to hide a key. Where it
 * is made from a name, `scanned` is what to scan in its place.
 */
function prepare(
  label: string,
  title: string,
  body: string,
  skipped: Array<[string, string]>,
  scanned?: string,
): { title: string; body: string } | null {
  if (!body.trim()) {
    skipped.push([label, 'empty'])
    return null
  }
  const shared = { title: withoutHome(title).replace(/[\r\n]+/g, ' '), body: withoutHome(body) }
  for (const part of ['title', 'body'] as const) {
    const { clean, findings } = scanForSecrets(part === 'title' ? (scanned ?? shared.title) : shared.body, label)
    if (clean) continue
    const where = part === 'title' ? 'in its title' : `line ${findings[0].line}`
    skipped.push([label, `holds what looks like a ${findings[0].pattern} (${where})`])
    return null
  }
  return { title: asTitle(shared.title), body: shared.body }
}

// ── Claude Code ───────────────────────────────────────────────

/** The directory Claude Code's settings point auto memory at, if any of them does. */
function configuredMemoryDir(projectRoot: string, configDir: string): string | null {
  for (const file of [
    join(projectRoot, '.claude', 'settings.local.json'),
    join(projectRoot, '.claude', 'settings.json'),
    join(configDir, 'settings.json'),
  ]) {
    try {
      const value = (JSON.parse(readFileSync(file, 'utf8')) as { autoMemoryDirectory?: unknown }).autoMemoryDirectory
      if (typeof value === 'string' && value) return expandHome(value)
    } catch {
      // Absent or unreadable: the next one, or the default.
    }
  }
  return null
}

/**
 * Where Claude Code keeps this repository's auto memory:
 * `<config>/projects/<repository path, every other character a hyphen>/memory/`.
 * Every worktree of one repository shares it, so the path is the main
 * checkout's, which git names as the common directory's parent.
 */
export function claudeMemoryDir(projectRoot: string): string {
  const configDir = process.env.CLAUDE_CONFIG_DIR || join(home(), '.claude')
  const configured = configuredMemoryDir(projectRoot, configDir)
  if (configured) return configured
  const slug = process.env.CLAUDE_CODE_PROJECT_DIR_NAME || mainCheckout(projectRoot).replace(/[^A-Za-z0-9]/g, '-')
  return join(configDir, 'projects', slug, 'memory')
}

interface MemoryFile {
  file: string
  name: string
  description?: string
  type?: string
  repository?: string
  /** Its frontmatter could not be read, and no `type` was found in it. */
  unreadable?: true
  body: string
}

/** The types of memory a team can use. A `user` memory is about one person. */
const TEAM_TYPES = ['feedback', 'project', 'reference']

/**
 * A field that decides where a memory may go: its `type` or its `repository`.
 * A list, or anything else that is not one name, is kept as JSON: it is no type
 * a team shares and no repository a lesson could go to, and must not read as
 * the field being absent.
 */
function named(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  return (typeof value === 'string' ? value.trim() : JSON.stringify(value)) || undefined
}

/**
 * The frontmatter's fields, or null when it has none that can be read: not
 * YAML, or YAML for something else, as `type:user` is a word and not a field.
 */
function fieldsOf(frontmatter: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = parseYaml(frontmatter) ?? {}
    return typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Of the types found, one that keeps the memory back before one that shares it. */
function strictest(types: string[]): string | undefined {
  return types.find((t) => !TEAM_TYPES.includes(t)) ?? types[0]
}

/**
 * The type the fields give: their own, or one under `metadata`, a field there
 * or in a list. Without any, a line that says `type: user` still counts, as it
 * may only be indented wrong. Another line does not: `Type: application/json`
 * in a description says nothing about the memory.
 */
function typeOf(fields: Record<string, unknown>, frontmatter: string): string | undefined {
  const { metadata } = fields
  const types = [fields, ...(Array.isArray(metadata) ? (metadata as unknown[]) : [metadata])]
    .flatMap((level) => (level && typeof level === 'object' ? Object.entries(level) : []))
    .filter(([key]) => key.toLowerCase() === 'type')
    .map(([, value]) => named(value))
    .filter((type) => type !== undefined)
  return strictest(types) ?? (/^[ \t-]*type:[ \t]*user[ \t]*$/im.test(frontmatter) ? 'user' : undefined)
}

/**
 * The type a line gives, in frontmatter whose fields cannot be read. One inside
 * a line, as in `metadata: {type: user}`, can keep the memory back but not
 * share it: a description can hold such words too.
 */
function typeByLine(frontmatter: string): string | undefined {
  const found = (pattern: RegExp): string[] => [...frontmatter.matchAll(pattern)].map((l) => l[1].trim()).filter(Boolean)
  const own = found(/^[ \t-]*["']?type["']?[ \t]*:[ \t]*["']?(.*?)["']?[ \t]*$/gim)
  const inside = found(/[{,][ \t]*["']?type["']?[ \t]*:[ \t]*["']?([^"',{}\r\n]*)/gim)
  return strictest([...own, ...inside.filter((t) => !TEAM_TYPES.includes(t))])
}

/** Markdown memory files, with or without frontmatter; MEMORY.md is an index. */
function readMemoryFiles(dir: string, only?: string): MemoryFile[] {
  const out: MemoryFile[] = []
  for (const file of only ? [only] : readdirSync(dir).sort()) {
    if (!file.endsWith('.md') || file === 'MEMORY.md') continue
    const abs = join(dir, file)
    if (!statSync(abs).isFile()) continue
    // Without the byte order mark, or a blank line, that would hide the frontmatter.
    const text = readFileSync(abs, 'utf8').trimStart()
    const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
    const fields = m ? fieldsOf(m[1]) : {}
    // Most of the rest can be done without. Whose the memory is and where it
    // belongs cannot: read as having no type, one about its author would be
    // shared with the team, and read as naming no repository, it would become a
    // lesson of the wrong one.
    const meta = fields ?? { repository: /^\s*repository:\s*["']?(.*?)["']?\s*$/m.exec(m![1])?.[1] }
    const nested = meta.metadata && typeof meta.metadata === 'object' ? (meta.metadata as Record<string, unknown>) : {}
    const type = fields ? typeOf(fields, m?.[1] ?? '') : typeByLine(m![1])
    // Dashes that open no frontmatter this can read may still be meant as some.
    const unreadable = m ? !fields && !type : text.startsWith('---')
    out.push({
      file,
      name: typeof meta.name === 'string' ? meta.name : file.replace(/\.md$/, ''),
      description: typeof meta.description === 'string' ? meta.description : undefined,
      type,
      repository: named(meta.repository ?? nested.repository),
      ...(unreadable && { unreadable }),
      body: (m ? m[2] : text).trim(),
    })
  }
  return out
}

/**
 * Memory files as lessons. A file's own `# heading` is its title when it has
 * no description, and leaves the body so the lesson does not say it twice.
 */
function fromMemoryFiles(dir: string, prefix: string, skipped: Array<[string, string]>, only?: string): MemoryCandidate[] {
  const out: MemoryCandidate[] = []
  for (const memory of readMemoryFiles(dir, only)) {
    if (memory.unreadable) {
      skipped.push([memory.file, 'its frontmatter cannot be read, so it may be about you: correct the frontmatter to share it'])
      continue
    }
    // Corrections, project notes and pointers to where things live are the
    // team's; a `user` memory is about one person, and stays theirs.
    if (memory.type && !TEAM_TYPES.includes(memory.type)) {
      skipped.push([memory.file, memory.type === 'user' ? 'about you, not the project' : `a ${memory.type} memory`])
      continue
    }
    const heading = /^#\s+(.+)\r?\n?/.exec(memory.body)
    const title = memory.description ?? heading?.[1]
    const raw = !memory.description && heading ? memory.body.slice(heading[0].length) : memory.body
    const name = withoutHome(memory.name)
    const shared = title === undefined ? prepare(memory.file, spaced(name), raw, skipped, bothWays(name)) : prepare(memory.file, title, raw, skipped)
    if (shared === null) continue
    out.push({
      label: memory.file,
      ...shared,
      source: `${prefix}:${memory.file}#${digest(memory.body)}`,
      ...(memory.repository && { repository: memory.repository }),
    })
  }
  return out
}

/** Claude Code's auto memory, or what is given with --from: a directory of memory files, or `only` one in it. */
export function readMemoryDir(dir: string, assistant: string, only?: string): MemorySource {
  const skipped: Array<[string, string]> = []
  // The prefix stays Claude Code's for --from too: lessons promoted that way
  // before this reader existed carry it, and must still count as promoted.
  const candidates = fromMemoryFiles(dir, 'claude-code-memory', skipped, only)
  return { assistant, where: dir, candidates, skipped }
}

// ── VS Code (GitHub Copilot Chat) ─────────────────────────────

/**
 * VS Code's user data directories on this machine, stable and Insiders, the
 * way VS Code itself finds them: VSCODE_PORTABLE, then VSCODE_APPDATA, then
 * the platform's application data directory.
 */
export function vscodeUserDirs(): string[] {
  const portable = process.env.VSCODE_PORTABLE
  if (portable) return [join(portable, 'user-data', 'User')]
  const h = home()
  const appData =
    process.env.VSCODE_APPDATA ||
    (process.platform === 'win32'
      ? process.env.APPDATA || join(h, 'AppData', 'Roaming')
      : process.platform === 'darwin'
        ? join(h, 'Library', 'Application Support')
        : process.env.XDG_CONFIG_HOME || join(h, '.config'))
  return ['Code', 'Code - Insiders'].map((product) => join(appData, product, 'User'))
}

/**
 * The repository memory directories VS Code's agents keep for this folder:
 * `workspaceStorage/<hash>/GitHub.copilot-chat/memory-tool/memories/repo/`,
 * where `<hash>/workspace.json` names the folder. A folder opened more than
 * once can have more than one store; a worktree has its own.
 */
export function vscodeRepoMemoryDirs(projectRoot: string): string[] {
  const roots = [...new Set([projectRoot, mainCheckout(projectRoot)].flatMap(forms))]
  const out: string[] = []
  for (const user of vscodeUserDirs()) {
    const storage = join(user, 'workspaceStorage')
    let hashes: string[]
    try {
      hashes = readdirSync(storage)
    } catch {
      continue
    }
    for (const hash of hashes.sort()) {
      let folder: unknown
      try {
        folder = (JSON.parse(readFileSync(join(storage, hash, 'workspace.json'), 'utf8')) as { folder?: unknown }).folder
      } catch {
        continue
      }
      if (typeof folder !== 'string' || !folder.startsWith('file:')) continue
      let path: string
      try {
        path = fileURLToPath(folder)
      } catch {
        continue
      }
      if (!forms(path).some((p) => roots.includes(p))) continue
      for (const ext of ['GitHub.copilot-chat', 'github.copilot-chat']) {
        const dir = join(storage, hash, ext, 'memory-tool', 'memories', 'repo')
        if (existsSync(dir) && !out.includes(dir)) out.push(dir)
      }
    }
  }
  return out
}

function readVscode(projectRoot: string): MemorySource[] {
  return vscodeRepoMemoryDirs(projectRoot).map((dir) => {
    const skipped: Array<[string, string]> = []
    return { assistant: 'VS Code', where: dir, candidates: fromMemoryFiles(dir, 'vscode-memory', skipped), skipped }
  })
}

// ── Codex ─────────────────────────────────────────────────────

/** Codex's consolidated memory files: `memories/MEMORY.md`, and v2's. */
export function codexMemoryFiles(): string[] {
  const codexHome = process.env.CODEX_HOME || join(home(), '.codex')
  return ['memories', 'memories_v2'].map((d) => join(codexHome, d, 'MEMORY.md')).filter((f) => existsSync(f))
}

/** The `## <name>` section of a block, without its heading. */
function section(block: string, name: RegExp): string {
  const lines = block.split(/\r?\n/)
  const start = lines.findIndex((l) => /^##\s+/.test(l) && name.test(l.replace(/^##\s+/, '')))
  if (start === -1) return ''
  const end = lines.findIndex((l, i) => i > start && /^##?\s+/.test(l))
  return lines.slice(start + 1, end === -1 ? undefined : end).join('\n').trim()
}

/**
 * Codex keeps one memory for every directory a person works in. Its
 * consolidation writes `# Task Group:` blocks, each with an
 * `applies_to: cwd=<path>` line; a block whose path is this repository, or a
 * directory in it, is this repository's. Of each block, the reusable knowledge
 * and the failures are the team's. The task list points at session logs on
 * one machine, and the user preferences are about one person.
 */
function readCodexFile(file: string, projectRoot: string): MemorySource {
  const skipped: Array<[string, string]> = []
  const candidates: MemoryCandidate[] = []
  const roots = [...new Set([projectRoot, mainCheckout(projectRoot)].flatMap(forms))]
  const text = readFileSync(file, 'utf8').replace(/^﻿/, '')
  const blocks = text.split(/^(?=# Task Group:)/m).filter((b) => b.startsWith('# Task Group:'))
  for (const block of blocks) {
    // The group's name is the lesson's title, and part of the source it records.
    const group = withoutHome(/^# Task Group:\s*(.+)$/m.exec(block)?.[1] ?? 'Codex memory')
    const appliesTo = /^applies_to:\s*(.*)$/m.exec(block)?.[1] ?? ''
    const cwd = /cwd=\s*((?:~|[A-Za-z]:[\\/]|\/)[^\s;,)]*)/.exec(appliesTo)?.[1]
    if (!cwd || !within(expandHome(cwd), roots)) continue
    // Messages show the label, so a name that holds a credential is not in it.
    const label = scanForSecrets(bothWays(group), 'MEMORY.md').clean ? `MEMORY.md: ${group}` : 'MEMORY.md: a task group'
    const parts = [
      ['Reusable knowledge', section(block, /^reusable knowledge/i)],
      ['Failures and how to do differently', section(block, /^failures/i)],
    ]
      .map(([heading, body]) => [heading, body.replace(/\s*(?:\[Task \d+\])+/g, '')] as const)
      .filter(([, body]) => body.trim())
    if (parts.length === 0) {
      skipped.push([label, 'no reusable knowledge or failures, only tasks and preferences'])
      continue
    }
    const shared = prepare(label, group, parts.map(([h, b]) => `## ${h}\n\n${b}`).join('\n\n'), skipped, bothWays(group))
    if (shared === null) continue
    candidates.push({ label, ...shared, source: `codex-memory:${group}#${digest(shared.body)}` })
  }
  return { assistant: 'Codex', where: file, candidates, skipped }
}

function readCodex(projectRoot: string): MemorySource[] {
  return codexMemoryFiles()
    .map((file) => readCodexFile(file, projectRoot))
    .filter((s) => s.candidates.length > 0 || s.skipped.length > 0)
}

// ── All of them ───────────────────────────────────────────────

/**
 * Every memory this machine's assistants keep about the repository. Claude
 * Code's is listed even when it is absent, so the caller can say where it
 * looked; the others only when they hold something for this repository.
 */
export function readRepositoryMemory(projectRoot: string): { sources: MemorySource[]; looked: string[] } {
  const sources: MemorySource[] = []
  const claude = claudeMemoryDir(projectRoot)
  if (existsSync(claude)) sources.push(readMemoryDir(claude, 'Claude Code'))
  sources.push(...readVscode(projectRoot), ...readCodex(projectRoot))
  const looked = [claude, ...vscodeUserDirs().map((d) => join(d, 'workspaceStorage')), ...['memories', 'memories_v2'].map((d) => join(process.env.CODEX_HOME || join(home(), '.codex'), d))]
  return { sources, looked }
}
