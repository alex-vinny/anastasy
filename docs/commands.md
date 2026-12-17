# Commands

> [Docs home](README.md) · [Project README](../README.md)

## Examples

```bash
node index.js conns

# reads
node index.js query  HML "SELECT TOP 5 * FROM sch.Widget"
node index.js select HML --table Widget --where "Id = 123" --top 10
node index.js count  HML --table Widget --where "Status = 7"
node index.js describe HML Widget --schema tenant1

# mutations (require --yes; otherwise dry-run)
node index.js update HML --table Widget --pk Id --set '{"Name":"new"}' --where "Id = 123" --yes
node index.js insert HML --table Widget --pk Id --values '{"Name":"x","Status":1}' --yes
node index.js delete HML --table Widget --pk Id --where "Id = 999" --yes

# DDL (dev/hml only; blocked in prod; not revertible)
node index.js ddl DEV "CREATE TABLE tenant1.Foo(Id bigint IDENTITY PRIMARY KEY, Name varchar(50))" --yes
node index.js ddl DEV --file ./migration.sql --yes

# history / undo
node index.js log
node index.js show 3
node index.js revert 3
node index.js revert-last
```


## Command reference

| Command | What |
|---|---|
| `conns` | list configured connections and their flags |
| `schemas <conn> [--table T]` | list the schemas this database actually has (with `--table`: which schemas hold that table) |
| `query <conn> "<SELECT ...>" \| --file <a.sql>` | read-only SQL (`SELECT`/`WITH`) — `--cache [ttl]` to memoize; `--stats` for reads and server time. `--file` sends a long query (a `VALUES` list, a CTE chain) exactly as written; inline and `--file` together are refused; `--each-schema [pattern]` runs it in every tenant (see [One read in every tenant](multi-tenant.md#one-read-in-every-tenant-query---each-schema)); `--temp` also lets local `#temp` tables and table variables declared in the batch through, in a transaction always rolled back (see [A batch with #temp tables](measuring.md#a-batch-with-temp-tables-query---temp)) |
| `select <conn> --table T [--schema s] [--where "..."] [--top N] [--columns "a,b"]` | structured SELECT |
| `count <conn> <table> \| --table T [--schema s] [--where "..."]` | just the count (cheap in tokens); the table can be positional, like `describe` |
| `describe <conn> <table> [--schema s] [--refresh]` | columns/types (uses `schema_cache`) |
| `auth <conn> [--password <p>] [--ttl <min>] [--clear] [--device]` | cache a session password, or sign in with Azure AD (browser / device code) |
| `insert <conn> --table T [--schema s] --values '{json}' [--pk Id]` | insert (records inserted PKs). `--values '[{..},{..}]'` or `--values-file rows.json` (JSON array) inserts every row in one transaction and **one** journal entry; `revert` deletes them all |
| `update <conn> --table T [--schema s] --set '{json}' --where "..." [--pk Id]` | update (snapshots prior rows) |
| `delete <conn> --table T [--schema s] --where "..." [--pk Id]` | delete (snapshots removed rows) |
| `ddl <conn> "<CREATE/ALTER/DROP ...>" \| --file <a.sql>` | DDL (dev/hml only) `[--yes] [--no-tx]`; `--file` batches split on `GO`; inline and `--file` together are refused |
| `exec <conn> "EXEC schema.Proc ..." \| --file <a.sql>` | one procedure call in a transaction that is always rolled back; `[--stats] [--format json] [--out file]` (see [Measuring a procedure](measuring.md#measuring-a-procedure-exec)) |
| `log [--all] [--top N]` | the newest N mutations (default 50, oldest first); `--all` includes reverted ones |
| `show <id> [--full]` | detail one entry (`--full` shows the snapshot) |
| `revert <id>` | undo one mutation |
| `revert-last` | undo the most recent non-reverted mutation |
| `cache-clear` | clear the `result_cache` |
| `prune [--older-than 30d] [--yes]` | drop journal entries and raw query texts older than N days and expired cache rows, then `VACUUM`; previews without `--yes`. A pruned mutation can no longer be reverted (the journal already expires by itself after 3 days: [retention](revert-and-journal.md#journal-retention-dbq_journal_days)) |
| `catalog <conn> [--refresh]` | read tables, columns, PK, FK, descriptions and row estimates of every schema in one pass |
| `find <conn> <term> [--schema s] [--top N] [--format json]` | tables and columns whose name contains `<term>`, grouped across schemas (default `--top 30`) |
| `context <conn> <table> [--schema s] [--format json]` | everything known about one table, in one block |
| `joins <conn> <table> [--top N]` | how a table joins: declared FKs plus equalities seen in reads (default `--top 20`) |
| `history [<conn>] [--table T] [--grep text] [--failed] [--top N] [--raw] [--format json]` | the reads that reached the server, as fingerprints (default `--top 20`) |

Mutations require `--yes`; without it they **dry-run** and print the SQL, the
affected count, and the snapshot. `--pk` is required in practice for
`update`/`delete` so the revert can key by primary key. On a prod connection,
`insert`/`update`/`delete` and `revert` also need `--force-prod` (see [Safety](safety.md)).

`dbq --help`, `dbq <command> --help`, `-h` and `dbq help` print the usage and exit 0
without running anything. An unknown flag is still refused (exit 1); for flags borrowed
from other CLIs the refusal names the real spelling (`--json` → `--format json`,
`--limit` → `--top N`, `--conn` → the connection is the first positional).
`--no-strict-flags` turns the refusal into a warning, for unattended pipelines only: a dropped `--yes`
turns a mutation into a dry-run and a dropped `--where` removes a `DELETE`'s filter, so never use it to get
past a typo.

> ⚠️ **`insert` prints two numbers:** `OK insert: PK(s) 369. journal #248. revert: …`. A script that loads
> parent/child rows must read the parent id with an anchored regex (`PK\(s\)\s+(\d+)`); a loose `\d+` picks the
> journal number and the children land under the wrong parent with no error. After such a load, check children
> per parent, orphans and FKs, and keep the journal range (revert newest to oldest).

## Helper scripts (`scripts/`)

Read-only helpers built on `dbq`, for questions a single query does not answer:

| Script | What |
|---|---|
| `pending-migrations.js` | FluentMigrator: `[Migration(n)]` classes at a git ref × the versions recorded in the version table — pending public migrations in the order `MigrateUp` applies them, non-public classes that never run, real duplicate versions vs. the same file committed under paths that differ only in case, and versions recorded by another runner. Reads code with `git ls-tree` + one `git cat-file --batch` (no checkout). |

```bash
node scripts/pending-migrations.js --conn <CONN> --repo <path-to-clone> \
  [--ref <ref, default HEAD>] [--path src/Migrations] [--schema <s>] [--table VersionInfo] [--json]
```

## Output (token economy)

Read output is compact by default (tuned for LLM context):

- `--format table|tsv|jsonl|json|count` — default `table`; `count` prints just the number. In `json`, `jsonl` and `tsv`, stdout carries only the data (no rows: `[]` in `json`, nothing in the others); the row count and the truncation notice go to stderr, so `dbq query ... --format json | jq` parses.
- **Fully-null columns are hidden** by default; use `--full` to show them.
- `--top N` limits rows (default **50**, max **500**); truncation is reported.
- On `query`/`select`, `--cache [ttl]` stores the result in `result_cache` (TTL
  in seconds, default 300) — handy for reference/enum tables. Reads without
  `--cache` are never cached.
- `--timeout <s>` raises the per-request timeout (default **120 s**) for one call.
