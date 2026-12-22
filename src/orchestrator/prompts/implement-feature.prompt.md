---
description: 'Implement a feature or change in this session — a roadmap item or a small follow-up: understand it, plan it to its size, build it with tests, verify it, have it reviewed, and open a pull request.'
agent: 'Team Lead (OpenCastle)'
---

<!-- ⚠️ This file is managed by OpenCastle. Edits will be overwritten on update. Customize in the .opencastle/ directory instead. -->

# Implement a Feature

Implement the change the user gave with this command — a feature, a roadmap item, or a follow-up tweak — here, in this session. (Work to plan into parallel tasks and run unattended is `/oc:convoy`.)

## 1. Understand it

- Restate the goal and what "done" means in a sentence or two. For a large or open-ended request, suggest `/oc:brainstorm`.
- Read what applies: the Project Context, `.opencastle/LESSONS-LEARNED.md`, `.opencastle/KNOWN-ISSUES.md`, and the code you will touch. Look for what already exists before writing anything new.
- A tracker issue named in the request: read it. Its acceptance criteria are the definition of done. No issue, or one without criteria: write the criteria yourself, each one something a user, a test or a log can observe.
- The code you will touch has a `SPEC.md`: its requirements are the acceptance criteria. Change them there before the code, and follow **unit-specs** for who writes the tests.
- **Settle the open questions** before building. An open question is a decision only the person can make (what the product does, the scope, a trade-off) that the issue, the docs and the code leave open and that changes what you build: the issue's own open questions, and any you meet while reading. Ask them all in one message, each with its options and the one you recommend. Write the answers into the issue's description, or into the pull request's when there is no issue. Something more reading can settle is research: do it yourself. This step is done when no open question is left that would change what you build.

## 2. Plan it to its size

- **One area, a few files:** do it yourself, now.
- **Several areas (API, UI, data, tests):** split it into tasks that each own their files, order them by dependency (shared types and schema, then the API, then the UI), and hand each to the specialist agent that fits, as the Team Lead does. Tasks that run at the same time never share a file.

## 3. Build it

- Follow the project's conventions and the skill for each domain you touch.
- Write or update the tests with the change, not after it. A unit with a `SPEC.md` has its acceptance tests written first, by another agent (**unit-specs**).
- Stay in scope: no refactoring the change does not need.

## 4. Verify it

- Run the project's tests, lint and build (Key Commands) and fix what fails.
- A UI change: check it in a browser — it works at mobile and desktop widths, with no console errors (**browser-testing**).
- **Converge** on the acceptance criteria (**validation-gates**): every criterion has its evidence, a test or the file and line that meets it, or is listed as still open in the pull request with the reason. A criterion with neither is work still to build.
- Have it reviewed by someone who did not write it, with each criterion and its evidence (**fast-review**). Auth, payments, data migrations, or anything that deletes data: **panel-majority-vote**.

## 5. Deliver

- Commit on a feature branch, open one draft pull request at the first push, and mark it ready when every part is in and verified; never push to `main` (**git-workflow**). Link the tracker issue when there is one.
- The pull request description lists each acceptance criterion with its evidence, and what is still open.
- Report what changed (files), how you verified it, what is still open, and anything you noticed outside the task, with its file and line.
- Something you confirmed that is true for anyone working here, such as a fix after a failure or a convention the code does not show: save it as about the project (**self-improvement**).
