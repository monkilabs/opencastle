---
name: unit-specs
description: "How to work on code that has a SPEC.md: the spec changes before the code, another session writes the acceptance tests, and a rebuild keeps everything but src/. Use when the code you are about to change has a SPEC.md in its folder or a parent folder, when the repository has a manifest.yaml that names a manifesto version, or when someone asks to specify, rebuild or regenerate a unit."
---

# Unit Specs

A **unit** is a folder whose code can be deleted and built again from what is left. What is left is **kept**; `src/` is **disposable**.

| In the folder | | Written by | Holds |
|---|---|---|---|
| `SPEC.md` | kept | people and agents | What the unit does, as requirements with IDs |
| the contract (`contract.ts`, or the language's equivalent) | kept | people and agents | The public types and schemas |
| `acceptance/` | kept | an agent that has not read `src/` | Tests through the public interface, each naming the requirement it proves |
| `unit.json` | kept | tools only | Which model built the unit, and its scores |
| `src/` | disposable | the implementing agent | The code and its own unit tests |

**The spec owns behaviour.** When the code and `SPEC.md` disagree, one of them is wrong: find out which, and correct it in the same change.

Code with no `SPEC.md` works as usual: the issue's acceptance criteria are the definition of done. Add a spec to it only when someone asks.

## What a SPEC.md holds

Front matter: `id` (stable, never reused), `risk` (`critical`, `standard` or `low`), `owner`, `depends_on` (the ids of other units). Then these headings, leaving out the ones with nothing to say: Purpose, Way in, Requirements, Always true, Limits, Stored data, Signals, Judged by eye, Not covered, Why.

- **A requirement is one testable sentence:** `- PWR-2  When a code is used, every other code for that account stops working.` Its ID is a short prefix and a number. A new one takes the next free number; a removed one's number is never used again.
- **It names behaviour**, and leaves out how the code does it, the language, the framework and the model: that detail goes stale first, and those choices belong in a decision record, linked from *Why*.
- ***Way in*** says how a user gets here from the start page. One test walks that path: a direct link proves that the page exists, not that anybody can find it.
- ***Stored data*** names everything the unit keeps: where, under which name, in what form and for how long. One requirement says that data from the last version can still be read, because a rebuild that picks another name loses it and passes every other test.
- **An `Always true` line** (`PWR-A1`) holds for every input, so it gets a property-based test.
- **A question only a person can answer** goes in as a line starting `OPEN:`. Ask it, and leave that part unbuilt until it has an answer.
- **The size follows the risk.** Critical: the full spec, read by a person. Standard: requirements and a contract. Low: a paragraph of purpose and a contract.

## Change what a unit does

1. **Spec.** Add or edit the requirements the change needs. They are its acceptance criteria. Done when each one could be proved false by a test.
2. **Acceptance tests, from another agent.** Give the **Testing Expert** `SPEC.md` and the contract, and tell it to leave `src/` unread: tests written from the code repeat its bugs. Each test's title starts with the ID it proves (`PWR-2 …`). Done when every new test fails on the current code, for the reason you expect.
3. **Code.** Change `src/` until they pass. An acceptance test that looks wrong is a question about the spec: settle it there, and have the test's author change the test. Your own commits leave `acceptance/` alone.
4. **Converge.** Every requirement has a passing test that names it, and no `OPEN:` line is left (**validation-gates**, **fast-review**).
5. **Use it from the front door.** When a user sees the change, open the running product at its start page and get to it the way they would (**browser-testing**).

A change that keeps behaviour, such as a refactor, leaves `SPEC.md`, the contract and `acceptance/` untouched.

Several units of one kind: finish one and have a person approve it, its look and its content, before you build the others from it. When the pattern changes, show it again.

## Fix a bug in a unit

Find the requirement it breaks. There is one: its test missed the case, so add the case to `acceptance/`, as in step 2. There is none: the spec has a gap, so add the requirement first. A complaint from a person who used the product is a bug too, also when every test passes. Write the test for every place that could have the fault, not only for the one they saw.

## Rebuild a unit

1. **Test the tests first**, against the code that works today: where the project has mutation testing, bring the unit to the floor for its risk. What no test notices, a rebuild loses.
2. **Build blind.** Move `src/` out of the working tree and hand a fresh agent the kept files only.
3. **Compare.** Run the old and the new code on the same inputs. Each difference is a bug, or a requirement nobody wrote down: add it.
4. **Keep the better one.** The new code replaces the old when it passes every test and gate the old one passes.

Stored data and migrations that have run are outside all of this: they are never rebuilt.

## Say who wrote it

End every commit that touches a unit with these trailers, in the last paragraph of the message: git reads them nowhere else.

```text
Spec: auth.password-reset
AI-Model: <the id of the model you run as>
AI-Tool: <the assistant you run in>
```

A tool writes `unit.json` from them, so never edit it by hand. In most projects it is a job that runs after the merge. Where the project has a command that writes the record instead, run it and commit the file with your change.

The record also says whether one session wrote both the code and the tests, from an `AI-Session` trailer. Where a commit hook writes that trailer, a sub-agent gets your session's ID, so its tests look like yours. Have it commit them under a name of its own, the way the hook's comments say; Backbone's hook takes `AI_SESSION=<name> git commit …`. Where there is no hook, add `AI-Session: <name>` yourself.

## Where a note about a unit goes

Into its `SPEC.md`: a trap as a requirement or an `Always true` line, a dead end under *Why*. A lesson that cites a file in `src/` dies with the next rebuild.
