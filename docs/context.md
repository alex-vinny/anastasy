# Context: what dbq remembers

> [Docs home](README.md) · [Project README](../README.md)

Every read that reaches the server (`query`, `select`, `count`, `exec`) is recorded, and the catalog of a
connection is one bulk read of `sys.*`. Together they answer "where is X, how does it join, what did I
already run" without exploring the database again.

| Piece | Kept | Scope |
|---|---|---|
| catalog | tables, columns, types, PK, identity, FK, `MS_Description`, estimated rows; read when missing, after 7 days, or with `catalog --refresh` | connection: environments drift between migrations |
| history | one row per **fingerprint** (the SQL with every literal replaced by `?`, comments and spacing normalized): runs, failures, average time, last row count, last error with its values masked, the tables and procedures it touched, the task label | project |
| joins | `a.x = b.y` between two tables, mined from reads that succeeded, counted | project |

**Project.** `<CONN>_PROJECT=<name>` in `.env` groups the connections of one system (dev, hml, prd): what
is learned on one is offered on all. Unset, a connection is its own project, so a database with an
unrelated structure never mixes in, even with the same table names. The catalog stays per connection.

**Task label.** `DBQ_TASK=<label>` when set, otherwise the git branch of the current directory (read from
`.git`, git itself is not run).

**What comes back.** `history`, `joins` and `context` print fingerprints, identifiers and counts. The last raw
text of each read stays in the file for `history --raw` until `prune` drops it; journal values never appear.
A server error is stored with its quoted values masked (`converting the nvarchar value '?'`), while object
names stay (`Invalid column name 'Foo'`).

```bash
node index.js find DEV1 Contract                      # which tables/columns, in how many schemas
node index.js context DEV1 Contract                   # columns + PK/FK, joins, recent reads, journal counts
node index.js joins DEV1 Contract
node index.js history DEV1 --table Contract --failed  # what already failed on this table, and why
node index.js prune                                   # preview; prune --yes applies
```

Extraction is a tokenizer, not a parser: CTE names, temp tables, table variables and table-valued functions
are left out, and a join is recorded only when both sides resolve to a table of the same statement.

## Hints on a failed read

When `query`, `select`, `count` or `exec` fails with a wrong name, the catalog answers under the error, with
no extra command. The catalog is read first if the connection has none yet (once, then kept for a week).

| Server error | Hint |
|---|---|
| `Invalid column name 'Totl'` | the closest column of the tables the query reads: `closest: Order.Total` |
| `Invalid column name 'Code'` on `i.Code` | the table of the same query that has it: `"Code" is a column of Order (alias o) in this query — o.Code` |
| `Invalid column name 'ClientId'` | a table one FK away that has it: `Order (FK with OrderItem) — one join away`; farther, only the count and `dbq find` |
| `Invalid object name 'tenant2.Order'` | the schemas that hold the table: `exists in schema(s) tenant1, not in tenant2 — the schema is the tenant` |
| `Invalid object name 'tenant1.Orders'` | the closest table: `closest: Order` |
| `Ambiguous column name 'Id'` | both tables and the qualified form: `qualify it: o.Id` |

Only names close enough to be the intended one are offered (a short typo, or one name containing another of
comparable length); with nothing close, there is no hint rather than a guess. Hints carry identifiers only.
