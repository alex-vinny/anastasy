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
  control flow, cursors, table variables, session `SET` options. A literal or comment that does not close
  is refused (fails closed).
- `select` and `count` send `--where` and `--columns` to the server as written; the `query` token
  check does not run on them. On a connection whose user can write, only the server's permissions stop
  a second statement placed there, whatever the connection's `readonly` flag says. Give an agent a
  reader user, not just a `readonly` connection.
- `exec` runs one procedure call and always rolls back; it is refused on a prod connection that is not
  read-only (see [Measuring a procedure](measuring.md#measuring-a-procedure-exec)).
- `ddl` runs only on **non-prod write** connections (dev/hml). It is **blocked
  in prod** (prod DDL goes through the migrations pipeline) and is **not
  revertible** by the journal — only the text is recorded, for audit. Supports
  `--file <a.sql>` (batches split on `GO`) and `--no-tx` for non-transactional DDL.
