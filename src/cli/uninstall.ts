import type { CliContext } from './types.js'
import { removeOpenCastle } from './remove.js'
import { c } from './prompt.js'

/** Take OpenCastle out of the project. `remove` with no name does the same, as it did before it had one. */

const UNINSTALL_HELP = `
  npx opencastle uninstall [options]

  Remove OpenCastle from this project. Shows what goes and what stays, and
  asks before it does anything. Your own text, skills and agents stay.

  Options:
    --all           Delete every generated file
    --keep-files    Keep the generated files and stop managing them
    --dry-run       Show what would happen, and change nothing
    --yes           Don't ask. Needs --all or --keep-files
    --help, -h      Show this help
`

export default async function uninstall({ args }: CliContext): Promise<void> {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(UNINSTALL_HELP)
    return
  }
  const names = args.filter((a) => !a.startsWith('-'))
  if (names.length > 0) {
    console.error(`\n  ${c.red('✗')} "uninstall" removes all of OpenCastle, so it takes no names.`)
    console.error(`  ${c.dim('To remove one integration:')} ${c.cyan(`npx opencastle remove ${names[0]}`)}\n`)
    process.exit(1)
  }
  await removeOpenCastle(args)
}
