/**
 * Keep the README and ARCHITECTURE.md honest.
 *
 * These files drifted badly before: the website advertised "51 skills" and a
 * generation-old model lineup, the README documented 19 commands including one
 * that printed "not yet implemented", and counts were asserted in four places
 * that were never checked against the tree. Anything a reader could verify by
 * running the tool should be verified here instead.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'

const repoRoot = resolve(import.meta.dirname, '..', '..')

/**
 * These suites ask the built CLI for its own `--help`, so they need `dist/`.
 *
 * Without it `bin/cli.mjs` cannot import the command module, `--help` prints
 * nothing, and every flag in the table reads as undocumented — 26 confusing
 * failures whose real cause is a missing build. `doctor-remedies`, `boundary` and
 * `dispatcher` already guarded themselves this way and these two did not, which is
 * exactly how a green local run became a red CI one: locally `dist/` was always
 * there because it had just been rebuilt.
 *
 * CI now builds before `npm test`, so nothing here is skipped there.
 */
const cliBuilt = existsSync(join(repoRoot, 'dist', 'cli', 'init.js'))
const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8')
const architecture = readFileSync(join(repoRoot, 'ARCHITECTURE.md'), 'utf8')
const cliSource = readFileSync(join(repoRoot, 'bin', 'cli.mjs'), 'utf8')

const orchestrator = join(repoRoot, 'src', 'orchestrator')
/** The Agent Plugins published from this repository, which tell agents to run the CLI. */
const ownPlugins = join(repoRoot, 'plugins')

function countDirEntries(dir: string, filter: (_name: string) => boolean): number {
  if (!existsSync(dir)) return 0
  return readdirSync(dir).filter(filter).length
}

const actual = {
  agents: countDirEntries(join(orchestrator, 'agents'), (n) => n.endsWith('.agent.md')),
  skills: countDirEntries(join(orchestrator, 'skills'), () => true),
  plugins: countDirEntries(join(orchestrator, 'plugins'), (n) => !n.endsWith('.ts')),
  // README.md documents the directory for contributors; it is not a template,
  // and no adapter installs it. shared-delivery-phase.md is the phase every
  // template ends with, compiled into each, not a template of its own — counting
  // it made the README say 9 while the template tables everywhere else list 8.
  workflows: countDirEntries(
    join(orchestrator, 'agent-workflows'),
    (n) => n.endsWith('.md') && n !== 'README.md' && n !== 'shared-delivery-phase.md',
  ),
}

/** Commands the dispatcher actually exposes in help. */
function visibleCommands(): string[] {
  const start = cliSource.indexOf('const VISIBLE = {')
  const body = cliSource.slice(start, cliSource.indexOf('}', start))
  return [...body.matchAll(/^\s{2}(?:'([^']+)'|([a-zA-Z_][\w-]*)):/gm)].map((m) => m[1] ?? m[2])
}

/** Commands the dispatcher exposes but does not advertise. */
function hiddenCommands(): string[] {
  const start = cliSource.indexOf('const HIDDEN = {')
  const body = cliSource.slice(start, cliSource.indexOf('}', start))
  return [...body.matchAll(/^\s{2}(?:'([^']+)'|([a-zA-Z_][\w-]*)):/gm)].map((m) => m[1] ?? m[2])
}

/** Commands the dispatcher reports as removed. */
function replacedCommands(): string[] {
  const start = cliSource.indexOf('const REPLACED = {')
  const body = cliSource.slice(start, cliSource.indexOf('\n}', start))
  return [...body.matchAll(/^\s{2}(?:'([^']+)'|([a-zA-Z_][\w-]*)):/gm)].map((m) => m[1] ?? m[2])
}

/** Files under `dir` with any of `exts`, recursively. */
function contentFilesFor(dir: string, exts: string[], out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) {
      // Installed dependencies are not our instructions, and a tool's own
      // node_modules would make every scan here read thousands of files.
      if (entry.name !== 'node_modules') contentFilesFor(p, exts, out)
    } else if (exts.some((e) => entry.name.endsWith(e))) out.push(p)
  }
  return out
}

describe('README counts match the tree', () => {
  it('states the real number of agents', () => {
    expect(readme).toContain(`${actual.agents} agents`)
  })

  it('states the real number of skills and plugins', () => {
    expect(readme).toContain(`${actual.skills} skills`)
    expect(readme).toContain(`${actual.plugins} integrations`)
    expect(readme).toContain(`shows all ${actual.plugins}`)
  })

  it('does not repeat the stale skill-count claim', () => {
    // The old copy said "51 skills" and "50+ skills"; neither was ever right.
    expect(readme).not.toMatch(/\b51 skills\b/)
    expect(readme).not.toMatch(/\b50\+ skills\b/)
  })
})

describe('docs describe the current CLI', () => {
  it('shows only commands that exist', () => {
    const visible = visibleCommands()
    const shown = [...readme.matchAll(/^opencastle ([a-z-]+)/gm)].map((m) => m[1])
    for (const cmd of shown) {
      expect(visible, `README shows "${cmd}", which the CLI does not expose`).toContain(cmd)
    }
  })

  it('never shows a removed command as usable', () => {
    for (const cmd of replacedCommands()) {
      // A bare "npx opencastle <removed>" or "opencastle <removed>" line.
      const usage = new RegExp(`^\\s*(?:npx )?opencastle ${cmd}\\b`, 'm')
      expect(readme, `README still shows removed command "${cmd}"`).not.toMatch(usage)
      expect(architecture, `ARCHITECTURE still shows removed command "${cmd}"`).not.toMatch(usage)
    }
  })

  it('documents every visible command in ARCHITECTURE', () => {
    for (const cmd of visibleCommands()) {
      expect(architecture, `ARCHITECTURE omits "${cmd}"`).toContain(`\`${cmd}`)
    }
  })
})

/**
 * The content in src/orchestrator/ is not documentation about the tool — it is
 * the tool's output, compiled into every user's project and read by their agent.
 * A removed command named here becomes an agent confidently running `opencastle
 * run --status` and getting exit 1. Nothing scanned these files, so the suite
 * passed while five of them instructed commands that no longer existed.
 */
describe('shipped content instructs only commands that exist', () => {
  const orchestratorRoot = join(repoRoot, 'src', 'orchestrator')

  // Beyond `src/orchestrator`: the website and the demo-video build inputs also
  // instruct people to run commands, and both had drifted. The video's narration
  // told viewers to run `opencastle dashboard`, a command removed on this branch —
  // and because nothing scanned `tools/`, it went to a rendered `.mp4` that is
  // published on the site. Fixing the script does not un-render the video, but it
  // does stop the next one being wrong.
  const load = (paths: string[]): Array<{ rel: string; text: string }> =>
    paths.map((p) => ({ rel: p.slice(repoRoot.length + 1), text: readFileSync(p, 'utf8') }))

  // Everything that instructs someone to run something. Safe for the check below
  // that looks for *specific* removed names.
  const files = load([
    ...contentFilesFor(orchestratorRoot, ['.md']),
    ...contentFilesFor(join(repoRoot, 'tools'), ['.md', '.sh', '.tape']),
    ...contentFilesFor(join(repoRoot, 'website', 'src'), ['.astro', '.md', '.mdx']),
    ...contentFilesFor(ownPlugins, ['.md']),
  ])

  // The invention check reads any word after `opencastle` as a command name, which
  // is only true of files that are all instructions. In website prose the phrase
  // "every opencastle command" is English, not a command called `command`. Keeping
  // the fuzzy check on the fuzzy-safe corpus is the honest split; widening it would
  // have meant a whitelist of English words, which is a worse test.
  const instructionFiles = load([
    ...contentFilesFor(orchestratorRoot, ['.md']),
    // The planner's templates: not compiled, but agents read them all the same.
    ...contentFilesFor(join(repoRoot, 'src', 'cli', 'convoy', 'prompts'), ['.md']),
    ...contentFilesFor(ownPlugins, ['.md']),
  ])

  it('has content to check', () => {
    expect(files.length).toBeGreaterThan(0)
  })

  // The demo video is built by scripts that call the entrypoint directly, and its
  // narration is plain text. Neither shape was read: the build ran
  // `node "$SCRIPT_DIR/../bin/cli.mjs" dashboard`, a removed command, and only
  // `opencastle <cmd>` was ever matched. Scripts and narration are read for that
  // check alone — the model and invention checks are written for prose.
  const toolScripts = load(contentFilesFor(join(repoRoot, 'tools'), ['.mjs', '.cjs', '.js', '.ts', '.txt']))

  /** Invocations of a removed command: by name, or through `bin/cli.mjs`. */
  const removedUsages = (cmd: string): RegExp[] => [
    new RegExp(`(?:npx )?opencastle ${cmd}(?![a-z-])`, 'g'),
    new RegExp(`cli\\.mjs["']?[ \\t]+${cmd}(?![a-z-])`, 'g'),
  ]

  it('recognises a removed command called through bin/cli.mjs', () => {
    // The line that went unnoticed, so the pattern is held to it.
    const line = 'node "$SCRIPT_DIR/../bin/cli.mjs" dashboard --seed --no-open &'
    expect(removedUsages('dashboard').some((re) => new RegExp(re.source).test(line))).toBe(true)
    // A subcommand of a real command is not the removed top-level one.
    expect(removedUsages('dashboard').some((re) => new RegExp(re.source).test('node bin/cli.mjs convoy dashboard'))).toBe(false)
  })

  it('names no removed command', () => {
    const offenders: string[] = []
    for (const cmd of replacedCommands()) {
      for (const usage of removedUsages(cmd)) {
        for (const file of [...files, ...toolScripts]) {
          for (const hit of file.text.matchAll(usage)) offenders.push(`${file.rel}: ${hit[0]}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('names no command that does not exist at all', () => {
    // Checking only the removed list catches names that used to work and misses
    // names that never did. `opencastle context-map` shipped to every user's
    // project this way, and exits 1. A positive list is the only shape that
    // catches an invention.
    const real = new Set([...visibleCommands(), ...hiddenCommands()])
    // Subcommands of `convoy`, which the dispatcher never sees directly.
    // `run` belongs here after all: `convoy run <spec>` is the form that reads
    // a spec, and it is what the planner's own hint prints. Removing
    // it from this list, on the reasoning that `convoy --help` did not name it,
    // sent every mention to `convoy --file` — a form the parser never read, which
    // answered a missing file with the status screen and exit 0.
    const subcommands = new Set(['resume', 'retry', 'dashboard', 'plan', 'run'])
    const offenders: string[] = []
    for (const file of instructionFiles) {
      for (const hit of file.text.matchAll(/opencastle ([a-z][a-z-]{2,})/g)) {
        const word = hit[1]
        if (real.has(word) || subcommands.has(word) || replacedCommands().includes(word)) continue
        offenders.push(`${file.rel}: opencastle ${word}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('names no model', () => {
    const pattern = /\b(claude[- ](?:opus|sonnet|haiku)[- ]?[\d.]+|gpt-[\d.]+|gemini[- ][\d.]+)/i
    const offenders = files
      .map((f) => ({ rel: f.rel, hit: f.text.match(pattern)?.[0] }))
      .filter((x) => x.hit)
      .map((x) => `${x.rel}: ${x.hit}`)
    expect(offenders).toEqual([])
  })

  // Other people's tools, held to a positive list the way our own commands are.
  // `npx npm-dedupe` (no such package), `rg --type tsx` (ripgrep has no such
  // type; `ts` covers .tsx) and `npx email dev` (the `email` binary is in
  // `react-email`, which the skill never installed) each shipped to every user
  // because nothing asked whether they run. A package joins this list once
  // `npm view <name> bin` shows the binary the content calls, or once the skill
  // that calls it says to install it.
  const NPX_PACKAGES = new Set([
    'opencastle', '@monkilabs/sengu', 'nx', 'playwright', 'cypress', 'jest', 'eslint', 'prisma', 'convex', 'expo',
    'create-expo-module', 'react-email', 'source-map-explorer', 'markdown-link-check',
    'license-checker', '@arethetypeswrong/cli', '@sentry/wizard', '@delorenj/mcp-server-trello', '@sosie/cli',
  ])
  /** ripgrep's own names, from `rg --type-list` — the ones a skill could want. */
  const RG_TYPES = new Set([
    'ts', 'typescript', 'js', 'json', 'css', 'html', 'md', 'markdown', 'py', 'python', 'go', 'rust',
    'java', 'kotlin', 'swift', 'ruby', 'php', 'sh', 'sql', 'yaml', 'toml', 'svelte', 'vue', 'graphql',
    'docker', 'c', 'cpp', 'csharp',
  ])
  const npxPackages = (text: string): string[] =>
    [...text.matchAll(/\bnpx (?:-y |--yes )?((?:@[a-z0-9-]+\/)?[a-z0-9][a-z0-9._-]*)/g)].map((m) => m[1])
  const rgTypes = (text: string): string[] =>
    [...text.matchAll(/\brg\b[^`\n|]*?\s(?:--type(?:-not)?[ =]|-[tT] ?)([a-z]+)/g)].map((m) => m[1])

  it('reads the package and the ripgrep type from the lines that shipped broken', () => {
    expect(npxPackages('Preview locally with `npx email dev`.')).toEqual(['email'])
    expect(npxPackages('`npx -y @sentry/wizard@latest -i nextjs`')).toEqual(['@sentry/wizard'])
    expect(rgTypes('`rg -n "useEffect" --type tsx src/`')).toEqual(['tsx'])
    expect(rgTypes('`rg -tts "x" src-tests/`')).toEqual(['ts'])
  })

  it('runs through npx only packages someone has checked', () => {
    const offenders = instructionFiles.flatMap((f) =>
      npxPackages(f.text).filter((p) => !NPX_PACKAGES.has(p)).map((p) => `${f.rel}: npx ${p}`))
    expect(offenders).toEqual([])
  })

  it('filters ripgrep only by types ripgrep has', () => {
    const offenders = instructionFiles.flatMap((f) =>
      rgTypes(f.text).filter((t) => !RG_TYPES.has(t)).map((t) => `${f.rel}: rg --type ${t}`))
    expect(offenders).toEqual([])
  })
})

/**
 * The CLI's own output is the closest thing to documentation most people read.
 * It shipped hints naming `opencastle start` and `opencastle plan`, both removed,
 * one of them the banner printed at the top of every planner run.
 */
describe('the CLI never tells you to run a removed command', () => {
  const cliDirPath = join(repoRoot, 'src', 'cli')

  const sources = readdirSync(cliDirPath)
    .filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts'))
    .map((n) => ({ rel: `src/cli/${n}`, text: readFileSync(join(cliDirPath, n), 'utf8') }))

  it('has sources to check', () => {
    expect(sources.length).toBeGreaterThan(0)
  })

  it('prints no removed command', () => {
    const offenders: string[] = []
    for (const cmd of replacedCommands()) {
      // `opencastle convoy run` is fine; a bare `opencastle run` is not. The
      // lookbehind spares prose like "the opencastle package root".
      const usage = new RegExp(`(?<!the )opencastle ${cmd}(?![a-z-])`, 'g')
      for (const src of sources) {
        for (const hit of src.text.matchAll(usage)) offenders.push(`${src.rel}: ${hit[0]}`)
      }
    }
    expect(offenders).toEqual([])
  })
})

describe('docs name no models', () => {
  const pattern = /\b(claude[- ](?:opus|sonnet|haiku)[- ]?[\d.]+|gpt-[\d.]+|gemini[- ][\d.]+)/i

  it('README names no model', () => {
    expect(readme.match(pattern)?.[0]).toBeUndefined()
  })

  it('ARCHITECTURE names no model', () => {
    expect(architecture.match(pattern)?.[0]).toBeUndefined()
  })

  it('ARCHITECTURE explains tiers instead', () => {
    expect(architecture).toMatch(/Capability Tiers/)
  })
})

describe('website matches the shipped CLI', () => {
  const websiteDir = join(repoRoot, 'website', 'src')

  function websiteFiles(dir: string, out: string[] = []): string[] {
    if (!existsSync(dir)) return out
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name)
      if (entry.isDirectory()) websiteFiles(p, out)
      else if (entry.name.endsWith('.astro')) out.push(p)
    }
    return out
  }

  const pages = websiteFiles(websiteDir).map((p) => ({
    rel: p.slice(repoRoot.length + 1),
    text: readFileSync(p, 'utf8'),
  }))

  it('has pages to check', () => {
    expect(pages.length).toBeGreaterThan(0)
  })

  it('shows no removed command as usable', () => {
    const offenders: string[] = []
    for (const cmd of replacedCommands()) {
      // Match an invocation, not prose that happens to contain the word.
      const usage = new RegExp(`(?:npx )?opencastle ${cmd}(?![a-z-])`)
      for (const page of pages) {
        const hit = page.text.match(usage)
        if (hit) offenders.push(`${page.rel}: ${hit[0]}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('names no model', () => {
    const pattern = /\b(claude[- ](?:opus|sonnet|haiku)[- ]?[\d.]+|gpt-[\d.]+|gemini[- ][\d.]+)/i
    const offenders = pages
      .map((p) => ({ rel: p.rel, hit: p.text.match(pattern)?.[0] }))
      .filter((x) => x.hit)
      .map((x) => `${x.rel}: ${x.hit}`)
    expect(offenders).toEqual([])
  })

  it('does not repeat the stale skill-count claims', () => {
    const offenders = pages
      .filter((p) => /\b51 skills\b|\b50\+ skills\b/.test(p.text))
      .map((p) => p.rel)
    expect(offenders).toEqual([])
  })

  it('lists no removed command in an embedded help block', () => {
    // The CLI reference page embedded a verbatim copy of the old help output.
    // Those are bare command names in a listing, not `opencastle <cmd>` calls,
    // so the invocation check above walked straight past them.
    const offenders: string[] = []
    for (const cmd of replacedCommands()) {
      const listing = new RegExp(`^\\s{2,}${cmd}\\s{2,}\\S`, 'm')
      for (const page of pages) {
        if (listing.test(page.text)) offenders.push(`${page.rel}: ${cmd}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('names no removed command in prose, not just in invocations', () => {
    // The CLI reference page described "every opencastle command — init, update,
    // eject, destroy, run, plan, dashboard, and doctor", five of which exit 1.
    // The invocation check walks past a comma-separated list of bare names.
    const offenders: string[] = []
    for (const page of pages) {
      for (const m of page.text.matchAll(/every opencastle command[^.]*\./g)) {
        for (const cmd of replacedCommands()) {
          if (new RegExp(`\\b${cmd}\\b`).test(m[0])) offenders.push(`${page.rel}: ${cmd}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('states plugin and command counts that match the tree', () => {
    const commands = visibleCommands().length
    const badges = pages.flatMap((p) => [...p.text.matchAll(/badge: '(\d+) (commands|plugins)'/g)].map((m) => ({ rel: p.rel, n: Number(m[1]), kind: m[2] })))
    for (const b of badges) {
      const expected = b.kind === 'commands' ? commands : actual.plugins
      expect(b.n, `${b.rel} claims ${b.n} ${b.kind}, tree has ${expected}`).toBe(expected)
    }
    const prose = pages.flatMap((p) => [...p.text.matchAll(/ships with (\d+)\+? plugins/g)].map((m) => ({ rel: p.rel, n: Number(m[1]) })))
    // The word-count claim drifted by 30,000 words when the content pass landed,
    // because the guard only knew about commands and plugins.
    const actualWords = readdirSync(orchestrator, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.md'))
      .reduce((n, e) => n + readFileSync(join(e.parentPath ?? orchestrator, e.name), 'utf8').split(/\s+/).filter(Boolean).length, 0)
    for (const page of pages) {
      for (const m of page.text.matchAll(/(\d+)K\+? words/g)) {
        const claimed = Number(m[1]) * 1000
        expect(
          Math.abs(claimed - actualWords) / actualWords,
          `${page.rel} claims ${m[0]}, tree has ~${Math.round(actualWords / 1000)}K`,
        ).toBeLessThan(0.1)
      }
    }
    for (const c of prose) {
      expect(c.n, `${c.rel} claims ${c.n} plugins, tree has ${actual.plugins}`).toBe(actual.plugins)
    }
  })

  it('names no retired agent', () => {
    const retired = [
      'Copywriter', 'SEO Specialist', 'Documentation Writer', 'API Designer',
      'Release Manager', 'Data Expert', 'Database Engineer', 'Session Guard',
    ]
    const offenders: string[] = []
    for (const name of retired) {
      for (const page of pages) {
        if (page.text.includes(name)) offenders.push(`${page.rel}: ${name}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('states the licence the LICENSE file actually grants', () => {
    // The footer said BSL 1.1 and the hero said "Free for Non-Commercial Use",
    // while LICENSE, package.json, and npm all say MIT — the site was telling
    // people they could not use commercially when the licence permits it.
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { license: string }
    expect(pkg.license).toBe('MIT')
    const offenders = pages
      .filter((p) => /BSL|Non-Commercial/i.test(p.text))
      .map((p) => p.rel)
    expect(offenders).toEqual([])
  })

  it('marks the convoy engine experimental where it is presented', () => {
    const landing = pages.find((p) => p.rel.endsWith('pages/index.astro'))
    expect(landing).toBeDefined()
    const idx = landing!.text.indexOf('Convoy Engine')
    expect(idx).toBeGreaterThan(-1)
    expect(landing!.text.slice(idx, idx + 200)).toMatch(/Experimental/i)
  })
})

describe('the pitch leads with shared memory', () => {
  it('says what the tool does before listing what is inside', () => {
    const does = readme.search(/OpenCastle turns what your assistants learn into files in your repository/i)
    const inside = readme.indexOf('## What your assistants get')
    expect(does).toBeGreaterThan(-1)
    expect(does).toBeLessThan(inside)
  })

  it('marks the convoy engine experimental wherever it is introduced', () => {
    const first = readme.search(/convoy/i)
    if (first === -1) return
    expect(readme.slice(Math.max(0, first - 80), first)).toMatch(/experimental/i)
  })
})

describe('quickstart stays runnable', () => {
  const quickstartPath = join(repoRoot, 'docs', 'quickstart.md')
  const quickstart = existsSync(quickstartPath) ? readFileSync(quickstartPath, 'utf8') : ''

  it('exists and is linked from the README', () => {
    expect(quickstart.length).toBeGreaterThan(0)
    expect(readme).toContain('docs/quickstart.md')
  })

  it('shows only commands the CLI exposes', () => {
    const visible = visibleCommands()
    const shown = [...quickstart.matchAll(/^(?:npx )?opencastle ([a-z-]+)/gm)].map((m) => m[1])
    for (const cmd of shown) {
      expect(visible, `quickstart shows "${cmd}", which the CLI does not expose`).toContain(cmd)
    }
  })

  it('the README names every file and folder that init writes for Claude Code', () => {
    // A reader read the whole page and still met 60 files, a changed CLAUDE.md
    // and a hook only in the diff.
    for (const path of ['.opencastle/', 'CLAUDE.md', '.claude/', '.claude/settings.json', '.mcp.json']) expect(readme).toContain(`| \`${path}\` |`)
    expect(readme).toContain('npx opencastle uninstall')
  })

  it('shows no removed command', () => {
    for (const cmd of replacedCommands()) {
      expect(quickstart).not.toMatch(new RegExp(`^\\s*(?:npx )?opencastle ${cmd}\\b`, 'm'))
    }
  })

  it('quotes the managed-block marker exactly as the code writes it', async () => {
    const { BLOCK_START } = await import('./managed-block.js')
    // The doc shows the marker so readers recognise it in their own files.
    const shown = quickstart.match(/<!-- >>> OpenCastle managed[^>]*>>> -->/)
    expect(shown, 'quickstart does not show the marker').toBeTruthy()
    expect(BLOCK_START).toContain('OpenCastle managed')
    expect(shown![0]).toBe(BLOCK_START)
  })
})

/**
 * Every flag our own documentation tells you to pass is one the command declares.
 *
 * The checks above validate the first word after `opencastle` and stop there, so
 * a line could name a real command and then hand it something it has never heard
 * of. Four did. `opencastle doctor --fix` exits 0 having repaired nothing — the
 * flag is not rejected, it is ignored, so an agent following the hooks protocol
 * believes it fixed the project. `opencastle init --ide claude-code` likewise
 * installs whatever was auto-detected and says nothing about the argument.
 *
 * `--help` is the command's own statement of what it accepts, so it is the oracle.
 * A flag that works but is undocumented fails this too, and that is the right
 * outcome: the fix is to document it.
 */
describe.skipIf(!cliBuilt)('documented flags are flags the command declares', () => {
  const GLOBAL = new Set(['--help', '-h', '--debug', '--version', '-v'])

  // The command *path*, not the first word. `convoy run --dry-run` is read by `run`,
  // and asking `convoy --help` about it says the flag does not exist — which is
  // how a correct line came to be reported as an error, and how the wrong "fix"
  // (rewriting every mention to `convoy --file`) got made.
  function helpFlags(path: string[]): Set<string> {
    const out = new Set<string>(GLOBAL)
    let text: string
    try {
      text = execFileSync('node', [join(repoRoot, 'bin', 'cli.mjs'), ...path, '--help'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (err) {
      text = String((err as { stdout?: string }).stdout ?? '')
    }
    // A command may declare that it takes arbitrary flags, and one does: `log`
    // records `--<field> <value>` pairs straight into the event, which is the
    // point of it. The placeholder in its own help is that declaration, so it is
    // read as one rather than special-cased by name here.
    if (/--<[a-z]/.test(text)) return new Set(['*'])
    for (const m of text.matchAll(/(--[a-z][a-z0-9-]*)/g)) out.add(m[1])
    return out
  }

  const scanned = [
    ...contentFilesFor(join(repoRoot, 'src', 'orchestrator'), ['.md']),
    ...contentFilesFor(join(repoRoot, 'tools'), ['.md', '.sh', '.tape']),
    ...contentFilesFor(join(repoRoot, 'website', 'src'), ['.astro', '.md', '.mdx']),
    ...contentFilesFor(ownPlugins, ['.md']),
    ...['README.md', 'ARCHITECTURE.md']
      .map((f) => join(repoRoot, f))
      .filter((f) => existsSync(f)),
  ].map((p) => ({ rel: p.slice(repoRoot.length + 1), text: readFileSync(p, 'utf8') }))

  it('has content to check', () => {
    expect(scanned.length).toBeGreaterThan(0)
  })

  it('passes no flag a command does not declare', () => {
    const real = new Set([...visibleCommands(), ...hiddenCommands()])
    const cache = new Map<string, Set<string>>()
    const offenders: string[] = []
    for (const file of scanned) {
      // One command line at a time, stopping at anything that ends a shell word
      // list — a pipe, a redirect, a backtick, a closing tag or end of line.
      for (const hit of file.text.matchAll(/(?:npx )?opencastle ([a-z][a-z-]*)((?:[ \t]+[^\n`|<>&]*)?)/g)) {
        const cmd = hit[1]
        if (!real.has(cmd)) continue
        // A bare word straight after the command is a subcommand, and its own
        // `--help` is the authority on the flags it reads.
        const sub = /^\s+([a-z][a-z-]*)(?=\s|$)/.exec(hit[2])?.[1]
        const path = sub ? [cmd, sub] : [cmd]
        const key = path.join(' ')
        if (!cache.has(key)) cache.set(key, helpFlags(path))
        const allowed = cache.get(key)!
        for (const f of hit[2].matchAll(/(?<![\w-])(--[a-z][a-z0-9-]*)/g)) {
          if (allowed.has('*')) continue
          if (!allowed.has(f[1])) offenders.push(`${file.rel}: opencastle ${cmd} … ${f[1]}`)
        }
      }
    }
    expect([...new Set(offenders)]).toEqual([])
  })
})

/**
 * Every flag a command *declares* is one it actually reads.
 *
 * The guard above is one-directional — it asks whether documented flags appear in
 * `--help` — and that is exactly how `--file` and `--prd` came to be declared in
 * `convoy --help` while the parser had no case for either. Both were accepted and
 * ignored: `convoy --file spec.yml` printed the status screen and exited without
 * reading the file, or checking that it existed. Eleven mentions in shipped agent
 * instructions were then "verified" against the very help text that was wrong,
 * because a declared flag whitelists itself.
 *
 * `--help` is a promise. This checks the code keeps it.
 */
describe('declared flags are flags the parser reads', () => {
  // A command and every module it hands work to. Delegates count: `sync --json`
  // is read in `sync-check.ts`, not in `sync.ts`, and leaving that out made this
  // test report a working flag as unread — a false alarm about the very thing it
  // was written to catch.
  const MODULES: Record<string, string[]> = {
    init: ['init.ts', 'targets.ts'],
    sync: ['sync.ts', 'update.ts', 'sync-check.ts'],
    add: ['add.ts'],
    doctor: ['doctor.ts'],
    remove: ['remove.ts'],
    convoy: ['convoy-cmd.ts'],
    log: ['log.ts'],
    lesson: ['lesson.ts'],
    review: ['review.ts'],
    explain: ['explain.ts'],
    ci: ['ci.ts'],
    baseline: ['baseline.ts'],
    plugin: ['plugin.ts'],
    promote: ['promote.ts'],
    fleet: ['fleet.ts'],
    scan: ['scan.ts'],
  }
  // Read by the entrypoint for every command, not by the modules.
  const HANDLED_BY_BIN = new Set(['--help', '--version', '--debug'])

  it('reads every flag it prints in --help', () => {
    const offenders: string[] = []
    for (const [cmd, files] of Object.entries(MODULES)) {
      const sources = files
        .map((f) => join(repoRoot, 'src', 'cli', f))
        .filter((f) => existsSync(f))
        .map((f) => readFileSync(f, 'utf8'))
      if (sources.length === 0) continue

      let help: string
      try {
        help = execFileSync('node', [join(repoRoot, 'bin', 'cli.mjs'), cmd, '--help'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch (err) {
        help = String((err as { stdout?: string }).stdout ?? '')
      }
      // Only the Options block: the usage lines name subcommands and paths, and a
      // flag documented as belonging to a subcommand is that subcommand's to read.
      const options = /\n\s*Options:\n([\s\S]*?)(\n\s*\n|$)/.exec(help)?.[1] ?? ''
      for (const m of options.matchAll(/(--[a-z][a-z0-9-]*)/g)) {
        const flag = m[1]
        if (HANDLED_BY_BIN.has(flag)) continue
        if (sources.some((s) => s.includes(`'${flag}'`) || s.includes(`"${flag}"`))) continue
        offenders.push(`${cmd} --help declares ${flag}, and ${files.join('/')} never reads it`)
      }
    }
    expect([...new Set(offenders)]).toEqual([])
  })
})

/**
 * The entrypoint's flag table matches what each command documents.
 *
 * `bin/cli.mjs` now refuses a flag a command does not read, which makes that table
 * a third place the flag set is written down — after the parser and the help text.
 * Three copies of one fact is the shape most of this branch's defects came from, so
 * the table is asserted against `--help` rather than trusted.
 *
 * The consequence of drift is not cosmetic. `sync --chekc --yes` — one transposed
 * letter plus the flag CI passes — used to run a full sync instead of a read-only
 * check, overwrite a hand-edited generated file, and exit 0. A table that falls
 * behind the help either rejects a flag that works or admits one that does not.
 */
describe.skipIf(!cliBuilt)('the CLI flag table matches the help text', () => {
  const table = (() => {
    const src = readFileSync(join(repoRoot, 'bin', 'cli.mjs'), 'utf8')
    const m = /const COMMAND_FLAGS = \{([\s\S]*?)\n\}/.exec(src)
    expect(m, 'COMMAND_FLAGS not found in bin/cli.mjs').toBeTruthy()
    const out = new Map<string, string[]>()
    for (const row of m![1].split('\n')) {
      const entry = /^\s*([a-z]+):\s*\[(.*?)\],?\s*$/.exec(row)
      if (entry) out.set(entry[1], [...entry[2].matchAll(/'(-{1,2}[\w-]+)'/g)].map((x) => x[1]))
    }
    return out
  })()

  it('found the table', () => {
    expect(table.size).toBeGreaterThanOrEqual(5)
  })

  it('admits every flag the command documents, and no others', () => {
    // `--help`/`-h` and the other globals are handled by the entrypoint and are
    // allowed everywhere, so they are excluded from both sides of the comparison.
    const GLOBAL = new Set(['--help', '-h', '--version', '-v', '--debug'])
    const problems: string[] = []
    for (const [cmd, allowed] of table) {
      let help: string
      try {
        help = execFileSync('node', [join(repoRoot, 'bin', 'cli.mjs'), cmd, '--help'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch (err) {
        help = String((err as { stdout?: string }).stdout ?? '')
      }
      const options = /\n\s*Options:\n([\s\S]*?)(\n\s*\n|$)/.exec(help)?.[1] ?? ''
      // Only the flag column. Matching anywhere picked flags out of the prose in
      // the descriptions — "non-zero" yielded `-zero`, "dry-run" yielded `-run`.
      const documented = new Set(
        options
          .split('\n')
          .flatMap((line) => {
            const head = /^\s{2,}(-{1,2}[a-z][\w-]*(?:,\s*-{1,2}[a-z][\w-]*)*)/.exec(line)
            return head ? [...head[1].matchAll(/-{1,2}[a-z][\w-]*/g)].map((x) => x[0]) : []
          })
          .filter((f) => !GLOBAL.has(f)),
      )
      const listed = new Set(allowed.filter((f) => !GLOBAL.has(f)))
      for (const f of documented) {
        // A documented flag the table omits would be rejected by the entrypoint.
        if (!listed.has(f)) problems.push(`${cmd}: --help documents ${f}, the table would reject it`)
      }
      for (const f of listed) {
        // The reverse is allowed only for a spelling the help does not print but
        // the parser accepts, e.g. `--dryRun` beside `--dry-run`. Anything else is
        // a flag the table admits and nothing documents.
        //
        // Compared on the name, with the leading dashes stripped: camelising the
        // whole token turned `--dry-run` into `-DryRun` and never matched anything.
        const camelise = (x: string): string =>
          x.replace(/^-+/, '').replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
        const alias = [...documented].some((d) => camelise(d) === camelise(f))
        if (!documented.has(f) && !alias) {
          problems.push(`${cmd}: the table admits ${f} and --help never mentions it`)
        }
      }
    }
    expect([...new Set(problems)]).toEqual([])
  })
})
