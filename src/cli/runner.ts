import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun'

export function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

/**
 * The repository's root, spelled the way the project's path is.
 *
 * `--show-toplevel` follows links, so on macOS a project under `/var/…` had a
 * root under `/private/var/…`: every path compared against the project's own
 * spelling fell outside the repository, a baseline kept beside the project was
 * left out of the workflow's paths, and the CODEOWNERS found was named by a
 * path the user never typed. `--show-cdup` is the way up from the project,
 * applied to the project's own path.
 */
export function repoRootOf(projectRoot: string): string {
  const up = git(projectRoot, ['rev-parse', '--show-cdup'])
  return up === null ? projectRoot : resolve(projectRoot, up || '.')
}

export function packageManagerOf(root: string): PackageManager {
  if (existsSync(join(root, 'pnpm-lock.yaml'))) return 'pnpm'
  if (existsSync(join(root, 'yarn.lock'))) return 'yarn'
  if (existsSync(join(root, 'bun.lockb')) || existsSync(join(root, 'bun.lock'))) return 'bun'
  return 'npm'
}

/** The lockfile lives at the project, or — in a workspace — above it. */
export function findUp(start: string, names: string[], stop: string): string | null {
  let dir = start
  for (;;) {
    if (names.some((n) => existsSync(join(dir, n)))) return dir
    if (dir === stop) return null
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/**
 * How to run OpenCastle in this project, from a workflow, a hook, or a skill an
 * agent follows. The project's own copy when it has one: then every laptop and
 * CI run the version its lockfile pins, and nobody's global install decides the
 * output. Otherwise the release that compiled the project; with no project,
 * that is all there is to name.
 */
export function opencastleRunner(projectRoot: string | null, cliVersion: string, pm?: PackageManager): string {
  const released = `npx -y opencastle@${cliVersion}`
  if (projectRoot === null) return released
  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> } = {}
  try {
    pkg = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8'))
  } catch {
    pkg = {}
  }
  if (!(pkg.devDependencies?.opencastle ?? pkg.dependencies?.opencastle)) return released
  const manager = pm ?? (() => {
    const root = findUp(projectRoot, ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock'], repoRootOf(projectRoot))
    return root ? packageManagerOf(root) : 'npm'
  })()
  return manager === 'pnpm' ? 'pnpm exec opencastle' : manager === 'yarn' ? 'yarn opencastle' : 'npx --no opencastle'
}

/**
 * Where OpenCastle's own content names its command. A bare `npx opencastle`
 * there ran whatever release npm had cached or calls the latest, not the one
 * the project is compiled with.
 */
const COMMAND = '{{opencastle}}'

/** OpenCastle's own text with its command filled in. A team's text is never passed through this. */
export function fillCommand(text: string, runner: string): string {
  return text.replaceAll(COMMAND, runner)
}
