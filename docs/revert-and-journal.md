# Revert and the journal

> [Docs home](README.md) · [Project README](../README.md)

## How revert works

| Operation | What is recorded | Revert |
|---|---|---|
| `update` | full snapshot of the affected rows (before) | `UPDATE` restoring the values by PK; identity columns stay as they are |
| `delete` | full snapshot of the removed rows | `INSERT` them back, with their identity values (`IDENTITY_INSERT` in the same statement as each `INSERT`) |
| `insert` | the inserted PKs (via `OUTPUT INSERTED`) | `DELETE` those PKs |
| `ddl` | the DDL text only (for audit) | **not auto-revertible** — undo manually with another `ddl` |

Each mutation runs in a transaction, so the snapshot and the change are atomic.

Every entry also records the server and database the change was made in. `revert` goes back there or
refuses: when the connection now sends that schema to another database, or to a database with the same name
on another server (an edited `Data Source`, `Initial Catalog` or `_ROUTES`), it stops before connecting.
Server names are compared without case, a `tcp:` prefix or the default port `,1433`. An entry written before
dbq recorded the server is checked by database name only, and `revert` says so on stderr.

The snapshot holds whole rows, so it also carries columns SQL Server will not take in an `UPDATE SET` or an
`INSERT` column list: computed columns, `rowversion` and the `GENERATED ALWAYS` period columns of a temporal
table. `revert` reads them from `sys.columns`, leaves them out, and names them on stderr (`-- not written back
(SQL Server sets them): FullName (computed)`). The computed value comes back on its own; a `rowversion` gets a
new value, as after any write.

**Known limitation: composite primary keys.** The journal key is a single column (`--pk`, default `Id`). On a
table whose primary key has two or more columns (a link table such as user × unit), `insert` records only the
column passed in `--pk`, and `revert` deletes **every row** that shares that value, not just the one inserted;
reverting an `update` likewise writes each snapshot row over every row that shares its `--pk` value. On such
tables, `show <id>` before any `revert`, and undo an insert with a `delete` whose `--where` names every key column.


## Journal retention (`DBQ_JOURNAL_DAYS`)

The journal is there to undo the task at hand, not to archive real rows. **The undo lasts 3 days**, on by
default; `DBQ_JOURNAL_DAYS=<n>` in the environment or as a line in `.env` (`5` or `5d`) changes the window:

- Every run of a working command (anything but `log`, `show`, `revert`, `revert-last` and `prune`) drops the
  journal entries older than `n` days while the command does its own work. It never delays or fails the
  command: a busy `dbq.sqlite` just leaves it to the next run.
- What was dropped is announced on stderr (`-- journal: 3 entries older than 3 day(s) dropped …`, the count
  only), because those mutations can no longer be reverted and `context` no longer counts them.
- `log`, `show` and `revert` never drop anything themselves, but they respect the window: `log` marks an entry
  past it `[EXPIRED]`, and `revert` / `revert-last` refuse it (`Entry #7 expired …`) before connecting. A
  `revert` of a seq already dropped says it expired, and a seq is never handed out again (the highest one is
  kept in `meta`), so an old `revert <n>` copied from earlier output cannot reach a newer mutation.
- The freed pages are zeroed (`secure_delete`): the snapshots do not linger in the file.
- `DBQ_JOURNAL_DAYS=0` (or `off`, `false`, `no`, empty) turns it off; in the environment it wins over `.env`.
  A value that is not a whole number of days is reported and ignored (nothing is dropped on that run).

**Expired rows leave as `dbq.sqlite` opens**, on any command: `result_cache` rows past their TTL (they hold the
real rows of a read) and `credentials` past `expires_at` (a session password). An expired Azure AD row that
carries the authentication record stays, because that record is what renews the token silently; without it,
every hour would mean a new browser sign-in. Only the counts reach stderr (`-- dbq.sqlite: 12 expired cache
entries, 1 expired credential removed`). The catalog, `schema_cache`, the read history and `meta` are knowledge
and stay. After a large removal (at least 1 MB and a quarter of the file free) dbq runs `VACUUM` once to shrink
the file; otherwise it does not, since it holds the whole file for that moment. Raw query texts are left to
`prune`.
