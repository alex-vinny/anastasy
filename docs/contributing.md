# Contributing

> [Docs home](README.md) · [Project README](../README.md)

`npm test` (`node --test`) — 255 tests in `test/`, no database or network (the CLI cases run against fake connections via `DBQ_ENV_FILE`, a temp `dbq.sqlite` via `DBQ_DB_FILE`, and stop before connecting; the context storage runs on an in-memory SQLite). `main()` runs only behind
`require.main === module`, so the module imports cleanly into the tests.
