# anastasy — `dbq`

**SQL Server with an undo button, built for AI agents and the people who supervise them.**

Let an agent read and change a database without losing sleep. Every `INSERT`, `UPDATE` and
`DELETE` snapshots what it touches and can be reverted with one command. Reads are checked
token by token so a "SELECT" can't smuggle in a write, production refuses changes, and the tool
remembers the schema and past queries so the agent stops guessing table names.

```bash
dbq update HML --table Widget --pk Id --set '{"Status":2}' --where "Id = 123"        # dry run: SQL, count, snapshot
dbq update HML --table Widget --pk Id --set '{"Status":2}' --where "Id = 123" --yes  # OK update: 1 row(s) changed. journal #248
dbq revert 248                                                                       # rows back as they were
```

---

## Why it exists

Agents are useful against a database right up to the moment one runs the wrong `UPDATE`. A
plain SQL client gives them full power and no way back. `dbq` keeps the power for the task at
hand and adds the way back: a local journal of row snapshots, dry runs by default, and refusals
for the things that should never happen from a chat window.

It also saves tokens. Output is compact and tuned for a model's context, and a wrong column or
table name comes back with the closest real one instead of a bare SQL error.

## What makes it different

- **Every mutation is reversible.** `update` and `delete` snapshot the rows first, `insert`
  records the new keys; `revert <id>` or `revert-last` undoes it. The journal keeps 3 days by
  default. [How revert works](docs/revert-and-journal.md)
- **Dry run unless you say `--yes`.** You see the SQL, the affected count and the snapshot first.
  Unknown flags abort the run, so a typo can't turn a dry run into a write or drop a `--where`.
- **Guard rails that fail closed.** `query` accepts only reads and inspects every token of the
  batch (no `EXEC`, DML, `SELECT INTO`, dynamic SQL…), and the same check covers every `--where`
  and `--columns` dbq pastes into the SQL it builds. Read-only connections refuse the mutation
  commands, production needs `--force-prod`, DDL runs only outside production, and `exec` runs a
  procedure inside a transaction that is always rolled back. [Safety](docs/safety.md)
- **It remembers.** The catalog (tables, columns, keys, FKs, descriptions), every read as a
  fingerprint, and the joins seen in them. `context`, `find`, `joins` and `history` answer
  "where is X and how does it join" without exploring again. [Context](docs/context.md)
- **Helpful failures.** `Invalid column name 'Totl'` comes back with `closest: Order.Total`; a
  table in the wrong tenant schema comes back with the schemas that have it.
- **Multi-tenant aware.** Schema-per-tenant databases, and tenants spread across databases or
  servers behind one connection; `query --each-schema` runs one read in every tenant.
  [Multi-tenant](docs/multi-tenant.md)
- **Measure, don't guess.** `--stats` reports logical reads per table and server time; `exec`
  measures a procedure without keeping its writes. [Measuring](docs/measuring.md)
- **Your own identity.** SQL logins, expiring session passwords, or Azure AD / Entra ID with MFA
  and silent token renewal.

## Quick start

Node.js 22+.

```bash
git clone https://github.com/alex-vinny/anastasy.git dbq
cd dbq && npm install

# One ADO.NET connection string per line in .env (see .env.example)
echo 'HML=Data Source=...;Initial Catalog=app_hml;User Id=...;Password=...;Encrypt=true' >> .env

node index.js conns                                  # connections and their read-only / prod flags
node index.js context HML Widget                     # columns, keys, joins, recent reads
node index.js query HML "SELECT TOP 5 * FROM sch.Widget"
```

`.env`, `dbq.sqlite` (the journal holds real rows) and `recipes/` are git-ignored and never leave
your machine.

## Documentation

| | |
|---|---|
| [Getting started](docs/getting-started.md) | requirements, connections, session passwords, Azure AD, where state is kept |
| [Commands](docs/commands.md) | every command, output formats, helper scripts, examples |
| [Safety](docs/safety.md) | what is refused, and on which connections |
| [Revert and the journal](docs/revert-and-journal.md) | what is recorded, how undo works, retention |
| [Context](docs/context.md) | catalog, read history, joins, hints on failed reads |
| [Measuring](docs/measuring.md) | `query --stats` and `exec` |
| [Multi-tenant databases](docs/multi-tenant.md) | schemas as tenants, one read in every tenant, `<CONN>_ROUTES` |
| [Contributing](docs/contributing.md) | tests |

## License

[MIT](LICENSE)
