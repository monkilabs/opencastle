#!/usr/bin/env node
/* global console, process */

import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { readFile } from 'node:fs/promises'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const pkgRoot = resolve(__dirname, '..')

const [, , first, ...given] = process.argv
// `opencastle help sync` is `opencastle sync --help`; it printed the top-level
// help instead, which does not have the command's options.
const helpFor = first === 'help' && given[0] && !given[0].startsWith('-') ? given[0] : null
const command = helpFor ?? first
const rawArgs = helpFor ? ['--help'] : given

// A reader that stops early — `opencastle explain | head` — closes the pipe, and
// the next write raised EPIPE as an unhandled error: a stack trace after the
// lines that were wanted. Stop quietly instead, as `cat` and `git` do.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (err) => {
    if (err && err.code === 'EPIPE') process.exit(0)
    throw err
  })
}

/**
 * `--flag=value` and `--flag value` are the same thing.
 *
 * Every command parses by matching the literal token, so only the space form
 * worked — and the `=` form is what our own shipped documentation tells agents to
 * run. `opencastle log --type=delegation …`, the line in the agent-hooks protocol
 * that fires on every delegation, exited 1 with "--type is required" because
 * `--type=delegation` is not the token `--type`. Split once, here, so no command
 * can disagree about which forms it accepts.
 *
 * Only the first `=` splits, so a value may contain one. `--` alone is left as
 * it is, and a bare `=` in a positional is untouched.
 */
function expandEqualsForm(argv) {
  const out = []
  for (const arg of argv) {
    if (arg.startsWith('--') && arg.length > 2 && arg.includes('=')) {
      const at = arg.indexOf('=')
      out.push(arg.slice(0, at), arg.slice(at + 1))
    } else {
      out.push(arg)
    }
  }
  return out
}

const args = expandEqualsForm(rawArgs)

/**
 * Flags each command reads, for the commands whose flag set is closed.
 *
 * A misspelled flag used to be accepted and ignored. `opencastle sync --chekc
 * --yes` — one transposed letter, plus the flag CI passes — silently ran a full
 * sync instead of a read-only check, overwrote a hand-edited generated file, and
 * exited 0. `doctor --fix` exits 0 having repaired nothing, which is how it came
 * to be documented in the shipped agent-hooks protocol.
 *
 * Only closed sets are listed. `convoy` takes a free-text task and dispatches to
 * subcommands with their own options; `log` records any `--<field> <value>` pair
 * by design, and its help says so. Those two validate their own input.
 *
 * `docs-accuracy.test.ts` asserts this table against each command's `--help`, so
 * the two cannot drift.
 */
// `--version` is not here: it is read only as the first argument (below), so a
// command given it is refused rather than run as if it had not been.
const GLOBAL_FLAGS = ['--help', '-h', '--debug']
const COMMAND_FLAGS = {
  init: ['--allow-downgrade', '--assistants', '--customize', '--dry-run', '--dryRun', '--ides', '--nested', '--reconfigure', '--yes', '-y'],
  sync: ['--allow-downgrade', '--check', '--dry-run', '--dryRun', '--force', '--json', '--reconfigure', '--yes'],
  update: ['--allow-downgrade', '--check', '--dry-run', '--dryRun', '--force', '--json', '--reconfigure', '--yes'],
  doctor: [],
  remove: ['--all', '--dry-run', '--keep-files', '--yes'],
  uninstall: ['--all', '--dry-run', '--keep-files', '--yes'],
  add: ['--dry-run', '--list'],
  review: ['--base', '--markdown', '--json'],
  explain: ['--all', '--json'],
  ci: ['--owners', '--force', '--dry-run'],
  baseline: ['--name', '--json'],
  plugin: ['--check', '--name', '--owner', '--json'],
  promote: ['--to', '--from', '--force', '--dry-run', '--json'],
  fleet: ['--json'],
  scan: ['--json'],
}

/** The first flag in `argv` this command does not read, or null. */
function unknownFlag(command, argv) {
  const known = COMMAND_FLAGS[command]
  if (!known) return null
  const allowed = new Set([...known, ...GLOBAL_FLAGS])
  for (const arg of argv) {
    if (arg === '--') break
    if (!arg.startsWith('-') || arg === '-') continue
    if (!allowed.has(arg)) return arg
  }
  return null
}


// node:sqlite is still flagged experimental and prints a warning on import. It is
// an implementation detail of the convoy store, so it should not appear in the
// output of a status or sync run. Other warnings pass through untouched.
// Node installs its own warning printer at startup, so replace it rather than
// adding a second listener.
process.removeAllListeners('warning')
process.on('warning', (warning) => {
  if (warning.name === 'ExperimentalWarning' && /SQLite/i.test(warning.message)) return
  console.error(`${warning.name}: ${warning.message}`)
})

const HELP = `
  🏰 opencastle — what your team's AI learns stays with the team, in every teammate's assistant

  Usage:
    npx opencastle <command> [options]

  Commands:
    (none)      Show project status and what to do next
    scan        Count what your assistants remember here, and what reached your team
    init        Set up this project (detects your stack and existing config)
    sync        Recompile the generated config for every target
    add         Add an integration, e.g. "add supabase"
    remove      Remove an integration, e.g. "remove supabase"
    doctor      Diagnose setup problems
    uninstall   Remove OpenCastle from this project; your own files stay

  Teams:
    explain     What every assistant here is given, and what you need to set up
    review      What a change does to the assistants (for pull requests)
    ci          Add the drift and policy check to GitHub Actions
    baseline    Create or check a baseline many repositories extend
    plugin      Check an Agent Plugin, build Claude Code's files, index a marketplace
    promote     Make a skill or memory from your own assistant the team's
    fleet       Versions and drift across many repositories

  Experimental:
    convoy      Plan multi-step work and run it with agents in parallel

  Options:
    --dry-run        Preview changes without writing files
    --yes            Skip confirmation prompts
    --json           Machine-readable output where supported
    --help, -h       Show help for a command
    --version, -v    Show version number

  Run "opencastle <command> --help" for command-specific options.
`

/**
 * Commands shown in help. Everything a human is expected to run lives here.
 */
const VISIBLE = {
  scan: () => import('../dist/cli/scan.js'),
  init: () => import('../dist/cli/init.js'),
  sync: () => import('../dist/cli/sync.js'),
  add: () => import('../dist/cli/add.js'),
  doctor: () => import('../dist/cli/doctor.js'),
  remove: () => import('../dist/cli/remove.js'),
  uninstall: () => import('../dist/cli/uninstall.js'),
  convoy: () => import('../dist/cli/convoy-cmd.js'),
  explain: () => import('../dist/cli/explain.js'),
  review: () => import('../dist/cli/review.js'),
  ci: () => import('../dist/cli/ci.js'),
  baseline: () => import('../dist/cli/baseline.js'),
  plugin: () => import('../dist/cli/plugin.js'),
  promote: () => import('../dist/cli/promote.js'),
  fleet: () => import('../dist/cli/fleet.js'),
}

/**
 * Reachable but deliberately absent from help.
 *
 * `lesson` is called by agents from generated instructions, not by people —
 * listing it taught users a vocabulary they never needed. `update` is the
 * pre-rename name of `sync`, kept so existing scripts keep working.
 */
const HIDDEN = {
  lesson: () => import('../dist/cli/lesson.js'),
  update: () => import('../dist/cli/sync.js'),
}

/**
 * Commands that were removed, mapped to what replaces them. Kept as a lookup so
 * anyone with the old command in a script gets a pointer instead of "unknown".
 */
const REPLACED = {
  eject: 'npx opencastle remove --keep-files',
  destroy: 'npx opencastle remove --all',
  run: 'npx opencastle convoy run',
  plan: 'npx opencastle convoy "<task>"',
  start: 'npx opencastle convoy "<task>"',
  validate: 'npx opencastle convoy run  (validation is automatic)',
  dashboard: 'npx opencastle convoy dashboard',
  insights: null,
  artifacts: null,
  agents: null,
  baselines: null,
  skills: null,
  package: null,
  dispute: null,
  // Agents logged every session by hand; it never happened consistently, and
  // a record nobody can rely on is worse than none. Convoy runs log themselves.
  log: null,
}

/** Words people try for something that has another name here. */
const MEANT = {
  status: 'npx opencastle',
  list: 'npx opencastle add --list',
  integrations: 'npx opencastle add --list',
  version: 'npx opencastle --version',
  setup: 'npx opencastle init',
  install: 'npx opencastle init',
  upgrade: 'npx opencastle@latest sync',
  check: 'npx opencastle sync --check',
  delete: 'npx opencastle uninstall',
}

const commands = { ...VISIBLE, ...HIDDEN }

// No command is itself a command: report state and the next step. A leading flag
// belongs to it too — `opencastle --json` is documented in the help text, in
// status's own help, and on the website, and used to answer "Unknown command".
if (!command || command.startsWith('-')) {
  // `--debug` is global; alone it is the status command with stack traces on.
  const bare = ['--json', '--help', '-h', '--debug']
  if (!command || bare.includes(command)) {
    if (command === '--help' || command === '-h') {
      console.log(HELP)
      process.exit(0)
    }
    // Same try/catch as every other command. This path sat outside it, so the
    // one command users run most — the bare `opencastle` — answered an
    // unreadable manifest with a raw Node stack trace, while `doctor` on the
    // same project printed a one-line "✗ EACCES: …".
    try {
      const mod = await import('../dist/cli/status.js')
      await mod.default({ pkgRoot, args: command ? [command, ...args] : [] })
    } catch (err) {
      console.error(`\n  ✗ ${err.message}\n`)
      if (args.includes('--debug')) console.error(err)
      process.exit(1)
    }
    process.exit(0)
  }
}

if (command === '--help' || command === '-h' || command === 'help') {
  console.log(HELP)
  process.exit(0)
}

// Only as the first argument. Anywhere else `-v` can be a value — `opencastle
// log --task -v` used to print the version and record nothing — or a word of
// a convoy task.
if (command === '--version' || command === '-v') {
  const pkg = JSON.parse(await readFile(resolve(pkgRoot, 'package.json'), 'utf8'))
  console.log(pkg.version)
  process.exit(0)
}

if (!commands[command]) {
  if (command in REPLACED) {
    const replacement = REPLACED[command]
    console.error(`\n  "${command}" has been removed.`)
    if (replacement) {
      console.error(`  Use instead: ${replacement}\n`)
    } else {
      console.error(`  Run "opencastle --help" to see the current commands.\n`)
    }
    process.exit(1)
  }
  const { nearest } = await import('../dist/cli/nearest.js')
  const close = nearest(command, [...Object.keys(VISIBLE), ...Object.keys(MEANT)])
  const meant = MEANT[command] ?? (close && (MEANT[close] ?? `npx opencastle ${close}`))
  console.error(`\n  Unknown command: ${command}`)
  if (meant) console.error(`  Did you mean: ${meant}`)
  console.error(`  All commands: npx opencastle --help\n`)
  process.exit(1)
}

// Refused before the command runs, because for `sync` the difference between a
// recognised flag and an ignored one is the difference between reading the project
// and rewriting it.
const stray = unknownFlag(command, args)
if (stray) {
  const known = [...COMMAND_FLAGS[command], ...GLOBAL_FLAGS].sort()
  console.error(`\n  ✗ Unknown option for "${command}": ${stray}`)
  const { nearest } = await import('../dist/cli/nearest.js')
  const close = nearest(stray, known.filter((flag) => flag.startsWith('--')))
  if (close) console.error(`  Did you mean ${close}?`)
  if (stray === '--version' || stray === '-v') console.error('  For the version, put it first: opencastle --version')
  console.error(`  Accepts: ${known.join(' ')}`)
  console.error(`  Run "opencastle ${command} --help" for what each one does.\n`)
  process.exit(1)
}

try {
  const mod = await commands[command]()
  await mod.default({ pkgRoot, args })
} catch (err) {
  // Node puts the path on the error object but not always in the message —
  // `EISDIR` in particular reads "illegal operation on a directory, read" with
  // nothing to act on. Every guarded reader in the codebase prefixes the
  // filename for that reason; this is the catch-all for the ones that throw.
  const where = err.path && !String(err.message).includes(err.path) ? ` (${err.path})` : ''
  console.error(`\n  ✗ ${err.message}${where}\n`)
  if (args.includes('--debug')) console.error(err)
  process.exit(1)
}
