---
name: unit-specs
description: "How to work on code that has a SPEC.md: the spec changes before the code, another session writes the acceptance tests, and a rebuild keeps everything but the code. Use when the code you are about to change has a SPEC.md in its folder or a parent folder, when the repository has a manifest.yaml that names a manifesto version, or when someone asks to specify, rebuild or regenerate a unit."
---

# Unit Specs

A **unit** is a folder whose code can be deleted and built again from what is left. What is left is **kept**; the code is **disposable**.

The idea and its rules are [Sengu](https://sengu.monkilabs.dev/), a manifesto for rebuildable software; this skill follows its version 0.7. Its command checks what a script can: `npx @monkilabs/sengu` says what is missing, and `npx @monkilabs/sengu help` names the rest. Where the project has it installed, that runs its own version. A project can work this way without it, or with a check of its own. Where `manifest.yaml` names another version, or the project's own instructions say otherwise, those win.

| In the folder | | Written by | Holds |
|---|---|---|---|
| `SPEC.md` | kept | people and agents | What the unit does, as requirements with IDs |
| the contract (`contract.ts`, or `contract.md` in plain sentences) | kept | people and agents | What others use from the unit: types, functions, schemas |
| `acceptance/` | kept | an agent that has not read the code | Tests through the public interface, each naming the requirement it proves |
| `content/`, `migrations/` | kept | people and agents | Texts, translations and pictures; changes to the database. Only where the unit has them |
| `unit.json` | kept | tools only | Who built the unit, and its scores |
| everything else | disposable | the implementing agent | The code and its own unit tests, in `src/` or directly in the folder |

**A unit never contains another unit.** They use each other through their contracts. A unit's folder can lie inside another's: each file belongs to the innermost `SPEC.md` above it, and work on the outer unit leaves the inner folders alone.

**To find a unit or see who a change reaches**, read `docs/units.md` where the project has it: every unit, what it is for, what it uses and who uses it. A script writes it from the specs (Sengu's is `list --write`), so correct the spec and run that again.

**The spec owns behaviour.** When the code and `SPEC.md` disagree, one of them is wrong: find out which, and correct it in the same change.

Code with no `SPEC.md` works as usual: the issue's acceptance criteria are the definition of done. Add a spec to it only when someone asks (*Give old code a spec*).

## What a SPEC.md holds

Front matter: `id` (stable, never reused), `risk` (`critical`, `standard` or `low`), `owner`, `depends_on` (the ids of every unit that the code imports, never in a circle). Then these headings, leaving out the ones with nothing to say: Purpose, Way in, Requirements, Always true, Limits, Stored data, Signals, Judged by eye, Not covered, Why.

- **A requirement is one testable sentence:** `- PWR-2  When a code is used, every other code for that account stops working.` Its ID is a short prefix and a number. A new one takes the next free number; a removed one's number is never used again. The way in, a limit, a rule for stored data and a signal are requirements too: each has an ID under its own heading, and a test.
- **It names behaviour**, and leaves out how the code does it, the language, the framework and the model: that detail goes stale first, and those choices belong in a decision record, linked from *Why*.
- ***Way in*** says how a user gets here from the start page. One test walks that path: a direct link proves that the page exists, not that anybody can find it.
- ***Stored data*** names everything the unit keeps: where, under which name, in what form and for how long. Its first requirement says that data from the last release can still be read, because a rebuild that picks another name loses it and passes every other test.
- **An `Always true` line** (`PWR-A1`) holds for every input, so it gets a property-based test.
- **A question only a person can answer** goes in as `OPEN:` and blocks the merge. Ask it, and leave that part unbuilt until it has an answer.
- **`shared: specs/rate-limit@1.2.0`** in the front matter means that the requirements stand in a spec several apps share. Change them there.

**The risk decides how much a unit needs.** Lowering it takes a person's approval.

| | critical | standard | low |
|---|---|---|---|
| Spec | full, approved by a person | full | *Purpose*, and *Stored data* if it stores something |
| Acceptance tests | from a model of another maker | from another agent | only that old data can still be read |
| Blocking review | every change, by a model of another maker, security included | a change to the contract or the stored data | none |

Before a low-risk unit is rebuilt, it gets the spec and the tests of a standard one. When no model of another maker is within your reach, say so in the pull request and ask the owner for an exception in `manifest.yaml`.

## Change what a unit does

A bug that the spec already rules out starts at step 2, a clean-up that keeps behaviour at step 3.

1. **Spec.** Add or edit the requirements the change needs, and the contract if others will notice. They are its acceptance criteria. Done when each one could be proved false by a test.
2. **Acceptance tests, from another agent.** Give the **Testing Expert** `SPEC.md` and the contract, and tell it to leave the code unread: tests written from the code repeat its bugs. Each test's title starts with the ID it proves (`PWR-2 …`). Done when every new test fails on the current code, for the reason you expect.
3. **Code.** Change the code until they pass. When it starts or stops using another unit, correct `depends_on`. An acceptance test that looks wrong is a question about the spec: settle it there, and have the test's author change the test. Tests kept out of your sight say only pass or fail: when you can't find the fault, ask for a clearer requirement. Your own commits leave `acceptance/` alone.
4. **Converge.** Every requirement has a passing test that names it, no `OPEN:` line is left, and the list of units is up to date (**validation-gates**, **fast-review**).
5. **Use it from the front door.** When a user sees the change, open the running product at its start page and get to it the way they would (**browser-testing**).

A change to several units starts with their contracts and is one pull request. Where code outside the repository uses a contract, add the new form first and remove the old one when nobody uses it any more.

Several units of one kind: finish one and have a person approve it, its look and its content, before you build the others from it. When the pattern changes, show it again.

## Fix a bug in a unit

Find the requirement it breaks. There is one: its test missed the case, so add the case to `acceptance/`, as in step 2. There is none: the spec has a gap, so add the requirement first. A complaint from a person who used the product is a bug too, also when every test passes. Write the test for every place that could have the fault, not only for the one they saw.

## Give old code a spec

1. **Border.** Who calls this code, and what do they use? That is the contract. Follow its result to a screen, a file or a message: when nobody sees it, say so instead of specifying it.
2. **Folder.** Move the code into one of its own; what the framework wants elsewhere, such as a route, stays there and only calls the unit. `npx @monkilabs/sengu init <folder>` writes an empty spec, a first test and a contract with the names others use, and changes no file that is there.
3. **List** every behaviour and everything it stores, from the code, its tests and the old tickets.
4. **Ask a person to sort the list.** What is wanted becomes a requirement. An accident goes under *Not covered*. A bug is fixed right away, as a change. What nobody knows becomes an `OPEN:`.
5. **Pictures**, when it has a look: every size and every state, in `acceptance/`. A rebuild brings back only what they show.
6. **Tests from another agent.** These have to pass on the old code.
7. **Rebuild it** once, to see what the list missed.

## Rebuild a unit

1. **Test the tests first**, against the code that works today: where the project has mutation testing, bring the unit to the floor for its risk. What no test notices, a rebuild loses.
2. **Build blind.** Hand a fresh agent the kept files in a copy of the repository without its history and without the unit's old code. `npx @monkilabs/sengu files <unit id>` lists the files that go; without it, spare every folder below that has a `SPEC.md` of its own.
3. **Compare.** Run the old and the new code on the same inputs, and open the new one with data that the old one saved. Each difference is a bug, a requirement nobody wrote down, or an accident that *Not covered* names.
4. **Decide.** The new code replaces the old only when it is not worse in any test, gate or score. In a drill it is thrown away, and what it got wrong goes into the spec.
5. **Release gradually**, with the old version ready to restore.

Stored data and migrations that have run are outside all of this: they are never rebuilt.

## Say who wrote it

End every commit that touches a unit with these trailers, in the last paragraph of the message: git reads them nowhere else.

```text
Spec: auth.password-reset
AI-Model: <the id of the model you run as>
AI-Tool: <the assistant you run in>
```

A tool writes `unit.json` from them, so never edit it by hand. In most projects it is a job that runs after the merge. Where the project writes the record with a command instead, such as `npx @monkilabs/sengu record`, run it and commit the file with your change; after a rebuild, say so to it (`--rebuilt` and the unit's ID).

The record also says whether one session wrote both the code and the tests, from an `AI-Session` trailer. Where a commit hook writes that trailer, a sub-agent gets your session's ID, so its tests look like yours. Have it commit them under a name of its own, the way the hook's comments say; Backbone's hook takes `AI_SESSION=<name> git commit …`. Where there is no hook, add `AI-Session: <name>` yourself.

## Where a note about a unit goes

Into its `SPEC.md`: a trap as a requirement or an `Always true` line, a dead end under *Why*. A lesson that cites a file of the code dies with the next rebuild.
