---
name: sosie-data
description: "Reading a database or an API through Sosie, which replaces every value with a consistent fake. Use when the project has a sosie.yml, when the sosie MCP tools are there, or when a task needs to see rows of a database or answers of an API that Sosie serves."
---

# Data through Sosie

Sosie is a read-only endpoint on the developer's machine, in front of the real database or API. What it returns has the real shape and made-up values, so you work with production-like data without seeing real people. A field that the team let through in `sosie.yml` is real, and `describe` says which. Docs: https://sosie.monkilabs.dev/docs/

## Reach it

1. Call `describe` first: it lists each source, its tables and fields, and a `note` on a table that hides rows.
2. Read with the tool for the source's kind: `query` for SQL, `find` and `aggregate` for MongoDB, `request` for REST, `graphql` for GraphQL. Name the `source` when several run.
3. **No Sosie is running:** ask the developer to start one with `npx @sosie/cli`, in their own terminal, and wait. It asks them for the connection string, which is why you never start it yourself.

**The credentials stay with the developer.** Never ask for, open or print a connection string, a token, a `.env` file or a variable that `sosie.yml` names, and never connect to the real database or API instead. A change to `pass`, `upstream` or `headers` in `sosie.yml` is theirs to make: propose it, and say why.

## Read the fakes right

- **The same real value is always the same fake,** so joins hold, and a value you saw finds its row again in a `WHERE`.
- **Real:** types, formats, which values are null, how many rows come back, and a `count(…)` of a table's rows.
- **Fake,** unless the field passes: names, emails, ids, amounts, dates, and what a query computes from them, such as a `sum`. Say so when you report one.
- **Sorting, ranges and `LIKE` work on the real values,** so a sorted list looks unsorted, and a part of a fake finds nothing. Compare whole values.
- **No rows may mean hidden rows.** Read the notices of the answer before you call a table empty.

## Write code against it

- Code that works through Sosie works on the real data. Never hard-code a value you saw: on the real database it belongs to nobody, or to somebody else.
- Writes, migrations and `EXPLAIN` are refused. Run those on a development database.

## Before you share what you wrote

A lesson, a fixture or a report that quotes data may hold a real value that came another way, such as from a log. On the machine where Sosie ran, `npx @sosie/cli scan <path>` names each file and line with one, and exits with 1. It knows only values that went through Sosie, so a clean result is no proof.
