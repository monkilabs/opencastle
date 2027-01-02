import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { lstat, mkdtemp, mkdir, writeFile, readFile as readFileText, rename, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { existsSync, readdirSync } from 'node:fs'

vi.mock('./prompt.js', () => ({
  confirm: vi.fn().mockResolvedValue(true),
  select: vi.fn().mockResolvedValue('all'),
  closePrompts: vi.fn(),
  c: {
    green: (s: string) => s,
    dim: (s: string) => s,
    bold: (s: string) => s,
    red: (s: string) => s,
    cyan: (s: string) => s,
    yellow: (s: string) => s,
    magenta: (s: string) => s,
  },
}))

import remove from './remove.js'
import { confirm, select } from './prompt.js'
import { writeManagedBlock } from './managed-block.js'
import type { Manifest } from './types.js'

const START_MARKER = '# >>> OpenCastle managed (do not edit) >>>'
const END_MARKER = '# <<< OpenCastle managed <<<'

async function writeManifestFile(dir: string, manifest: Partial<Manifest> = {}): Promise<void> {
  await mkdir(join(dir, '.opencastle'), { recursive: true })
  const full: Manifest = {
    version: '1.0.0',
    ide: 'vscode',
    ides: ['vscode'],
    installedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    managedPaths: { framework: [], customizable: [] },
    ...manifest,
  }
  await writeFile(join(dir, '.opencastle', 'manifest.json'), JSON.stringify(full, null, 2))
}

async function writeGitignoreWithBlock(dir: string, userEntries = 'node_modules\n'): Promise<void> {
  const block = [userEntries, '', START_MARKER, '.github/', '!.github/customizations/', END_MARKER, ''].join('\n')
  await writeFile(join(dir, '.gitignore'), block)
}

// ── Tests ──────────────────────────────────────────────────────

describe('remove --all', () => {
  let tmpDir: string
  let cwdSpy: ReturnType<typeof vi.spyOn>
  let exitSpy: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'oc-remove-'))
    cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(tmpDir)
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit called')
    })
    vi.mocked(confirm).mockResolvedValue(true)
  })

  afterEach(async () => {
    cwdSpy.mockRestore()
    exitSpy.mockRestore()
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('removes all managed framework files', async () => {
    await writeManifestFile(tmpDir, {
      managedPaths: {
        framework: ['.github/instructions/general.instructions.md'],
        customizable: [],
      },
    })
    await mkdir(join(tmpDir, '.github', 'instructions'), { recursive: true })
    await writeFile(join(tmpDir, '.github', 'instructions', 'general.instructions.md'), 'content')

    await remove({ pkgRoot: tmpDir, args: ['--all'] })

    expect(existsSync(join(tmpDir, '.github', 'instructions', 'general.instructions.md'))).toBe(false)
  })

  it('strips a root file the manifest wrongly filed under framework', async () => {
    // This test used to assert the opposite. Every release before this one wrote
    // `.github/copilot-instructions.md` into `framework`, so asserting it is
    // deleted locked in the exact loss the merged category was added to prevent.
    await writeManifestFile(tmpDir, {
      ide: 'vscode',
      ides: ['vscode'],
      managedPaths: {
        framework: ['.github/copilot-instructions.md'],
        customizable: [],
      },
    })
    const copilot = join(tmpDir, '.github', 'copilot-instructions.md')
    await mkdir(join(tmpDir, '.github'), { recursive: true })
    await writeFile(copilot, '# Our own instructions\n\nKEEP_THIS_LINE\n')

    await remove({ pkgRoot: tmpDir, args: ['--all'] })

    expect(existsSync(copilot)).toBe(true)
    expect(await readFileText(copilot, 'utf8')).toContain('KEEP_THIS_LINE')
  })

  it("strips the block from a co-owned root file but keeps the user's writing", async () => {
    // The tool created the merge; it may only undo its own half. Deleting the file
    // outright destroyed prose the user wrote before OpenCastle ever ran.
    await writeManifestFile(tmpDir, {
      managedPaths: { framework: [], customizable: [], merged: ['CLAUDE.md'] },
    })
    const claudeMd = join(tmpDir, 'CLAUDE.md')
    await writeFile(claudeMd, '# House rules\n\nNEVER_TOUCH_PAYMENTS\n')
    await writeManagedBlock(claudeMd, 'compiled instructions')

    await remove({ pkgRoot: tmpDir, args: ['--all'] })

    expect(existsSync(claudeMd)).toBe(true)
    const text = await readFileText(claudeMd, 'utf8')
    expect(text).toContain('NEVER_TOUCH_PAYMENTS')
    expect(text).not.toContain('compiled instructions')
  })

  it('deletes a co-owned root file that holds nothing but our block', async () => {
    await writeManifestFile(tmpDir, {
      managedPaths: { framework: [], customizable: [], merged: ['CLAUDE.md'] },
    })
    const claudeMd = join(tmpDir, 'CLAUDE.md')
    await writeManagedBlock(claudeMd, 'compiled instructions')

    await remove({ pkgRoot: tmpDir, args: ['--all'] })

    expect(existsSync(claudeMd)).toBe(false)
  })

  it('removes .opencastle/ directory', async () => {
    await writeManifestFile(tmpDir)
    expect(existsSync(join(tmpDir, '.opencastle'))).toBe(true)

    await remove({ pkgRoot: tmpDir, args: ['--all'] })

    expect(existsSync(join(tmpDir, '.opencastle'))).toBe(false)
  })

  it('removes legacy .opencastle.json manifest', async () => {
    await writeManifestFile(tmpDir)
    const legacyPath = join(tmpDir, '.opencastle.json')
    await writeFile(legacyPath, JSON.stringify({ version: '0.1.0', ide: 'vscode', installedAt: '', updatedAt: '' }))

    await remove({ pkgRoot: tmpDir, args: ['--all'] })

    expect(existsSync(legacyPath)).toBe(false)
  })

  it('cleans the gitignore block but keeps user entries', async () => {
    await writeManifestFile(tmpDir)
    await writeGitignoreWithBlock(tmpDir, 'node_modules\ndist\n')

    await remove({ pkgRoot: tmpDir, args: ['--all'] })

    const gitignorePath = join(tmpDir, '.gitignore')
    expect(existsSync(gitignorePath)).toBe(true)
    const { readFile } = await import('node:fs/promises')
    const content = await readFile(gitignorePath, 'utf8')
    expect(content).not.toContain(START_MARKER)
    expect(content).not.toContain(END_MARKER)
    expect(content).toContain('node_modules')
    expect(content).toContain('dist')
  })

  it('dry-run makes no changes', async () => {
    await writeManifestFile(tmpDir, {
      managedPaths: { framework: ['some-file.md'], customizable: [] },
    })
    await writeFile(join(tmpDir, 'some-file.md'), 'content')
    await writeGitignoreWithBlock(tmpDir)

    await remove({ pkgRoot: tmpDir, args: ['--all', '--dry-run'] })

    expect(existsSync(join(tmpDir, 'some-file.md'))).toBe(true)
    expect(existsSync(join(tmpDir, '.opencastle'))).toBe(true)
    const { readFile } = await import('node:fs/promises')
    const gitignore = await readFile(join(tmpDir, '.gitignore'), 'utf8')
    expect(gitignore).toContain(START_MARKER)
  })

  it('exits with error when no manifest found', async () => {
    await expect(remove({ pkgRoot: tmpDir, args: ['--all'] })).rejects.toThrow('process.exit called')
    expect(exitSpy).toHaveBeenCalledWith(1)
  })
})

// ── keep-files mode (the former `eject`) ─────────────────────────────────────

describe('remove --keep-files', () => {
  let tmpDir: string
  let cwdSpy: ReturnType<typeof vi.spyOn>
  let exitSpy: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'oc-remove-keep-'))
    cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(tmpDir)
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit called')
    })
    vi.clearAllMocks()
    vi.mocked(confirm).mockResolvedValue(true)
  })

  afterEach(async () => {
    cwdSpy.mockRestore()
    exitSpy.mockRestore()
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('drops the manifest but leaves generated files in place', async () => {
    await writeManifestFile(tmpDir, {
      managedPaths: { framework: ['keep-me.md'], customizable: [] },
    })
    await writeFile(join(tmpDir, 'keep-me.md'), 'content')

    await remove({ pkgRoot: tmpDir, args: ['--keep-files'] })

    expect(existsSync(join(tmpDir, 'keep-me.md'))).toBe(true)
    expect(existsSync(join(tmpDir, '.opencastle', 'manifest.json'))).toBe(false)
  })

  it('leaves the gitignore block alone', async () => {
    await writeManifestFile(tmpDir)
    await writeGitignoreWithBlock(tmpDir)

    await remove({ pkgRoot: tmpDir, args: ['--keep-files'] })

    const { readFile } = await import('node:fs/promises')
    const gitignore = await readFile(join(tmpDir, '.gitignore'), 'utf8')
    // The files remain managed-looking, so their ignore rules should survive.
    expect(gitignore).toContain(START_MARKER)
  })

  it('dry-run keeps the manifest', async () => {
    await writeManifestFile(tmpDir)
    await remove({ pkgRoot: tmpDir, args: ['--keep-files', '--dry-run'] })
    expect(existsSync(join(tmpDir, '.opencastle', 'manifest.json'))).toBe(true)
  })
})

// ── mode selection ───────────────────────────────────────────────────────────

describe('remove mode selection', () => {
  let tmpDir: string
  let cwdSpy: ReturnType<typeof vi.spyOn>
  let exitSpy: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'oc-remove-mode-'))
    cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(tmpDir)
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit called')
    })
    vi.clearAllMocks()
    vi.mocked(confirm).mockResolvedValue(true)
    vi.mocked(select).mockResolvedValue('keep-files')
  })

  afterEach(async () => {
    cwdSpy.mockRestore()
    exitSpy.mockRestore()
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('asks which mode to use when neither flag is given', async () => {
    await writeManifestFile(tmpDir, {
      managedPaths: { framework: ['keep-me.md'], customizable: [] },
    })
    await writeFile(join(tmpDir, 'keep-me.md'), 'content')

    await remove({ pkgRoot: tmpDir, args: [] })

    expect(select).toHaveBeenCalled()
    // Answered 'keep-files', so the generated file must survive.
    expect(existsSync(join(tmpDir, 'keep-me.md'))).toBe(true)
  })

  it('does not ask when a mode flag is supplied', async () => {
    await writeManifestFile(tmpDir)
    await remove({ pkgRoot: tmpDir, args: ['--keep-files'] })
    expect(select).not.toHaveBeenCalled()
  })

  it('skips the confirmation prompt with --yes', async () => {
    await writeManifestFile(tmpDir)
    await remove({ pkgRoot: tmpDir, args: ['--keep-files', '--yes'] })
    expect(confirm).not.toHaveBeenCalled()
  })

  it('aborts without touching anything when the user declines', async () => {
    await writeManifestFile(tmpDir, {
      managedPaths: { framework: ['keep-me.md'], customizable: [] },
    })
    await writeFile(join(tmpDir, 'keep-me.md'), 'content')
    vi.mocked(confirm).mockResolvedValue(false)

    await remove({ pkgRoot: tmpDir, args: ['--all'] })

    expect(existsSync(join(tmpDir, 'keep-me.md'))).toBe(true)
    expect(existsSync(join(tmpDir, '.opencastle', 'manifest.json'))).toBe(true)
  })
})

/**
 * The preview is the only thing standing between the user and an irreversible
 * command, so it has to describe what will actually happen. It used to print
 * "Will permanently delete" above a list that included files the command only
 * strips a section out of — a description of the behaviour from before those
 * files became co-owned.
 */
describe('the removal preview distinguishes deleted from edited', () => {
  let dir: string
  let cwdSpy: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'oc-preview-'))
    cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(dir)
    vi.mocked(confirm).mockResolvedValue(true)
  })

  afterEach(async () => {
    cwdSpy.mockRestore()
    await rm(dir, { recursive: true, force: true })
  })

  it('lists a co-owned root file under edited, not deleted', async () => {
    await writeManifestFile(dir, {
      ide: 'claude-code',
      ides: ['claude-code'],
      managedPaths: { framework: ['.claude/agents/'], customizable: [], merged: ['CLAUDE.md'] },
    })
    await writeFile(join(dir, 'CLAUDE.md'), '# Mine\n')

    const lines: string[] = []
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...a) => void lines.push(a.join(' ')))
    try {
      await remove({ pkgRoot: dir, args: ['--all', '--dry-run'] })
    } finally {
      logSpy.mockRestore()
    }

    const text = lines.join('\n')
    const deletedAt = text.indexOf('Will be deleted')
    const editedAt = text.indexOf('Edited, not deleted')
    const claudeAt = text.indexOf('CLAUDE.md')

    expect(editedAt, 'no "edited" section').toBeGreaterThan(-1)
    expect(claudeAt, 'CLAUDE.md listed under deleted').toBeGreaterThan(editedAt)
    expect(text).not.toContain('Will permanently delete')
    expect(text.slice(deletedAt, editedAt)).toContain('.claude/agents/')
  })
})

/**
 * The preview is a promise. This runs it twice — once as `--dry-run` to capture
 * what was promised, once for real — and holds the second to the first. Three
 * separate preview bugs got through review because each was checked by reading
 * the code rather than by comparing the two.
 */
describe('the preview matches what removal actually does', () => {
  let dir: string
  let cwdSpy: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'oc-promise-'))
    cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(dir)
    vi.mocked(confirm).mockResolvedValue(true)
  })

  afterEach(async () => {
    cwdSpy.mockRestore()
    await rm(dir, { recursive: true, force: true })
  })

  async function capture(args: string[]): Promise<string> {
    const lines: string[] = []
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...a) => void lines.push(a.join(' ')))
    try {
      await remove({ pkgRoot: dir, args })
    } finally {
      logSpy.mockRestore()
    }
    // Strip ANSI so the assertions read the text, not the colouring.
    return lines.join('\n').replace(/\u001b\[[0-9;]*m/g, '')
  }

  /** Paths listed under a heading, in order, until the next heading. */
  function section(text: string, heading: string): string[] {
    const start = text.indexOf(heading)
    if (start === -1) return []
    const rest = text.slice(start + heading.length)
    const end = rest.search(/\n\s{2}[A-Z]/)
    return [...(end === -1 ? rest : rest.slice(0, end)).matchAll(/^\s*[-~]\s+(\S+)/gm)].map((m) => m[1])
  }

  it('keeps every file it lists as edited, and deletes every file it lists as deleted', async () => {
    await writeManifestFile(dir, {
      ide: 'claude-code',
      ides: ['claude-code'],
      managedPaths: {
        framework: ['.claude/agents/'],
        customizable: [],
        merged: ['CLAUDE.md'],
      },
    })
    await mkdir(join(dir, '.claude', 'agents'), { recursive: true })
    await writeFile(join(dir, '.claude', 'agents', 'a.agent.md'), 'generated\n')
    // A root file with the user's own writing: must be kept.
    await writeFile(join(dir, 'CLAUDE.md'), '# Mine\n\nKEEP_THIS\n')
    await writeGitignoreWithBlock(dir)

    const promised = await capture(['--all', '--dry-run'])
    const willDelete = section(promised, 'Will be deleted')
    const willEdit = section(promised, 'Edited, not deleted')

    expect(willEdit, 'CLAUDE.md not promised as kept').toContain('CLAUDE.md')
    expect(willDelete.length).toBeGreaterThan(0)

    await capture(['--all', '--yes'])

    for (const p of willEdit) {
      if (p === '.gitignore') continue
      expect(existsSync(join(dir, p)), `promised to keep ${p}, but it is gone`).toBe(true)
    }
    for (const p of willDelete) {
      expect(existsSync(join(dir, p)), `promised to delete ${p}, but it is still there`).toBe(false)
    }
    expect(await readFileText(join(dir, 'CLAUDE.md'), 'utf8')).toContain('KEEP_THIS')
  })

  it('lists a root file holding only our block as deleted, not edited', async () => {
    await writeManifestFile(dir, {
      ide: 'claude-code',
      ides: ['claude-code'],
      managedPaths: { framework: [], customizable: [], merged: ['CLAUDE.md'] },
    })
    await writeManagedBlock(join(dir, 'CLAUDE.md'), 'compiled')

    const promised = await capture(['--all', '--dry-run'])
    expect(section(promised, 'Will be deleted')).toContain('CLAUDE.md')
    expect(section(promised, 'Edited, not deleted')).not.toContain('CLAUDE.md')

    await capture(['--all', '--yes'])
    expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(false)
  })

  it('names each path exactly once', async () => {
    await writeManifestFile(dir, {
      ide: 'claude-code',
      ides: ['claude-code'],
      managedPaths: { framework: [], customizable: ['.opencastle/'], merged: [] },
    })

    const promised = await capture(['--all', '--dry-run'])
    const listed = [...promised.matchAll(/^\s*[-~]\s+(\S+)/gm)].map((m) => m[1])
    expect(new Set(listed).size, `duplicate in ${JSON.stringify(listed)}`).toBe(listed.length)
  })

  it('does not mention .gitignore when the project has none', async () => {
    await writeManifestFile(dir, {
      ide: 'claude-code',
      ides: ['claude-code'],
      managedPaths: { framework: [], customizable: [], merged: [] },
    })
    const promised = await capture(['--all', '--dry-run'])
    expect(promised).not.toContain('.gitignore')
  })
})

/**
 * `--all --yes` is the form the help text and CI both use, so "previewed and
 * confirmed" is not a standard that holds for it — the confirmation is exactly
 * what `--yes` skips. `.opencastle/` holds prose the user wrote, and the same
 * command writes a backup for a root file it merely replaces.
 */
describe('uninstalling does not destroy what the user wrote in .opencastle/', () => {
  let dir: string
  let cwdSpy: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'oc-park-'))
    cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(dir)
    vi.mocked(confirm).mockResolvedValue(true)
  })

  afterEach(async () => {
    cwdSpy.mockRestore()
    await rm(dir, { recursive: true, force: true })
  })

  it('parks the directory instead of deleting it', async () => {
    await writeManifestFile(dir, {
      managedPaths: { framework: [], customizable: [], merged: [] },
    })
    await mkdir(join(dir, '.opencastle', 'project'), { recursive: true })
    await writeFile(join(dir, '.opencastle', 'project', 'decisions.md'), 'NEVER_FORCE_PUSH\n')

    await remove({ pkgRoot: dir, args: ['--all', '--yes'] })

    expect(existsSync(join(dir, '.opencastle')), 'the install is still here').toBe(false)
    const parked = join(dir, '.opencastle.removed', 'project', 'decisions.md')
    expect(existsSync(parked), 'nothing parked').toBe(true)
    expect(await readFileText(parked, 'utf8')).toContain('NEVER_FORCE_PUSH')
  })

  it('keeps an earlier rescue copy instead of overwriting it', async () => {
    // This test used to assert the opposite. Discarding the previous copy
    // defeats the one purpose of parking the directory: a user who uninstalls,
    // reinstalls, and uninstalls again lost the writing from the first round,
    // silently, while the closing message told them it was safe to look later.
    await writeManifestFile(dir, { managedPaths: { framework: [], customizable: [], merged: [] } })
    await mkdir(join(dir, '.opencastle.removed'), { recursive: true })
    await writeFile(join(dir, '.opencastle.removed', 'stale.md'), 'from last time\n')
    await mkdir(join(dir, '.opencastle'), { recursive: true })
    await writeFile(join(dir, '.opencastle', 'fresh.md'), 'this time\n')

    await remove({ pkgRoot: dir, args: ['--all', '--yes'] })

    expect(existsSync(join(dir, '.opencastle.removed', 'stale.md')), 'first rescue lost').toBe(true)
    expect(existsSync(join(dir, '.opencastle.removed.2', 'fresh.md')), 'second not parked').toBe(true)
  })
})

/**
 * The manifest is a committed file, and a pull request can change it as it can
 * change any other. So can a link. Neither may take a removal out of the project.
 */
describe('remove stays inside the project', () => {
  let base: string
  let dir: string
  let victim: string
  let cwdSpy: ReturnType<typeof vi.spyOn>

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'oc-inside-'))
    dir = join(base, 'app')
    // Its name starts as the project's does, which is not the same as being in it.
    victim = join(base, 'app-victim')
    await mkdir(dir)
    await mkdir(join(victim, 'agents'), { recursive: true })
    await writeFile(join(victim, 'agents', 'mine.md'), 'MINE\n')
    await writeFile(join(dir, 'index.js'), 'MINE\n')
    cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(dir)
    vi.mocked(confirm).mockResolvedValue(true)
  })

  afterEach(async () => {
    cwdSpy.mockRestore()
    await rm(base, { recursive: true, force: true })
  })

  async function captured(args: string[]): Promise<string> {
    const lines: string[] = []
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...a) => void lines.push(a.join(' ')))
    try {
      await remove({ pkgRoot: dir, args })
    } finally {
      logSpy.mockRestore()
    }
    return lines.join('\n')
  }
  const removeAll = (...args: string[]): Promise<string> => captured(['--all', ...args])

  const record = (managedPaths: Partial<Manifest['managedPaths']>, ide: 'vscode' | 'claude-code' | 'cursor' = 'claude-code'): Promise<void> =>
    writeManifestFile(dir, { ide, ides: [ide], managedPaths: { framework: [], customizable: [], ...managedPaths } })

  // Every path here leads into `base`, so that a broken guard costs a temporary
  // folder. Never add `/` or a path of the machine's own: this runs the removal.
  // `offLimits` refuses those in drop-targets.test.ts, where nothing is deleted.
  it.each([
    ['../'],
    ['../app-victim/'],
    ['../app-victim/agents/mine.md'],
    ['.claude/../../app-victim/'],
    ['.'],
    ['./'],
    [''],
  ])('refuses %j, says so, and still removes the rest', async (path) => {
    await record({ framework: [path, '.claude/agents/'] })
    await mkdir(join(dir, '.claude', 'agents'), { recursive: true })
    await writeFile(join(dir, '.claude', 'agents', 'a.agent.md'), 'generated\n')

    expect(await removeAll('--dry-run')).toContain(`! ${path} — not a path inside the project`)
    const text = await removeAll('--yes')

    expect(text).toContain(`! ${path} — not a path inside the project`)
    expect(existsSync(join(victim, 'agents', 'mine.md'))).toBe(true)
    expect(existsSync(join(dir, 'index.js'))).toBe(true)
    expect(existsSync(join(dir, '.claude'))).toBe(false)
  })

  it('refuses them in every list, an absolute path among them', async () => {
    const file = join(victim, 'agents', 'mine.md')
    await writeManagedBlock(file, 'another project’s block')
    const before = await readFileText(file, 'utf8')
    await record({ framework: [`${victim}/`], customizable: [file, '../app-victim/agents/'], merged: ['../app-victim/agents/mine.md'] })

    await removeAll('--yes')

    expect(await readFileText(file, 'utf8')).toBe(before)
    expect(readdirSync(base).sort()).toEqual(['app', 'app-victim'])
  })

  it.skipIf(process.platform === 'win32')('does not delete through a folder that is a link out of the project, or the link', async () => {
    await symlink(victim, join(dir, '.claude'))
    await mkdir(join(dir, '.agents'))
    await symlink(join(victim, 'agents'), join(dir, '.agents', 'skills'))
    await record({ framework: ['.claude/agents/', '.agents/skills/'] })

    const text = await removeAll('--yes')

    for (const rel of ['.claude/agents/', '.agents/skills/']) expect(text).toContain(`! ${rel} — leads outside the project, to `)
    expect(await readFileText(join(victim, 'agents', 'mine.md'), 'utf8')).toBe('MINE\n')
    expect((await lstat(join(dir, '.agents', 'skills'))).isSymbolicLink()).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('does not delete a link in a folder outside that leads back into the project', async () => {
    await mkdir(join(dir, 'shared', 'agents'), { recursive: true })
    const block = join(dir, 'shared', 'instructions.md')
    await writeManagedBlock(block, 'compiled instructions')
    await mkdir(join(victim, 'github', 'agents'), { recursive: true })
    await symlink(join(dir, 'shared', 'agents'), join(victim, 'github', 'agents', 'linked'))
    await symlink(block, join(victim, 'github', 'copilot-instructions.md'))
    await symlink(join(victim, 'github'), join(dir, '.github'))
    await record({ framework: ['.github/agents/linked/'], merged: ['.github/copilot-instructions.md'] }, 'vscode')

    const text = await removeAll('--yes')

    for (const rel of ['.github/agents/linked/', '.github/copilot-instructions.md']) expect(text).toContain(`! ${rel} — leads outside the project, to `)
    expect(readdirSync(join(victim, 'github')).sort()).toEqual(['agents', 'copilot-instructions.md'])
    expect(readdirSync(join(victim, 'github', 'agents'))).toEqual(['linked'])
  })

  it.skipIf(process.platform === 'win32')('takes out what it wrote through a folder linked to another in the project', async () => {
    await mkdir(join(dir, '.ai', 'claude', 'agents'), { recursive: true })
    await writeFile(join(dir, '.ai', 'claude', 'agents', 'a.agent.md'), 'generated\n')
    await writeFile(join(dir, '.ai', 'claude', 'mine.md'), 'MINE\n')
    await symlink('.ai/claude', join(dir, '.claude'))
    await record({ framework: ['.claude/agents/'] })

    expect(await removeAll('--yes')).not.toContain('Will not touch')

    expect(readdirSync(join(dir, '.ai', 'claude'))).toEqual(['mine.md'])
  })

  it.skipIf(process.platform === 'win32')('does not edit a .gitignore that is a link out of the project', async () => {
    await writeGitignoreWithBlock(victim)
    const before = await readFileText(join(victim, '.gitignore'), 'utf8')
    await symlink(join(victim, '.gitignore'), join(dir, '.gitignore'))
    await record({})

    const text = await removeAll('--yes')

    expect(text).toContain('! .gitignore — leads outside the project, to ')
    expect(text).not.toContain('~ .gitignore')
    expect(text).not.toMatch(/Removed .*\.gitignore/)
    expect(await readFileText(join(victim, '.gitignore'), 'utf8')).toBe(before)
  })

  it.skipIf(process.platform === 'win32')('parks the link of a linked .opencastle/, and changes nothing in the folder', async () => {
    await record({})
    const away = join(victim, 'opencastle')
    await rename(join(dir, '.opencastle'), away)
    for (const run of ['runs', 'logs', 'artifacts']) await mkdir(join(away, run))
    await symlink(away, join(dir, '.opencastle'))
    const before = readdirSync(away)

    await removeAll('--yes')

    expect(readdirSync(away)).toEqual(before)
    expect((await lstat(join(dir, '.opencastle.removed'))).isSymbolicLink()).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('does not go through a folder shared with the user that is a link', async () => {
    const prompts = join(victim, 'prompts')
    await mkdir(prompts)
    await writeFile(join(prompts, 'oc-bug-fix.prompt.md'), 'another project’s\n')
    await writeFile(join(prompts, 'bug-fix.prompt.md'), 'another project’s\n')
    await mkdir(join(dir, '.github'))
    await symlink(prompts, join(dir, '.github', 'prompts'))
    await record({ framework: ['.github/prompts/'] }, 'vscode')

    const text = await removeAll('--yes')

    expect(text).toMatch(/! \.github\/prompts\/ — leads outside the project, to /)
    expect(readdirSync(prompts).sort()).toEqual(['bug-fix.prompt.md', 'oc-bug-fix.prompt.md'])
  })

  it.skipIf(process.platform === 'win32')('does not edit a root file, an MCP config or settings that are links out of the project', async () => {
    const shared = {
      'CLAUDE.md': '',
      '.mcp.json': JSON.stringify({ mcpServers: { 'chrome-devtools': { command: 'npx', args: ['-y', 'chrome-devtools-mcp@latest'] }, mine: { command: 'mine' } } }, null, 2),
      '.claude/settings.json': JSON.stringify({ hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: 'npx -y opencastle promote memory --json' }] }] }, model: 'x' }, null, 2),
    }
    await mkdir(join(dir, '.claude'))
    await mkdir(join(victim, '.claude'))
    for (const [rel, text] of Object.entries(shared)) {
      await writeFile(join(victim, rel), text)
      await symlink(join(victim, rel), join(dir, rel))
    }
    await writeManagedBlock(join(victim, 'CLAUDE.md'), 'another project’s block')
    const read = async (): Promise<string[]> => Promise.all(Object.keys(shared).map((rel) => readFileText(join(victim, rel), 'utf8')))
    const before = await read()
    await record({ merged: ['CLAUDE.md'] })

    const text = await removeAll('--yes')

    expect(await read()).toEqual(before)
    for (const rel of Object.keys(shared)) {
      expect(text).toContain(`! ${rel} — leads outside the project, to `)
      expect((await lstat(join(dir, rel))).isSymbolicLink()).toBe(true)
    }
  })

  it.skipIf(process.platform === 'win32')('--keep-files leaves a hook in linked settings, and says it is still there', async () => {
    const settings = JSON.stringify({ hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: 'npx -y opencastle promote memory --json' }] }] } })
    await writeFile(join(victim, 'settings.json'), settings)
    await mkdir(join(dir, '.claude'))
    await symlink(join(victim, 'settings.json'), join(dir, '.claude', 'settings.json'))
    await record({ framework: ['../app-victim/'] })

    const text = await captured(['--keep-files', '--yes'])

    expect(text).toContain('! not the memory hook in .claude/settings.json: leads outside the project, to ')
    expect(text).not.toContain('../app-victim/')
    expect(await readFileText(join(victim, 'settings.json'), 'utf8')).toBe(settings)
    expect(existsSync(join(dir, '.opencastle', 'manifest.json'))).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('takes its block out through a link that stays inside the project, as init put it there', async () => {
    await writeFile(join(dir, 'AGENTS.md'), '# House rules\n\nNEVER_TOUCH_PAYMENTS\n')
    await writeManagedBlock(join(dir, 'AGENTS.md'), 'compiled instructions')
    await symlink('AGENTS.md', join(dir, 'CLAUDE.md'))
    await record({ merged: ['CLAUDE.md'] })

    const text = await removeAll('--yes')

    expect(text).not.toContain('Will not touch')
    expect(await readFileText(join(dir, 'AGENTS.md'), 'utf8')).toBe('# House rules\n\nNEVER_TOUCH_PAYMENTS\n')
    expect((await lstat(join(dir, 'CLAUDE.md'))).isSymbolicLink()).toBe(true)
  })
})
