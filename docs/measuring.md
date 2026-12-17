# Measuring queries and procedures

> [Docs home](README.md) · [Project README](../README.md)

## Measuring a query (`query --stats`)

`--stats` runs the query with `SET STATISTICS IO, TIME ON` and prints, on **stderr**
(so `--format json` stays clean), the reads per table and the server time:

```
-- stats: logical reads 174,446, physical 0, read-ahead 6,263 | server CPU 1,406 ms, elapsed 8,541 ms (compile 2,514 ms) | client 13,685 ms
--   [dbo].[OrderLine]: logical 174,423, physical 0, read-ahead 6,263, scans 4
```

**Logical reads** is the number to compare before/after an index: pages touched, the
same whether they were in memory or not. Elapsed time swings with cache and load.
Add `OPTION (RECOMPILE)` to the query so a cached plan from before the index does
not hide it. `--stats` skips `--cache` (a cached answer has no reads).

## A batch with #temp tables (`query --temp`)

A script that loads a local `#temp` table or a table variable and reads it (the way an application batch does)
runs with `--temp`:

```bash
dbq query PRD_RO --file ./script.sql --temp --stats
```

- Accepted on top of the normal reads: `SELECT ... INTO #t`, `INSERT [INTO] #t`, `CREATE TABLE #t`,
  `CREATE [UNIQUE] [CLUSTERED|NONCLUSTERED] INDEX ... ON #t`, `DROP TABLE [IF EXISTS] #t[, #u]`,
  `SET NOCOUNT ON|OFF` and `SET STATISTICS IO|TIME|XML|PROFILE ON|OFF`. Only local `#t`: a `##global`
  table, a real table, `UPDATE`/`DELETE` and `INSERT ... EXEC` are still refused.
- Table variables: `DECLARE @t [AS] TABLE (...)` (also in a list, `DECLARE @a int, @t TABLE (...)`) and
  `INSERT [INTO] @t`, only for a `@t` the batch declares as a table. `UPDATE @t`/`DELETE @t` are refused.
  Use them to measure an application query exactly as it ships (a table variable has no statistics, so
  rewriting it to `#temp` changes the plan).
- The batch runs in a transaction that is always rolled back, and every result set is printed.
- One batch, no `GO`: SQL Server refuses to create the same `#t` twice in one batch, even after a
  `DROP` — give each step its own temp table.
- Not with `--cache` or `--each-schema`.

## Measuring a procedure (`exec`)

`query` does not run `EXEC`. To read what a procedure returns, or to measure it, use `exec`:

```bash
dbq exec DEV "EXEC tenant1.usp_Report @Id = 1, @From = '2026-01-01'" --stats --format count
dbq exec DEV "EXEC tenant1.usp_Report @Id = 1" --format json            # ONE document: {"resultSets":[[...]],"rowsAffected":[...]}
dbq exec DEV "EXEC tenant1.usp_Report @Id = 1" --out ./report.json      # every row of every set, no --top cap
```

- One procedure call per run: no second statement, no dynamic SQL (`sp_executesql`, `EXEC('...')`),
  no mutation keyword outside the call.
- It runs inside a transaction that is **always rolled back**, so a procedure that writes to
  `#temp` tables (or to real ones, by accident) leaves nothing behind. Every result set is printed.
- If the procedure ends the transaction itself (`COMMIT`/`ROLLBACK` inside it), dbq cannot roll back
  and the command **fails**, saying its writes are permanent.
- Refused on a PROD connection (no override) unless something says its user cannot write: a *reader*
  user, or `<CONN>_READONLY=true`. The read-only flag a prod connection gets by inference alone does not
  count, since its user may still write and one `COMMIT` inside the procedure would make that permanent.
- Before running a procedure that can loop (a `WHILE` over input), check the input: the rollback undoes
  writes, not the CPU a loop burns on a shared database until `--timeout`.
- `--format json` prints one document for all result sets (each capped by `--top`; a cut set is listed in
  `truncated`). `--out <file>` writes that document with every row and column to the file and prints only
  the counts: use it when a comparison needs the whole result and the transcript only the totals.

Per-statement cost of a procedure, after running it: `sys.dm_exec_query_stats` × `sys.dm_exec_sql_text`
filtered by `objectid = OBJECT_ID('<schema>.<proc>')`, ordered by `last_logical_reads`.
