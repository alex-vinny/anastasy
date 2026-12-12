# Multi-tenant databases

> [Docs home](README.md) · [Project README](../README.md)

**A schema here is a tenant.** Which one is correct depends on the connection, the
environment and the client, so no global default can be right — and on some databases
the fallback schema does not exist at all (`DEV1` has `tenant1`, `tenant2`, `tenant3`, `tenant8`,
`tenant17`… and no bare `sch`).

Resolution order, in one place (`resolveTarget`):

1. an explicitly qualified table — `--table tenant1.Contract` or `describe <conn> tenant1.Contract`
2. `--schema schN`
3. the connection's own default — `<CONN>_SCHEMA=tenant1` in `.env`, the same sidecar
   shape as `<CONN>_DESC` and `<CONN>_PROJECT`
4. `DEFAULT_SCHEMA` (`sch`)

Passing both a qualified table and a conflicting `--schema` is an error, not a
silent winner.

A qualified name (`tenant1.Contract` or `[tenant1].[Contract]`) is split into schema and table,
never quoted as one identifier, so an error names the table you meant. A name with more than
two parts is refused.

**Stop guessing `schN`.** `schemas` answers it directly:

```bash
node index.js schemas DEV1                     # every user schema + table count
node index.js schemas DEV1 --table Contract    # which tenants have this table
```

The second form also exposes tenant drift — on `DEV1`, `Contract` has 15 columns in
`tenant1` but 12 in `tenant2` and `tenant3`.

## One read in every tenant (`query --each-schema`)

The same read in every user schema with tables, one schema at a time, each in the database its route sends it to.
Write `{schema}` where the schema goes (also inside string literals, e.g. `OBJECT_ID('{schema}.usp_Report')`):

```bash
dbq query PRD "SELECT COUNT(*) AS n FROM {schema}.Contract WHERE Status = 2" --each-schema
dbq query PRD --file fingerprint.sql --each-schema 'tenant1*' --format json      # glob, case-insensitive
dbq query PRD "SELECT MAX(Version) AS v FROM {schema}.VersionInfo" --each-schema --table VersionInfo
```

- Rows come back with a `schema` column first (a `schema` column of the SQL itself becomes `schema_1`); the row cap is
  `--top` (default 500 here).
- `--table T` keeps only the schemas that hold `T`, so helper schemas without the table do not show up as failures.
- A schema that fails (missing table, timeout) does not stop the others: the failures are listed on stderr at the end
  and the exit code is 1.
- Read-only like any `query`; the schema name must be a plain identifier (it goes into the SQL). At most 300 schemas
  per run: narrow with a pattern. `--schema` and `--stats` are refused with it.

## Tenants in more than one database (`<CONN>_ROUTES`)

Not every system keeps all its tenants as schemas of one database: a country, a large client or a
legacy tenant may have a database of its own, on the same server or another one. Without help that
means one connection per database, and knowing which one holds which tenant. `<CONN>_ROUTES` lets a
single connection cover them all:

```
APP=Data Source=server-a;Initial Catalog=app_main;User Id=...;Password=...
APP_ROUTES=tenant4:app_b, tenant5:app_b, tenant13:server-c/app_c
```

- A listed schema lives in its database (`<schema>:<database>`, or `<schema>:<server>/<database>` on
  another server); **any other schema stays in `Initial Catalog`**. The credentials and the
  authentication are the connection's — only where the pool connects changes. Route every schema of a
  tenant that sits there (e.g. its auxiliary schemas too), or those go to `Initial Catalog`.
- **Which database a call uses:** the table's schema for `select`, `count`, `describe`, `insert`,
  `update`, `delete` (qualified name › `--schema` › `<CONN>_SCHEMA`); the schemas named in the SQL for
  `query`, `exec` and `ddl`, or `--schema` when the SQL names no routed one. A routed call says so on
  stderr: `-- APP: tenant13 → server-c/app_c`.
- **One statement, one database.** SQL that names tenants of two databases (a join of `tenant4` with
  `tenant13`) is refused before connecting — split it. List a tenant of `Initial Catalog` in the routes
  too (`tenant1:app_main`) when you want that mix caught as well; unlisted names are not checked,
  because a qualifier in SQL can also be a table alias.
- `schemas` and `catalog` read every database; each contributes only its own schemas, so a stale copy
  of a routed tenant left in `Initial Catalog` is not listed as the tenant. `schemas` also reports a
  route whose schema does not exist in its database. `find`, `context` and the failure hints work on
  the merged catalog.
- The journal records the server and database of every change, and **`revert` refuses** when the
  connection now sends that schema somewhere else (an edited `_ROUTES`, `Initial Catalog` or `Data Source`),
  even to a database with the same name on another server ([How revert works](revert-and-journal.md#how-revert-works)).
- A prod-looking routed database makes the connection prod (and read-only) unless `_PROD` /
  `_READONLY` say otherwise. `connections.json` takes the same text in a `"routes"` field.
