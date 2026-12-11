/**
 * `init --ides`, and a baseline that names the assistants, driven through the
 * built CLI the way CI and a teammate run it.
 *
 * Without the flag, the targets came from whatever config a checkout had: a
 * stray `.cursorrules` made Cursor a target on one machine and not on another,
 * and a baseline could not say which assistants its repositories use. The
 * order is the flag, the manifest, a baseline's `ides`, then detection.
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import type { Manifest } from './types.js'
import { VALID_IDES } from './adapters/index.js'

const pkgRoot = resolve(import.meta.dirname, '..', '..')
const cli = join(pkgRoot, 'bin', 'cli.mjs')
const built = existsSync(join(pkgRoot, 'dist', 'cli', 'init.js'))

function write(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), text)
  }
}

function run(project: string, ...args: string[]): { code: number; out: string; err: string } {
  try {
    const out = execFileSync('node', [cli, ...args], { cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: 0, out, err: '' }
  } catch (e) {
    const x = e as { status?: number; stdout?: string; stderr?: string }
    return { code: x.status ?? 1, out: x.stdout ?? '', err: x.stderr ?? '' }
  }
}

/** As `run`, answering the questions it asks with `answers`, one per line. */
function answer(project: string, answers: string, ...args: string[]): { code: number; out: string } {
  try {
    return { code: 0, out: execFileSync('node', [cli, ...args], { cwd: project, encoding: 'utf8', input: answers, stdio: ['pipe', 'pipe', 'pipe'] }) }
  } catch (e) {
    const x = e as { status?: number; stdout?: string; stderr?: string }
    return { code: x.status ?? 1, out: `${x.stdout ?? ''}${x.stderr ?? ''}` }
  }
}

function ok(project: string, ...args: string[]): string {
  const r = run(project, ...args)
  expect(r.code, `${args.join(' ')} failed:\n${r.out}${r.err}`).toBe(0)
  return r.out
}

function ides(project: string): string[] {
  return (JSON.parse(readFileSync(join(project, '.opencastle/manifest.json'), 'utf8')) as Manifest).ides ?? []
}

/** Every file under `root` but `.git/`, by relative path. */
function files(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(root, join(e.parentPath, e.name)).split('\\').join('/'))
    .filter((p) => !p.startsWith('.git/'))
    .sort()
}

/**
 * Every directory under `root` but `.git/` and `.opencastle/`: a drop leaves
 * no empty one a fresh run would not have. `.opencastle/` is compared file by
 * file; any second `init` leaves an empty `.opencastle/project/` there,
 * dropping or not.
 */
function dirs(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => relative(root, join(e.parentPath, e.name)).split('\\').join('/'))
    .filter((p) => !/^\.(git|opencastle)(\/|$)/.test(p))
    .sort()
}

/** The manifest, less the times it records. */
function manifestOf(project: string): Record<string, unknown> {
  const manifest = JSON.parse(readFileSync(join(project, '.opencastle/manifest.json'), 'utf8')) as Record<string, unknown>
  delete manifest.installedAt
  delete manifest.updatedAt
  return manifest
}

/** The tree `project` holds is the one `other` holds: files, contents, folders and the manifest. */
function expectSameTree(project: string, other: string): void {
  expect(files(project)).toEqual(files(other))
  expect(dirs(project)).toEqual(dirs(other))
  for (const rel of files(other)) {
    if (rel === '.opencastle/manifest.json') continue
    expect(readFileSync(join(project, rel), 'utf8'), rel).toBe(readFileSync(join(other, rel), 'utf8'))
  }
  // `createdConfigs` included: a config the drop deleted is no longer one
  // this install created.
  expect(manifestOf(project)).toEqual(manifestOf(other))
}

/** A baseline installed where npm would put it, naming the assistants. */
function baseline(project: string, ids: string[]): void {
  write(project, {
    'node_modules/@acme/base/package.json': JSON.stringify({ name: '@acme/base', version: '1.0.0', opencastle: { baseline: '.' } }),
    'node_modules/@acme/base/config.json': JSON.stringify({ ides: ids }),
    '.opencastle/config.json': JSON.stringify({ extends: ['@acme/base'] }),
  })
}

describe.skipIf(!built)('init --ides', () => {
  let project: string
  const scratch: string[] = []
  const fresh = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'oc-ides-'))
    execFileSync('git', ['init', '-q'], { cwd: dir })
    scratch.push(dir)
    return dir
  }
  beforeEach(() => {
    project = fresh()
  })
  afterEach(() => {
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('compiles for exactly the assistants named, and for none it detects', () => {
    // Cursor's config makes Cursor a target when nothing names the targets.
    write(project, { '.cursorrules': 'mine\n' })
    const out = ok(project, 'init', '--yes', '--ides', 'claude-code,codex')
    expect(out).toContain('from --ides')
    expect(ides(project)).toEqual(['claude-code', 'codex'])
    expect(existsSync(join(project, 'CLAUDE.md'))).toBe(true)
    expect(existsSync(join(project, '.claude/agents'))).toBe(true)
    expect(existsSync(join(project, 'AGENTS.md'))).toBe(true)
    expect(existsSync(join(project, '.codex/agents'))).toBe(true)
    expect(existsSync(join(project, '.cursor'))).toBe(false)
    expect(existsSync(join(project, '.github/copilot-instructions.md'))).toBe(false)
    expect(readFileSync(join(project, '.cursorrules'), 'utf8')).toBe('mine\n')
    ok(project, 'sync', '--check')
  })

  it('takes --ides=<list>, and writes Cursor and Copilot files side by side', () => {
    ok(project, 'init', '--yes', '--ides=cursor,vscode')
    expect(ides(project)).toEqual(['cursor', 'vscode'])
    expect(readdirSync(join(project, '.cursor/rules')).length).toBeGreaterThan(0)
    expect(existsSync(join(project, '.github/copilot-instructions.md'))).toBe(true)
    expect(existsSync(join(project, 'CLAUDE.md'))).toBe(false)
    ok(project, 'sync', '--check')
  })

  it('refuses an id no adapter has, naming every valid one, and writes nothing', () => {
    write(project, { 'CLAUDE.md': '# mine\n' })
    const before = files(project)
    const r = run(project, 'init', '--yes', '--ides', 'claude-code,copilot')
    expect(r.code).toBe(1)
    expect(r.err).toContain('"copilot"')
    for (const id of VALID_IDES) expect(r.err).toContain(id)
    expect(files(project)).toEqual(before)
    expect(readFileSync(join(project, 'CLAUDE.md'), 'utf8')).toBe('# mine\n')
  })

  it('replaces the recorded set: a target left out goes, and the tree is what a fresh run writes', () => {
    write(project, { 'AGENTS.md': '# Ours\n\nKeep this.\n' })
    ok(project, 'init', '--yes', '--ides', 'claude-code,codex')
    expect(readFileSync(join(project, 'AGENTS.md'), 'utf8')).toContain('OpenCastle')

    const out = ok(project, 'init', '--yes', '--ides', 'claude-code')
    expect(out).toContain('Will remove what OpenCastle generated for Codex CLI')
    expect(out).toMatch(/Removed \d+ file\(s\) OpenCastle generated for Codex CLI/)
    expect(ides(project)).toEqual(['claude-code'])
    expect(readFileSync(join(project, 'AGENTS.md'), 'utf8')).toBe('# Ours\n\nKeep this.\n')
    expect(existsSync(join(project, '.codex'))).toBe(false)
    expect(existsSync(join(project, '.agents'))).toBe(false)
    ok(project, 'sync', '--check')

    // A teammate who runs the same command on a fresh clone gets the same files.
    const other = fresh()
    write(other, { 'AGENTS.md': '# Ours\n\nKeep this.\n' })
    ok(other, 'init', '--yes', '--ides', 'claude-code')
    expectSameTree(project, other)
  })

  // The two targets with files outside their folders: the memory hook, and
  // for Claude Code the lessons rule in `.claude/rules/`.
  it.each([
    ['claude-code', 'vscode', 'Claude Code'],
    ['vscode', 'claude-code', 'VS Code'],
  ])('dropping %s leaves the tree a fresh run for %s writes, and the hooks of yours', (gone, stays, label) => {
    // A hook of the user's own, beside the one OpenCastle adds for Claude Code.
    const settings = `${JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] }] } }, null, 2)}\n`
    write(project, { '.claude/settings.json': settings })
    ok(project, 'init', '--yes', '--ides', `${stays},${gone}`)
    expect(readFileSync(join(project, '.claude/settings.json'), 'utf8')).not.toBe(settings)
    expect(existsSync(join(project, '.github/hooks/opencastle.json'))).toBe(true)

    const out = ok(project, 'init', '--yes', '--ides', stays)
    expect(out).toContain(`Will remove what OpenCastle generated for ${label}`)
    expect(ides(project)).toEqual([stays])
    ok(project, 'sync', '--check')
    if (gone === 'claude-code') {
      expect(readFileSync(join(project, '.claude/settings.json'), 'utf8')).toBe(settings)
      expect(existsSync(join(project, '.claude/rules/opencastle-lessons.md'))).toBe(false)
    } else {
      expect(existsSync(join(project, '.github/hooks'))).toBe(false)
    }

    const other = fresh()
    write(other, { '.claude/settings.json': settings })
    ok(other, 'init', '--yes', '--ides', stays)
    expectSameTree(project, other)
  })

  it("keeps and names what OpenCastle did not write in a dropped target's folders, and the team gets the skills and agents", () => {
    ok(project, 'init', '--yes', '--ides', 'claude-code,cursor,codex,vscode')
    const mine = {
      '.agents/skills/my-own/SKILL.md': '---\nname: my-own\ndescription: A skill of mine.\n---\n\nMine.\n',
      '.codex/agents/mine.md': '---\nname: mine\ndescription: An agent of mine.\n---\n\nMine.\n',
      '.cursor/rules/mine.mdc': '---\nalwaysApply: true\n---\n\nMine.\n',
    }
    write(project, mine)

    const out = ok(project, 'init', '--yes', '--ides', 'claude-code,vscode')
    for (const [rel, text] of Object.entries(mine)) {
      expect(readFileSync(join(project, rel), 'utf8'), rel).toBe(text)
      // In the plan, and again after the run.
      expect(out.split(rel).length - 1, rel).toBeGreaterThanOrEqual(2)
    }
    expect(out).toContain('.agents/skills/my-own/SKILL.md (not written by OpenCastle; copied to .opencastle/skills/my-own/')
    expect(out).toContain('.codex/agents/mine.md (not written by OpenCastle; copied to .opencastle/agents/mine.agent.md')
    expect(out).toContain('.cursor/rules/mine.mdc (not written by OpenCastle)')
    expect(out).not.toContain('No assistant this compiles for reads')
    expect(readFileSync(join(project, '.opencastle/skills/my-own/SKILL.md'), 'utf8')).toBe(mine['.agents/skills/my-own/SKILL.md'])
    expect(readFileSync(join(project, '.opencastle/agents/mine.agent.md'), 'utf8')).toBe(mine['.codex/agents/mine.md'])
    expect(existsSync(join(project, '.claude/skills/my-own/SKILL.md'))).toBe(true)

    // Of the dropped folders, only what is not OpenCastle's is left.
    const left = files(project).filter((p) => /^\.(agents|codex|cursor)\//.test(p))
    expect(left).toEqual(Object.keys(mine).sort())
    expect(existsSync(join(project, 'AGENTS.md'))).toBe(false)
    ok(project, 'sync', '--check')
  })

  it('shows what it removes and keeps before it asks, and removes nothing on no', () => {
    ok(project, 'init', '--yes', '--ides', 'claude-code,cursor')
    write(project, { '.cursor/rules/mine.mdc': 'mine\n' })
    const before = files(project)
    const r = answer(project, 'y\nn\n', 'init', '--ides', 'claude-code')
    expect(r.code, r.out).toBe(0)
    const plan = r.out.slice(0, r.out.indexOf('Set this up?'))
    expect(plan).toContain('Will remove what OpenCastle generated for Cursor')
    expect(plan).toMatch(/\.cursor\/rules\/: \d+ files/)
    expect(plan).toContain('.cursor/mcp.json')
    expect(plan).toContain('.cursor/rules/mine.mdc')
    expect(r.out).toContain('Aborted')
    expect(files(project)).toEqual(before)
    expect(ides(project)).toEqual(['claude-code', 'cursor'])
  })

  it('lists under --dry-run each file it would remove and each one it would keep, and changes nothing', () => {
    ok(project, 'init', '--yes', '--ides', 'claude-code,codex')
    write(project, { '.codex/agents/mine.md': 'mine\n' })
    const before = files(project)
    const out = ok(project, 'init', '--yes', '--dry-run', '--ides', 'claude-code')
    const generated = before.filter((p) => p.startsWith('.codex/agents/') && p !== '.codex/agents/mine.md')
    expect(generated.length).toBeGreaterThan(0)
    for (const rel of generated) expect(out).toContain(`- ${rel}`)
    expect(out).toContain('AGENTS.md')
    expect(out).toContain('.codex/config.toml')
    expect(out).toMatch(/Will keep 1 file there[^\n]*\n\s*• \.codex\/agents\/mine\.md/)
    expect(files(project)).toEqual(before)
    expect(ides(project)).toEqual(['claude-code', 'codex'])
  })

  it('keeps a generated file edited by hand, and says it differs', () => {
    ok(project, 'init', '--yes', '--ides', 'claude-code,cursor')
    const rule = files(project).find((p) => p.startsWith('.cursor/rules/') && !p.includes('opencastle-lessons'))
    if (!rule) throw new Error('no generated Cursor rule')
    const edited = `${readFileSync(join(project, rule), 'utf8')}\nOur own addition.\n`
    writeFileSync(join(project, rule), edited)
    const out = ok(project, 'init', '--yes', '--ides', 'claude-code')
    expect(readFileSync(join(project, rule), 'utf8')).toBe(edited)
    expect(out).toContain(`${rule} (differs from what OpenCastle generated)`)
    expect(files(project).filter((p) => p.startsWith('.cursor/'))).toEqual([rule])
  })

  it('drops Codex and OpenCode with the skills folders an earlier release wrote, listing what is in them first', () => {
    ok(project, 'init', '--yes', '--ides', 'claude-code,codex,opencode')
    // Where releases before `.agents/skills/` compiled skills; no assistant reads them.
    const old = { '.codex/skills/git-workflow/SKILL.md': '# old\n', '.opencode/skills/git-workflow/SKILL.md': '# old\n' }
    write(project, old)
    const dry = ok(project, 'init', '--yes', '--dry-run', '--ides', 'claude-code')
    for (const rel of Object.keys(old)) expect(dry).toContain(`- ${rel}`)

    const out = ok(project, 'init', '--yes', '--ides', 'claude-code')
    expect(out).toMatch(/\.codex\/skills\/: 1 file, written by an earlier release/)
    expect(ides(project)).toEqual(['claude-code'])
    expect(existsSync(join(project, '.codex'))).toBe(false)
    expect(existsSync(join(project, '.opencode'))).toBe(false)
    ok(project, 'sync', '--check')
    const other = fresh()
    ok(other, 'init', '--yes', '--ides', 'claude-code')
    expectSameTree(project, other)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'stops before it removes anything when a file cannot go, and the same command then finishes the drop',
    () => {
      ok(project, 'init', '--yes', '--ides', 'claude-code,codex')
      const before = files(project)
      const manifest = readFileSync(join(project, '.opencastle/manifest.json'), 'utf8')
      chmodSync(join(project, '.codex/agents'), 0o555)
      let r: ReturnType<typeof run>
      try {
        r = run(project, 'init', '--yes', '--ides', 'claude-code')
      } finally {
        chmodSync(join(project, '.codex/agents'), 0o755)
      }
      expect(r.code).toBe(1)
      expect(r.err).toContain('.codex/agents/')
      expect(r.err).toContain('nothing was written')
      expect(files(project)).toEqual(before)
      expect(readFileSync(join(project, '.opencastle/manifest.json'), 'utf8')).toBe(manifest)

      ok(project, 'init', '--yes', '--ides', 'claude-code')
      const other = fresh()
      ok(other, 'init', '--yes', '--ides', 'claude-code')
      expectSameTree(project, other)
    },
  )

  it('finishes a drop that stopped partway when the same command runs again', () => {
    write(project, { 'AGENTS.md': '# Ours\n' })
    ok(project, 'init', '--yes', '--ides', 'claude-code,codex')
    // What a run that stopped partway leaves: some generated files gone, the
    // MCP config this install created gone, the manifest still listing Codex.
    for (const rel of files(project).filter((p) => p.startsWith('.codex/agents/')).slice(0, 3)) rmSync(join(project, rel))
    rmSync(join(project, '.codex/config.toml'))
    expect(ides(project)).toEqual(['claude-code', 'codex'])

    ok(project, 'init', '--yes', '--ides', 'claude-code')
    const other = fresh()
    write(other, { 'AGENTS.md': '# Ours\n' })
    ok(other, 'init', '--yes', '--ides', 'claude-code')
    // The manifest no longer records `.codex/config.toml` as created, though
    // this run found it already gone.
    expectSameTree(project, other)
  })

  it('asks once before --customize --ides drops a target, and changes nothing on no', () => {
    ok(project, 'init', '--yes', '--ides', 'claude-code,cursor')
    const before = files(project)
    // Yes to re-initialize, nothing picked on any screen, then no.
    const r = answer(project, `y\n${'n\n'.repeat(20)}`, 'init', '--customize', '--ides', 'claude-code')
    expect(r.code, r.out).toBe(0)
    const plan = r.out.slice(0, r.out.indexOf('Set this up?'))
    expect(plan).toContain('Will remove what OpenCastle generated for Cursor')
    expect(r.out).toContain('Aborted')
    expect(files(project)).toEqual(before)
    expect(ides(project)).toEqual(['claude-code', 'cursor'])
  })

  it('says in init and in sync, even when nothing changed, that a repository\'s own "ides" is not read', () => {
    write(project, { '.opencastle/config.json': JSON.stringify({ ides: ['codex'] }) })
    const out = ok(project, 'init', '--yes', '--ides', 'claude-code')
    expect(out).toContain('"ides" is read only from a baseline')
    expect(ides(project)).toEqual(['claude-code'])
    const again = ok(project, 'sync')
    expect(again).toContain('Everything matches its sources')
    expect(again).toContain('"ides" is read only from a baseline')
  })

  it('lists every id in its help, and says it replaces the set', () => {
    const help = ok(project, 'init', '--help')
    for (const id of VALID_IDES) expect(help).toContain(id)
    expect(help).toMatch(/Replaces\s+the set the manifest records/)
  })
})

describe.skipIf(!built)("a baseline's ides", () => {
  let project: string
  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'oc-baseline-ides-'))
    execFileSync('git', ['init', '-q'], { cwd: project })
  })
  afterEach(() => rmSync(project, { recursive: true, force: true }))

  it('are the targets when the repository has none recorded, over what is detected', () => {
    write(project, { 'CLAUDE.md': '# mine\n' })
    baseline(project, ['codex', 'cursor'])
    const out = ok(project, 'init', '--yes')
    expect(out).toContain('named by @acme/base')
    expect(ides(project)).toEqual(['codex', 'cursor'])
    expect(existsSync(join(project, '.codex/agents'))).toBe(true)
    expect(existsSync(join(project, '.cursor/rules'))).toBe(true)
    expect(readFileSync(join(project, 'CLAUDE.md'), 'utf8')).toBe('# mine\n')
    ok(project, 'sync', '--check')
  })

  it('lose to the assistants the manifest already records', () => {
    ok(project, 'init', '--yes', '--ides', 'vscode')
    baseline(project, ['codex'])
    ok(project, 'init', '--yes')
    expect(ides(project)).toEqual(['vscode'])
    expect(existsSync(join(project, '.codex'))).toBe(false)
  })

  it('lose to --ides', () => {
    baseline(project, ['codex'])
    ok(project, 'init', '--yes', '--ides', 'claude-code')
    expect(ides(project)).toEqual(['claude-code'])
    expect(existsSync(join(project, 'AGENTS.md'))).toBe(false)
  })

  it('stop init, before it shows a plan or asks anything, when they name an id no adapter has', () => {
    baseline(project, ['codex', 'cursr'])
    const before = files(project)
    const r = run(project, 'init')
    expect(r.code).toBe(1)
    expect(r.err).toContain('"cursr" is not an assistant id (did you mean "cursor"?)')
    expect(r.out).not.toContain('Will compile for')
    expect(r.out).not.toContain('?')
    expect(files(project)).toEqual(before)
  })
})
