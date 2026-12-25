---
name: self-improvement
description: "Keeps the team's memory: where what you learned goes (your memory, shared with the team when it is about the project, a lesson in .opencastle/lessons/, or a team skill for a procedure), and how lessons are cited, re-verified and graduated. Use when you confirm something true for anyone working in the repository (a fix after a failure, a convention, a decision, a quirk, a correction about the code), when you work out a procedure no skill covers, when you touch a lesson copied from memory, when doctor reports a lesson's cited code changed, or when the lessons index grows long or the lessons rule leaves lessons out."
---

# Self-Improvement

Lessons are the team's memory. A lesson is a trap or a rule that changes what the next agent does: a file in `.opencastle/lessons/`, committed with the change you made, so the team reviews it in that pull request. `.opencastle/LESSONS-LEARNED.md` is the index of every lesson. Claude Code, VS Code, Cursor and Windsurf load a shorter list before every task, the lessons rule: every `high` lesson, then the newest that fit in about 2,000 tokens. Both are rewritten from the lesson files — never edit them by hand.

## The team's or the user's

Decide when you learn it, by how you save it. Nobody sorts memories afterwards.

In Claude Code and VS Code, save it in your own memory as you normally do. When the session ends, OpenCastle copies what is about the project into a lesson, and leaves what is about the user. In any other assistant, record what is about the project as a lesson yourself (below).

| It is about | Save it as | For example |
|-------------|------------|-------------|
| The project: true for anyone working in this repository | About the project (a correction, a project note, a pointer to where something lives) | `pnpm build` fails without `CI=1` set; the user says "we never use default exports" |
| Another repository than the one this session started in | About the project, with `repository: <its folder's name>` in the memory's frontmatter: the lesson is written in that repository, not in this one. In any other assistant, record the lesson from that repository's folder | Working from `web`, you find that `api`'s tests need a local Redis: `repository: api` |
| One domain: the database, the API, the deploy | Written straight into that domain's skill or its file in `.opencastle/stack/`, in the same pull request | Every migration ships with a down file (`stack/database-config.md`); the staging API allows 10 requests a second (`stack/api-config.md`) |
| One unit that has a `SPEC.md` | Written into that `SPEC.md`, in the same pull request (**unit-specs**) | A reset code must also end open sessions |
| The user: true for them, wherever they work | About the user. It stays theirs and never becomes a lesson | They want short answers; they use fish; their role; their editor; paths on their machine |
| A procedure you had to work out, which no skill covers | A team skill, written in the same change (below) | How to run the end-to-end tests against a local database; the steps to release the mobile app |
| Every repository in the organisation | About the project, saying it holds in every repository; it graduates into the baseline's skill (below) | The company's deploy pipeline needs a manual approval; an internal service's API contract |
| This task only | Nothing | A one-off workaround; a guess you have not confirmed |

- Confirmed means the fix worked, the code shows it, or the user said so. A suspicion is not worth saving.
- A lesson changes what the next agent does. Ticket status and the history of the work belong in the tracker and the pull request.
- A correction from the user: about the code or the project, it is about the project; about how they want you to work with them, it is about the user.
- A title, the memory's description or `--title`, is at most 140 characters and states the trap and the fix: "`pnpm build` fails without `CI=1`: set it in the build script".
- A lesson copied from memory is category `general`, severity `medium`, and cites nothing. When your task touches one, set them in its file, and cite the code with `{{opencastle}} lesson verify <id> --cite <path>`.
- To change a lesson copied from memory, edit the memory. The next promote rewrites that lesson's title and body in place and keeps its category, severity and citations.
- A memory names one repository. For a lesson here that is about another, name that repository in its memory, run `{{opencastle}} promote memory`, and delete the copy it names here.

## Record a lesson

```sh
{{opencastle}} lesson --title "Short descriptive title" --category terminal --severity high \
  --problem "What was observed" --wrong "Failing approach" --correct "Working solution" \
  --why "Root cause" --cite src/lib/payments.ts:42
```

- Required: `--title`, `--category`, `--severity`, `--problem`. Fill `--wrong` and `--correct` too: the contrast is what makes a lesson usable. The categories, and when each applies: [LESSON-CATEGORIES.md](LESSON-CATEGORIES.md).
- `--cite` the code the lesson is about. When that code changes, `doctor` says the lesson may no longer hold.
- Exact error messages and commands, in code blocks. Never a token, key or password: describe it instead ("the Stripe test key in `.env`").
- One lesson per command. It prints the new id, and refuses a lesson holding a credential or citing a file that does not exist.
- A lesson that shows a gap in a skill or an instruction file: fix that file too.

Search the lessons themselves first — the index has titles only — so you do not record one twice:

```bash
rg -i "CRON_SECRET" .opencastle/lessons/ || true
```

## Write down a procedure

A lesson holds a fact. Steps you had to work out — to run, test, seed or release something in this repository — belong in a team skill, which an agent loads when a task matches. Write it once the steps have worked, in the same change:

1. Look for a skill that already covers it (`{{opencastle}} explain` lists them) and add to that one if there is.
2. Otherwise create `.opencastle/skills/<name>/SKILL.md`: `name` is the directory's name, in kebab-case; `description` is one line, what it is for and then "Use when …"; the body is the steps, each with the exact command and how to tell it worked.
3. Run `{{opencastle}} sync --yes`, which compiles it for every assistant, and commit the skill with the compiled copies. A lesson that holds the same steps: `{{opencastle}} lesson archive <id> --into .opencastle/skills/<name>/SKILL.md`.
4. Try it: give the skill and a matching task that is safe to repeat to a sub-agent, with nothing else, and check the result yourself. Where it first goes wrong, fix the skill, sync, and try with a new sub-agent.

## When cited code has changed

`doctor` names it: `<id> cites <file>, which has changed since it was verified`. Read the lesson against the code:

| Still true? | Run |
|-------------|-----|
| Yes | `{{opencastle}} lesson verify <id>` |
| Yes, but the code moved | `{{opencastle}} lesson verify <id> --cite <new/path.ts>` |
| No longer | `{{opencastle}} lesson archive <id> --into <file that now covers it>` |

## Graduate lessons

Every agent pays for the lessons rule before every task, so a lesson that has proven itself belongs in the skill, `.opencastle/stack/` file or instruction file it is about, where only the agents that need it read it. Past about 2,000 tokens the rule lists only the `high` lessons and the newest, and its last line says how many it left out; `doctor` warns when the index passes the same size. When the rule leaves lessons out, graduate them now. Candidates: one that recurs, a problem two lessons describe, older than 60 days and still true, `severity: high`, or one that holds in every repository.

1. Rewrite it as a rule or an example in that file, beside the rules it belongs with — a rule, not an incident report, and no new file. A lesson that holds in every repository belongs in the skill it is about in the organisation's baseline: change it there, and once the baseline version carrying it is installed here, archive it.
2. `{{opencastle}} lesson archive <id> --into <that file>`, or `--into skills/<name>` for a skill the baseline gives this repository. The lesson keeps its file and moves to the index's Archived section; never delete one.

Resolve two lessons that contradict each other before you merge either.
