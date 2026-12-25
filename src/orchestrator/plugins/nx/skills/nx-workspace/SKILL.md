---
name: nx-workspace
description: "Nx workspace rules: running targets, affected commands, generators, project.json and the Nx MCP tools. Use when running or generating anything in an Nx monorepo, editing project.json, or reading its dependency graph."
---

# NX Workspace

Docs: https://nx.dev/getting-started/intro. Project name → location mapping: `.opencastle/project.instructions.md`.

## Never bypass NX

```bash
# FORBIDDEN — skips caching, parallelism, and dependency resolution:
npm test | npm run test | npm run lint | npm run build | npm run dev | npm start
npx jest | npx eslint | jest --coverage | eslint --fix
```

Always `npx nx run <project>:<target>` for one project, `npx nx affected -t <target>` for multi-project changes.

## Requirements

- Coverage must meet the threshold in the project's test config; reports land in the path that config sets.
- Lint always with `--fix`. CSS/SCSS uses a separate target: `npx nx run <project>:lint-styles --fix`.
- `npx nx run <project>:test -u` updates snapshots. `npx nx format --fix` after any generation.

## Query, don't guess

The Nx MCP server leaves out its workspace and generator tools unless it is started with `--no-minimal`. Ask the CLI for those.

| Ask | When |
|-----|------|
| `npx nx show projects` | First call — which projects there are; `--affected` for the changed ones |
| `npx nx show project <project> --json` | One project's targets and config |
| `npx nx graph --print` | Which project depends on which, as JSON |
| `npx nx list` | Local and installed plugins, and the ones to add when no generator fits |
| `npx nx list <plugin>` | One plugin's generators |
| `npx nx generate <generator> --help` | Required options and defaults for one generator |
| `nx_docs` (MCP) | Any config question; check before assuming |
| `nx_visualize_graph` (MCP) | Show the user the project or task graph; offered while their editor's Nx extension runs |
| `nx_current_running_tasks_details` (MCP) | Running/completed/failed tasks |
| `nx_current_running_task_output` (MCP) | Terminal output for one task |

## Generation

Prefer **local** generators over plugin generators — they encode repo conventions. Manual file creation is a last resort after `npx nx list` shows no plugin with a generator that fits. Read the generator's `--help`, then its source for side effects (config edits, dep installs).

```bash
npx nx generate <generator> <options> --dry-run --no-interactive   # preview
npx nx generate <generator> <options> --no-interactive
```

- **`--no-interactive` is mandatory** — prompts hang the run with no output.
- **Verify cwd first** — generators derive file placement from it.

After generating: `npx nx format --fix`, then lint/test/build the affected projects.

## Running tasks

Check `nx_current_running_tasks_details` before starting anything. **Continuous targets (`serve`, `dev`) are already running — read their output instead of re-running.** To rerun, use `npx nx run <taskId>` so NX context is preserved.
