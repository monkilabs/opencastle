# OpenCastle's plugin

One skill that teaches your assistant to use [OpenCastle](../../README.md): set it up in a repository, change what the
team's assistants are told, fix a failing `sync --check`, and record a lesson for the whole team.

In GitHub Copilot CLI:

```bash
copilot plugin install monkilabs/opencastle:plugins/opencastle
```

Then ask for what you want, such as "set up OpenCastle here" or "make this a rule for the whole team".

You do not need the plugin in a repository that already uses OpenCastle for your assistant. The compiled files say the
same.

## What it runs

The plugin holds text only: this file, [`plugin.json`](plugin.json) and the
[skill](skills/opencastle/SKILL.md). It has no hook, no MCP server and no script, so nothing runs when you install it
or start a session.

The skill has the assistant run the `opencastle` CLI through `npx`, with your assistant's usual permission prompt. npx
uses the version in the project's `package.json`, or the latest one from npm when the project has none. CI publishes
each version from this repository's tag `v<version>` with npm provenance, which `npm audit signatures` checks. The CLI
has three dependencies: `smol-toml`, `valibot` and `yaml`.

## What the CLI writes

`npx opencastle init` writes into the repository, and the skill has the assistant show you the list and ask first:

- The instructions, skills, agents and prompts of the assistants you choose, and their source in `.opencastle/`.
- **MCP servers** for the integrations it detects, such as Playwright or Stripe, in each assistant's own MCP file. A
  server that runs a package is pinned to an exact version.
- **A hook** for Claude Code (`.claude/settings.json`, when a session ends) and VS Code
  (`.github/hooks/opencastle.json`, when an agent stops). It runs `opencastle promote memory`, from the project's own
  copy or, without one, at the exact version that compiled the project. That reads what the assistant remembered about
  this repository on your machine and writes it to `.opencastle/lessons/`. It leaves out what is about you, and
  anything that looks like a credential. A memory that names another repository goes to that one, when its checkout is
  in the same folder and uses OpenCastle. The hook commits nothing, so you see each lesson in the diff.

`npx opencastle remove --all` deletes what OpenCastle generated. Your own text in a root file stays, and `.opencastle/`
moves to `.opencastle.removed/`.
