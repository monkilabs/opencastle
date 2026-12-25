---
name: opencastle
description: "Sets up and maintains OpenCastle, which compiles a repository's .opencastle/ folder into the instructions, skills, agents and MCP config of GitHub Copilot, Claude Code, Cursor and other assistants. Use when a repository has an .opencastle/ folder and you change what its assistants are told, when `opencastle sync --check` fails, when a team wants several assistants to share one setup, or when what you learned should reach the whole team."
license: MIT
---

# OpenCastle

`.opencastle/` is the source. `opencastle sync` compiles it into the files each assistant reads, such as
`.github/copilot-instructions.md`, `.github/skills/` and `CLAUDE.md`. Those files are committed, and they are
output: **sync overwrites an edit made in one, without a warning**, and `sync --check` fails in CI until then.

## Run the project's version

OpenCastle is an npm package and needs Node.js 22.5 or newer. This skill writes `npx opencastle`. Run it as:

- `npx opencastle` when `package.json` lists `opencastle`.
- `npx -y opencastle@<version>` when it does not, with the `version` in `.opencastle/manifest.json`. A newer version
  would rewrite the team's files as a side effect of your change.
- `npx -y opencastle@latest` when there is no `.opencastle/manifest.json`, so the project is not set up yet.

`npx opencastle` alone changes nothing. It says which assistants the project compiles for, and whether their files
match their sources. When they do not, it suggests a sync: first see [When `sync --check` fails](#when-sync---check-fails).

## Change what the assistants are told

1. Search `.opencastle/` for what it already says on the subject, and change that text rather than add a second rule
   beside it. Two that disagree are both loaded.
2. Edit the source, never the compiled file:

   | To change | Edit |
   | --- | --- |
   | A rule for every task | `.opencastle/instructions/<name>.md`: plain Markdown, no frontmatter needed |
   | The project's facts: stack, commands, structure | `.opencastle/project.instructions.md` |
   | Details of one area: API, database, tests, deployment | `.opencastle/stack/<area>-config.md` |
   | Knowledge for one kind of task | `.opencastle/skills/<name>/SKILL.md` |
   | The tools the project uses, such as Stripe or Playwright | `npx opencastle add <name>` (`add --list` shows all) |

   Use a name of your own. A skill, an agent or an instruction with the name of one OpenCastle ships replaces the
   whole of it, for good: the team stops getting its updates. To add to a shipped one, write an instruction.
3. Run `npx opencastle sync --yes`, then `npx opencastle sync --check`, which exits 0 when the files match.
4. Read `npx opencastle review` and `git diff`. Done when the compiled files say what you meant and nothing else is
   gone: `sync --check` compares files with their sources, and passes on a source that is wrong.
5. The change is one commit: the source, the compiled files and `.opencastle/lock.json`.

Only the assistants the project compiles for get the change. If the team uses another, tell the user:
`npx opencastle init --customize` adds one.

Text of the team's own in a root file such as `CLAUDE.md`, outside the block marked `OpenCastle managed`, is theirs.
Sync keeps it, and you may edit it in place.

## When `sync --check` fails

It names each file that differs from its source. Before any sync, find out why each one differs:
`git log -p -- <file>` shows a committed edit, `git diff -- <file>` one that is not committed yet.

- **Someone edited the compiled file.** Copy what they wrote into `.opencastle/`, by the table above. An edit to a
  shipped agent or skill, such as a new rule for the developer agent, becomes an instruction that says whom it is for.
  Then sync, and check that their text is in a compiled file.
- **The source changed, and nobody synced.** Sync, and commit.
- **OpenCastle was upgraded.** Sync, and commit what it changed.
- **It says a newer OpenCastle compiled the project.** Run that version, or upgrade the project's
  with its package manager. `--allow-downgrade` would rewrite the team's files with the older one.

## Set up a repository

`init` adds about 70 files for one assistant and 120 for two, so the user decides before you run it.

1. Ask which assistants the team uses, unless they said so. Run
   `npx opencastle init --dry-run --yes --ides vscode,claude-code` with theirs (`init --help` lists the ids). It writes
   nothing.
2. Show the user what it printed, and ask whether to go on. The preview leaves these out, so tell them as well:
   - It adds a block to a root file the team already has, such as `CLAUDE.md`, below their own text.
   - It configures the MCP servers that the detected integrations bring. After `init`, `npx opencastle explain` names
     each server and what it runs, so report them then.
   - For Claude Code and VS Code it adds a hook that turns what an agent remembered about the project into a lesson when
     it is done.
   - A CI check can fail pull requests whose compiled files are out of date. It adds `opencastle` as a dev dependency.
     Ask whether they want it.
3. Run `npx opencastle init --yes --ides <the same ids>`.
4. Carry over the team's rules. What they wrote in a root file stays there, and **only the assistant that reads that
   file knows it**. Copy each rule that holds for all of them into `.opencastle/instructions/`, and tell the user the
   original can go.
5. Correct `.opencastle/project.instructions.md` and every file in `.opencastle/stack/` against the code and those rules.
   Without a lockfile, `init` assumes `npm`, for one.
6. Fill in what the code could not say: follow the `bootstrap-customizations` prompt, in
   `.github/prompts/oc.bootstrap-customizations.prompt.md` for Copilot or
   `.claude/commands/oc/bootstrap-customizations.md` for Claude Code.
7. Run `npx opencastle sync --yes`, then `npx opencastle sync --check` and `npx opencastle doctor`. Both exit 0 on a setup
   that contradicts the team, so also read the instructions each assistant now loads before every task. Done when every
   rule from step 4 is in them, and nothing there or in `.opencastle/stack/` disagrees with one.
8. If they want the CI check: add `opencastle` as a dev dependency with the project's own package manager, run
   `npx opencastle sync --yes` again, which points the hook at that copy, and then `npx opencastle ci`. Check that
   `.gitignore` lists `node_modules/`.

Leave the commit to the user unless they asked for it.

## Give the team what you learned

What the team decides is an instruction. A lesson is what an agent found out the hard way: a trap the next one would
hit too, confirmed by a fix that worked or by the code.

```sh
npx opencastle lesson --title "The seed script empties the uploads bucket" --category database --severity high \
  --problem "db:seed deleted the files of the running app" --wrong "npm run db:seed" \
  --correct "npm run db:seed -- --keep-files" --why "It resets storage before it writes" --cite scripts/seed.ts
```

Search `.opencastle/lessons/` first, so that you do not record one twice. Commit the lesson with the change it came
from. Never put a token, a key or a password in one, or anything that is about the user and not the project.

## When something is wrong

- `npx opencastle doctor` checks the setup and says how to fix each problem, MCP servers included.
- `npx opencastle explain` lists everything the assistants are given, and where each piece comes from.
- Every command and flag: <https://www.opencastle.dev/docs/cli/>.
