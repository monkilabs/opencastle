---
description: 'Scaffold new skill file with proper frontmatter, structure, registration. Use when adding new domain skill to AI configuration.'
agent: 'Team Lead (OpenCastle)'
---

<!-- ⚠️ This file is managed by OpenCastle. Edits will be overwritten on update. Customize in the .opencastle/ directory instead. -->

# Create Skill

Scaffold a new skill for the AI agent configuration, from what the user described with this command. Skills encode domain-specific knowledge agents load on demand.

---

## Where Team Skills Live

A skill you create is a team skill: one source file, compiled for every assistant in the project.

| What | Where |
|------|-------|
| **The skill** | `.opencastle/skills/<name>/SKILL.md`, plus any companion files (e.g. `REFERENCE.md`) beside it |
| **Compiled copies** | Written by `{{opencastle}} sync` into each assistant's skill directory, and listed in each assistant's skill index — never edit them; the next sync replaces them |

Agents load a skill when a task matches its `description`, so the description is what makes it found.

> **Rule of thumb:** If skill would need rewriting when switching technologies (e.g., Supabase → Convex), it is **technology-specific**: name the technology in its name and description. If useful regardless of stack, it is a **process skill**: keep it stack-agnostic.

---

## Workflow

### Step 1: Check What Exists

| Question | If Yes → |
|----------|----------|
| Does a compiled skill already cover this? (`{{opencastle}} explain` lists every skill) | Improve it instead of adding a second one. A team skill with the same name as one of OpenCastle's replaces it for every assistant — copy the compiled `SKILL.md` into `.opencastle/skills/<name>/` and edit it there |
| Is it about a tool OpenCastle has an integration for? (`{{opencastle}} add --list`) | `{{opencastle}} add <pack>` installs that integration's skill; write a team skill only for what it lacks |
| Is it tied to a specific technology? | Technology-specific skill |
| Would switching tech stacks invalidate this content? | Technology-specific skill |

### Step 2: Name the Skill

- Use `kebab-case`; the directory name is the skill's name
- **Process skills:** descriptive domain name (e.g., `deploy-runbook`, `release-checklist`, `incident-triage`)
- **Technology-specific skills:** lead with the technology (e.g., `supabase-rls`, `stripe-webhooks`)
- Check `.opencastle/skills/` and `{{opencastle}} explain` to avoid overlap

### Step 3: Create the Skill File

Create `.opencastle/skills/<skill-name>/SKILL.md`. Load the **writing-for-agents** skill first; it holds the levers this step applies.

```markdown
---
name: <skill-name>
description: "<What the skill is for, in third person>. Use when <situation>, <situation> or <situation>."
---

# <Display Name>

<What an agent gets wrong without this skill: rules, gotchas, exact commands. Numbered steps where order matters, each ending on a check it can verify.>
```

**Description** — the pointer that decides when the skill loads:

- What the skill is for, then when to use it, in third person ("Checks…", "Use when…").
- One trigger per branch: each situation that should load it, named once, not a list of synonyms.
- No workflow summary: an agent that reads the steps in the description may follow them instead of the body.
- No "Trigger terms:" tail; fold the real triggers into the "Use when" sentence.
- One line, aim for 250 characters or fewer.

**Body** — as short as the knowledge allows, and under 500 lines. Material only some tasks need goes in a companion file beside `SKILL.md` (e.g. `REFERENCE.md`), linked from `SKILL.md` with the condition for reading it.

### Step 4: Compile the Skill

1. **Run `{{opencastle}} sync --yes`** — compiles the skill for every assistant in the project and adds it to each skill index. It reports `Compiled this project's own sources`.
2. **Optional: load it by default** — to have an agent load the skill for every task rather than when a task matches it, add the skill name to that agent's `directSkills` array in `.opencastle/agents/skill-matrix.json` (agents are keyed by display name, e.g. `"Developer"`). Sync keeps this edit.
3. **Commit** `.opencastle/skills/<skill-name>/` with the compiled files, so teammates get the skill on clone.

### Step 5: Try the Skill on a Fresh Agent

You wrote the skill knowing the answer, so you cannot see what it leaves out. Give it to a sub-agent that has none of this conversation:

1. Give it the path of the new `SKILL.md` and a real task the skill should cover, and nothing else: no hints, no summary of what you learned.
2. Check the result yourself: run the command, open the file, look at the page. The sub-agent saying it worked proves nothing.
3. If it went wrong, find the first step where it did, and change that step of the skill. Don't explain it to the sub-agent.
4. Run `{{opencastle}} sync --yes` and try again with a new sub-agent, until one gets it right with the skill alone.

Choose a task that is safe to repeat: no deploy, no message to a person, no write to production data. When every task the skill covers is unsafe to repeat, have the sub-agent write down the commands it would run, and check those. In an assistant without sub-agents, use a new session.

### Step 6: Validate

- [ ] File created at `.opencastle/skills/<skill-name>/SKILL.md`
- [ ] Frontmatter has `name` and `description` fields; `name` equals the directory name
- [ ] Description is single line (no line breaks)
- [ ] No overlap with existing skills
- [ ] `{{opencastle}} sync --check` passes — the compiled copies match the source
- [ ] `{{opencastle}} doctor` passes — it checks that every script and path a team skill names exists
- [ ] Description follows the rules in Step 3
- [ ] A fresh agent did a matching task with the skill alone, and you checked the result (Step 5)

## Quality Guidelines

- **Be prescriptive** — "Use `fetchPlaces()` from `libs/queries`" beats "use the query library"
- **Exact commands** — CLI commands with real flags, not placeholders
- **Keep it scannable** — Tables over prose. Headings, bullets, code blocks. Agents parse structure, not paragraphs
- **Number your workflows** — Where order matters: numbered steps, each ending on a check, with the recovery on failure
- **Don't explain what Claude knows** — Skip "what is X" explanations, obvious anti-pattern justifications, concept definitions. Jump straight to the rules
- **Avoid duplication** — If rule exists in another skill or instruction file, reference it: "Load **security-hardening** skill for CSP configuration"
- **Stay stack-agnostic in process skills** — Use capability slot references ("the **database** skill" not "Supabase")
