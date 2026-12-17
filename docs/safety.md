# Safety

> [Docs home](README.md) · [Project README](../README.md)

- Mutations require `--yes`. Without it → **dry-run** (shows SQL, count, snapshot).
- `readonly:true` connections **refuse** any mutation.
- `prod:true` connections **block** mutations unless `--force-prod` (avoid it). A prod connection is
  also read-only unless `<CONN>_READONLY=false` says otherwise.
- `query` accepts only `SELECT` / `WITH ... SELECT`, optionally after scalar `DECLARE @v` / `SET @v`, or
  one system `sp_help*` / `sp_columns` / `sp_helptext` / `sp_describe_first_result_set` / `sp_spaceused`
  as the whole batch (a closed list: a user procedure named `sp_help_x` does not pass; `sp_spaceused`
  takes only the object name, since `@updateusage` writes). It blanks out
  comments, string literals and `[bracketed]`/`"quoted"` identifiers, then checks **every token of the
  batch** and lists every problem it finds: `EXEC`, DML, `MERGE`, `SELECT ... INTO`, DDL, permissions,
  `BACKUP`/`DBCC`/`KILL`, `OPENROWSET`/`OPENQUERY`, `sp_executesql`, `xp_*`, transactions, `WAITFOR`,
  control flow, cursors, table variables (accepted with `--temp`, INSERT only), session `SET` options. A literal or comment that does not close
  is refused (fails closed).
- `--where` (`select`, `count`, `update`, `delete`) and `--columns` (`select`) are pasted into the SQL
  dbq builds, so they get the same token check as `query`: no `;`, and nothing `query` refuses
  (`EXEC`, DML, `SELECT ... INTO`, DDL, …). A value that fails is refused before connecting.
- Schema, table, column and `--pk` names are written as delimited identifiers with any `]` doubled, so
  a name can never close its bracket.
- `exec` runs one procedure call and always rolls back; on a prod connection it runs only with a reader
  user or `<CONN>_READONLY=true` (see [Measuring a procedure](measuring.md#measuring-a-procedure-exec)).
- `ddl` runs only on **non-prod write** connections (dev/hml). It is **blocked
  in prod** (prod DDL goes through the migrations pipeline) and is **not
  revertible** by the journal — only the text is recorded, for audit. Supports
  `--file <a.sql>` (batches split on `GO`; inline DDL and `--file` together are refused) and `--no-tx`
  for non-transactional DDL.
- `revert` goes back to the server and database the change was made in, or refuses before connecting
  ([How revert works](revert-and-journal.md#how-revert-works)).
