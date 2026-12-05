# Getting started

> [Docs home](README.md) · [Project README](../README.md)

## Requirements

- **Node.js 22+** (uses the built-in `node:sqlite`); **22.12+** when a hosting toolbox ships `scripts/local.mjs` (an ESM module loaded with `require`)
- `npm install` in this directory once (installs the `mssql` driver and the Azure AD packages
  `@azure/identity` and `@azure/identity-cache-persistence`)
- Reachable SQL Server instance(s) and a connection string for each

## Setup

```bash
npm install
```

Connections live in **`.env`** (one ADO.NET connection string per line — see
`.env.example`):

```
HML=Data Source=...;Initial Catalog=your_db_hml;User Id=...;Password=...;Encrypt=true;TrustServerCertificate=true
```

Optional suffixes `<NAME>_READONLY=true|false`, `<NAME>_PROD=true|false`, `<NAME>_DESC=<text>` (an explanation shown by `dbq conns`),
`<NAME>_SCHEMA`, `<NAME>_PROJECT` and `<NAME>_ROUTES` (tenants that live in another database — see
[Tenants in more than one database](multi-tenant.md#tenants-in-more-than-one-database-conn_routes));
without them, `prod` is inferred from a db/server whose name contains `prd|prod|pro-`, and `readonly`
from a *reader* user or a prod connection. Readonly connections refuse mutations;
prod connections require `--force-prod`, so a prod connection takes writes only with
`<NAME>_READONLY=false` as well.

`connections.json` next to `.env` (git-ignored) is read too, as `{"connections": {"NAME": {...}}}` in the
internal shape (`server`, `database`, `user`, `password`, `readonly`, `prod`, `routes`, …); a name in `.env`
wins. `DBQ_ENV_FILE=<path>` reads the connections from another file instead of `.env` (announced on stderr;
the tests use it).

### Session password (credentials that expire)

A connection **without `Password=`** in its connection string uses a *session
password* — nothing is written to `.env`. At connect time the password is
resolved in this order:

1. the `DBQ_PASSWORD` environment variable (one-off override);
2. the `auth` cache in `dbq.sqlite` (with a TTL);
3. a hidden interactive prompt (when a TTY is present); with no TTY it errors
   and tells you to run `dbq auth`.

```bash
node index.js auth PRD                          # hidden prompt (terminal)
node index.js auth PRD --password '...' --ttl 60  # non-interactive, TTL in minutes (default 480)
node index.js auth PRD --clear                  # drop the cached credential early
```

`conns` shows the state: `auth: pending` / `auth ok until HH:MMZ` / `auth: EXPIRED`.
The cache stores the password base64-encoded (obfuscation, not encryption — the
same exposure level as `.env`, but with automatic expiry and outside a durable
config file).

### Azure AD / Entra ID — your own user with MFA (no password at all)

Add `Authentication=` to the connection string instead of `Password=`:

```
DEVAAD=Data Source=...;Initial Catalog=...;Authentication=Active Directory Interactive;User Id=you@company.com;Encrypt=true;TrustServerCertificate=true
```

| `Authentication=` value | How you sign in |
|---|---|
| `Active Directory Interactive` | `dbq auth DEVAAD` opens the browser; complete MFA once per device |
| `Active Directory Device Code` | `dbq auth DEVAAD` prints a URL + code; sign in from any device (also `--device` on any AAD conn) |
| `Active Directory Default` | `DefaultAzureCredential`: `az login`, Azure PowerShell, env vars or managed identity — nothing cached in dbq (`Active Directory Azure CLI` is taken the same way) |

`User Id=` is only a **login hint**; `Tenant Id=` is optional (default `organizations`).
Token resolution order at connect time: `DBQ_TOKEN` env var (e.g. from
`az account get-access-token --resource https://database.windows.net/`) → cached
access token in `dbq.sqlite` (≈1 h) → **silent renewal** through the persisted MSAL
refresh-token cache (`@azure/identity-cache-persistence`, stored in the OS keychain /
DPAPI) → browser sign-in (only when a TTY is present; otherwise it errors and tells you
to run `dbq auth`). `dbq auth <conn> --clear` signs out.

The readonly/prod flags and every safety rule below apply exactly the same; you get
the permissions of your own account in that database, no more.

Nothing account-specific lives in the code: user (login hint), tenant, server and
database come only from the connection string in `.env` (gitignored, like `dbq.sqlite`).

**Status:** `Active Directory Interactive` is validated end to end against Azure SQL
Database (sign-in, cached token from a non-TTY shell, silent renewal after expiry).
`Device Code` and `Default` are implemented on the same code path but less exercised.


## Where dbq keeps its state


**Storage:** a local SQLite file (`dbq.sqlite`, via the built-in `node:sqlite`), one per user, built by
the tool on first run — `journal` (a gzipped row snapshot per mutation), `schema_cache` (columns / types /
PK / identity per table, refetched after 7 days), `result_cache` (opt-in cached reads with a TTL), and the
[context](context.md#context-what-dbq-remembers) tables: the catalog, the read history and the joins learned from it.

**Where `dbq.sqlite` lives:** the first of these that applies —
1. `DBQ_DB_FILE` (the file itself; the tests use it);
2. `DBQ_STATE_DIR`, in the environment or as a line in `.env` (`~` is your home; a relative path starts at this
   folder) — point it outside any clone, so no `git add` can reach the file and every clone or worktree shares
   one journal;
3. when this copy sits inside a toolbox that ships `scripts/local.mjs` two folders up (`../../scripts/local.mjs`),
   the state folder that module returns for dbq (its `pastaDeEstado('dbq')`);
4. this folder.

When the folder chosen is not this one and a `dbq.sqlite` is still in this folder, the first run that opens the
database moves it there (with its `-journal` file), once, never overwriting: if a `dbq.sqlite` is already there,
dbq says so on stderr, uses that one and leaves the old file where it is. A file another dbq holds open stays
in use where it is for that run, and a later run moves it. With `DBQ_DB_FILE` nothing is moved.

**Local files, never committed** (all in `.gitignore`): `.env` (connections), `dbq.sqlite` (the journal holds
real row snapshots and the history the last raw text of each read, so treat it as the data it came from), and
`recipes/`, a free folder for your own SQL and notes about your databases. `.env` stays in this folder: the
tool reads it from here on every run (unless `DBQ_ENV_FILE` points elsewhere). The tool never reads `recipes/`. **The undo lasts 3 days**: after that the journal entry
(with its row snapshot) is gone and the mutation can no longer be reverted; expired cache rows and credentials
leave as the file opens ([Journal retention](revert-and-journal.md#journal-retention-dbq_journal_days)). `prune` covers the rest.
