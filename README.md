# OpenCastle

<p align="center">
  <img src="opencastle-logo.png" alt="OpenCastle" width="480" />
</p>

<p align="center">
  <strong>What your team's AI learns stays with the team.</strong>
</p>

<p align="center">
  <a href="https://github.com/monkilabs/opencastle/stargazers"><img src="https://img.shields.io/github/stars/monkilabs/opencastle?style=flat" alt="GitHub stars" /></a>
  <a href="https://www.npmjs.com/package/opencastle"><img src="https://img.shields.io/npm/v/opencastle.svg?v=1" alt="npm version" /></a>
  <a href="https://github.com/monkilabs/opencastle/actions/workflows/ci.yml"><img src="https://github.com/monkilabs/opencastle/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://www.npmjs.com/package/opencastle"><img src="https://img.shields.io/npm/dm/opencastle.svg?v=1" alt="downloads" /></a>
</p>

<p align="center">
  <a href="https://www.opencastle.dev/">Website</a> &middot;
  <a href="docs/quickstart.md">Quickstart</a> &middot;
  <a href="https://www.opencastle.dev/docs/">Docs</a> &middot;
  <a href="ARCHITECTURE.md">Architecture</a> &middot;
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

<div align="center">

**English** · [Español](i18n/README.es.md) · [Português (Brasil)](i18n/README.pt-BR.md) · [Français](i18n/README.fr.md) · [Deutsch](i18n/README.de.md) · [简体中文](i18n/README.zh-CN.md)

</div>

Claude Code remembers the build that needs a flag and the staging API that rate-limits, but only on your machine. OpenCastle turns what your assistants learn into files in your repository. You review them in a pull request like code, and every teammate's assistant reads them before its next task.

It works with **Claude Code, GitHub Copilot, Cursor, Windsurf, Codex, OpenCode and Antigravity**, also side by side in one team. There is no server and no account.

**Does your whole team use GitHub Copilot?** Then [Copilot Memory](https://docs.github.com/en/copilot/concepts/agents/copilot-memory) may be enough: it shares what Copilot learns about a repository with everyone who can use it there. OpenCastle is for teams that mix assistants, or that want to review a lesson before others get it, and keep it in Git.

## See your own number first

Run this in a repository where you already use an assistant. You don't have to set anything up:

```bash
npx opencastle scan   # writes nothing, sends nothing, prints counts only
```

It answers with something like `Claude Code holds 87 memories about this repo; 0 reached a teammate.` It reads what Claude Code, VS Code and Codex keep on your machine, and never prints what a memory says. Cursor and Copilot Memory keep theirs on a server, so they aren't counted.

[![opencastle scan in a demo project: Claude Code holds 5 memories about this repo; 0 reached a teammate](website/public/opencastle-demo.jpg)](https://www.opencastle.dev/opencastle-demo.mp4)

▶ **[Watch the demo](https://www.opencastle.dev/opencastle-demo.mp4)** (1:44): from that number to a teammate's Cursor knowing what Claude Code learned.

## Quick start

You need Node.js 22.5 or newer and a Git repository.

```bash
npx opencastle init --dry-run   # shows every place it writes to, and writes nothing
npx opencastle init             # shows the same, asks once, and writes them
```

Every assistant gets its own files. For Claude Code that's about 60, for three assistants about 170. Commit them, like a lockfile:

| For Claude Code | What |
| --- | --- |
| `.opencastle/` | The source of all of it, for you to edit: facts about your project, lessons, settings |
| `CLAUDE.md` | A marked block below your own text, which stays as it is |
| `.claude/` | Agents, skills and commands. An assistant loads one only when a task needs it |
| `.claude/settings.json` | A hook. When a session ends, it runs `opencastle promote memory`, which writes the lessons |
| `.mcp.json` | MCP servers for the tools you use |

Then type `/oc:bootstrap-customizations` once in Claude Code or Copilot Chat. An agent fills in what the code couldn't say. In a new, empty project, leave that for later.

**Changed your mind?** `npx opencastle uninstall` takes it out again. Your own text, rules, skills and agents stay, and what you wrote in `.opencastle/` is kept in `.opencastle.removed/`.

**Would you rather have your assistant do it?** Paste this. It shows you the preview first, and waits for your yes:

> Set up OpenCastle in this repository by following https://www.opencastle.dev/llms.txt

The [walkthrough](docs/quickstart.md) takes ten minutes, and ends with the first change made with it.

## How a lesson travels

1. **Your agent learns something,** and saves it as it always does.
2. **It becomes a file.** When the session ends, the hook in Claude Code or VS Code writes a lesson into `.opencastle/lessons/`. A memory that your assistant marked as being about you stays on your machine. Read the rest before you commit it, as you'd read any change.
3. **Your team reviews it,** in the pull request with the work.
4. **Everybody's agent knows it.** Claude Code, Copilot, Cursor and Windsurf load the team's lessons before every task.

## Commands

| Command | What it does |
| --- | --- |
| `npx opencastle scan` | Counts what your assistants remember about this repository, and how much of it reached a teammate |
| `npx opencastle` | Says where you stand, and what to run next |
| `npx opencastle sync` | Writes every assistant's files again, after you changed `.opencastle/` |
| `npx opencastle sync --check` | Fails when a file no longer matches its source. `npx opencastle ci` sets it up on GitHub |
| `npx opencastle add stripe` | Adds an integration: its skill and its MCP server. `add --list` shows all 34 |
| `npx opencastle remove stripe` | Takes it out again |
| `npx opencastle doctor` | Finds setup problems, and checks what your MCP servers run |

[Every command and flag](https://www.opencastle.dev/docs/cli/).

## What your assistants get

- **Facts about your project, from the code:** its stack with the versions, its commands, routes and models.
- **13 agents** with a role each, such as developer, reviewer or security expert, and **18 skills**, such as testing or accessibility. You get those that fit your project, and can leave any out.
- **34 integrations,** such as Supabase, Stripe or Linear. `init` picks those your project uses.
- **One source for every assistant.** Each gets its own format, so a team can mix them, or switch.

An assistant reads about 3,000 tokens of this before every task: the instructions, and an index of the rest. `npx opencastle explain` shows what that is in your project.

## For more than one repository

An organisation can keep its standard in one npm package that every repository extends: instructions, skills, agents, and a policy for which MCP servers may run. A repository can be stricter than that, and never looser. See [OpenCastle for teams](https://www.opencastle.dev/docs/teams/).

## More

- [Concepts](https://www.opencastle.dev/docs/concepts/) and [troubleshooting](https://www.opencastle.dev/docs/troubleshooting/)
- [Contributing](CONTRIBUTING.md), and the [architecture](ARCHITECTURE.md)
- [Report a vulnerability](SECURITY.md) in private

MIT licence, see [LICENSE](LICENSE).
