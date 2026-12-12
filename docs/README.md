# dbq documentation

In these pages, `node index.js …` and `dbq …` are the same call: `dbq` is the package's `bin`.

- [Getting started](getting-started.md): requirements, connections in `.env`, session passwords,
  Azure AD / Entra ID, where `dbq.sqlite` lives
- [Commands](commands.md): examples, the full command reference, output formats, helper scripts
- [Safety](safety.md): what each connection kind refuses
- [Revert and the journal](revert-and-journal.md): what is recorded per operation, how revert
  works, retention
- [Context](context.md): catalog, read history, joins, hints on a failed read
- [Measuring](measuring.md): `query --stats` and `exec`
- [Multi-tenant databases](multi-tenant.md): schemas as tenants, one read in every tenant, tenants across databases
- [Contributing](contributing.md): tests
