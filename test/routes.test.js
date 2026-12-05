'use strict';

// Tenant routes: one connection whose tenants live in more than one database (<CONN>_ROUTES).
// Pure helpers first, then the CLI against fake servers — each routed database sits on its own
// *.invalid host, so the connection error names the host dbq tried, which is the route taken.
// No SQL Server is contacted.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const {
  parseEnv, parseRoutes, targetOf, routeTargets, schemaBelongs, qualifiersInSql, resolveRoute,
  revertDatabaseProblem, serverKey, KNOWN_FLAGS,
} = require('../index.js');

const BASE = { server: 'srv-a', database: 'app_a' };
const conn = (routes) => ({ ...BASE, routes: parseRoutes(routes) });

// ── parseRoutes ──────────────────────────────────────────────────────────────
test('parseRoutes: schema:database and schema:server/database, case-insensitive keys', () => {
  assert.deepStrictEqual(parseRoutes('tenant4:app_b, Tenant13:srv-c/app_c'), {
    tenant4: { schema: 'tenant4', database: 'app_b' },
    tenant13: { schema: 'Tenant13', server: 'srv-c', database: 'app_c' },
  });
});

test('parseRoutes: = works as the separator too, and [bracketed] schemas', () => {
  assert.deepStrictEqual(parseRoutes('[tenant4]=app_b'), { tenant4: { schema: 'tenant4', database: 'app_b' } });
});

test('parseRoutes: a malformed entry, an empty value and a duplicate are errors', () => {
  assert.throws(() => parseRoutes('tenant4'), /is not <schema>:<database>/);
  assert.throws(() => parseRoutes('tenant4:a/b/c'), /is not <schema>:<database>/);
  assert.throws(() => parseRoutes(' , '), /empty/);
  assert.throws(() => parseRoutes('tenant4:a, TENANT4:b'), /routed twice/);
});

// ── parseEnv ─────────────────────────────────────────────────────────────────
test('parseEnv: _ROUTES rides on the connection and never becomes a connection of its own', () => {
  const conns = parseEnv([
    'MULTI=Data Source=srv-a;Initial Catalog=app_a;User Id=u;Password=p',
    'MULTI_ROUTES=tenant4:app_b, tenant13:srv-c/app_c',
  ].join('\n'));
  assert.deepStrictEqual(Object.keys(conns), ['MULTI']);
  assert.strictEqual(conns.MULTI.routes.tenant13.server, 'srv-c');
});

test('parseEnv: a bad _ROUTES is kept as an error, never thrown while reading the file', () => {
  const conns = parseEnv('M=Data Source=s;Initial Catalog=d;User Id=u;Password=p;\nM_ROUTES=nonsense');
  assert.match(conns.M.routesError, /M_ROUTES: "nonsense" is not/);
  assert.strictEqual(conns.M.routes, undefined);
});

test('parseEnv: a prod-looking routed database makes the whole connection prod (and read-only)', () => {
  const conns = parseEnv('M=Data Source=s;Initial Catalog=app_hml;User Id=u;Password=p;\nM_ROUTES=tenant4:app_prd_b');
  assert.strictEqual(conns.M.prod, true);
  assert.strictEqual(conns.M.readonly, true);
});

test('parseEnv: explicit _PROD/_READONLY still win over the routed inference', () => {
  const conns = parseEnv('M=Data Source=s;Initial Catalog=d;User Id=u;Password=p;\nM_ROUTES=tenant4:app_prd_b\nM_PROD=false\nM_READONLY=false');
  assert.strictEqual(conns.M.prod, false);
  assert.strictEqual(conns.M.readonly, false);
});

// ── targetOf / routeTargets / schemaBelongs ──────────────────────────────────
test('targetOf: a routed schema goes to its database (server inherited), any other to the own one', () => {
  const c = conn('tenant4:app_b, tenant13:srv-c/app_c');
  assert.deepStrictEqual(targetOf(c, 'TENANT4'), { server: 'srv-a', database: 'app_b', routed: true });
  assert.deepStrictEqual(targetOf(c, 'tenant13'), { server: 'srv-c', database: 'app_c', routed: true });
  assert.deepStrictEqual(targetOf(c, 'tenant1'), { server: 'srv-a', database: 'app_a', routed: false });
});

test('targetOf: a route that names the own database is not "routed"', () => {
  assert.strictEqual(targetOf(conn('tenant12:app_a'), 'tenant12').routed, false);
});

test('routeTargets: own database first, then one entry per routed database with its schemas', () => {
  const t = routeTargets(conn('tenant4:app_b, tenant5:app_b, tenant13:srv-c/app_c, tenant12:app_a'));
  assert.deepStrictEqual(t.map(x => [x.database, x.schemas, x.base]), [
    ['app_a', ['tenant12'], true],
    ['app_b', ['tenant4', 'tenant5'], false],
    ['app_c', ['tenant13'], false],
  ]);
  assert.deepStrictEqual(routeTargets(BASE).map(x => x.database), ['app_a']);
});

test('schemaBelongs: the own database keeps the rest; a stale copy of a routed tenant there does not count', () => {
  const c = conn('tenant4:app_b');
  const [own, b] = routeTargets(c);
  assert.strictEqual(schemaBelongs(c, own, 'tenant1'), true);
  assert.strictEqual(schemaBelongs(c, own, 'tenant4'), false); // lives in app_b
  assert.strictEqual(schemaBelongs(c, b, 'tenant4'), true);
  assert.strictEqual(schemaBelongs(c, b, 'dbo'), false);       // app_b's other schemas are not this connection's
});

// ── qualifiersInSql ──────────────────────────────────────────────────────────
test('qualifiersInSql: plain, bracketed, quoted and three-part names; aliases come out too', () => {
  const q = qualifiersInSql('SELECT c.Name FROM tenant4.Client c JOIN [Tenant 9].[Order] o ON o.Id = c.Id JOIN "t5" . X ON 1=1 JOIN db1.tenant6.Y y ON 1=1');
  assert.deepStrictEqual(q.sort(), ['c', 'db1', 'o', 't5', 'tenant 9', 'tenant4', 'tenant6'].sort());
});

test('qualifiersInSql: comments and string literals do not count', () => {
  const q = qualifiersInSql("SELECT 'tenant9.X' AS s -- tenant8.Y\n/* tenant7.Z */ FROM tenant4.T");
  assert.deepStrictEqual(q, ['tenant4']);
});

test('qualifiersInSql: a number with a decimal point or an unqualified name is not a qualifier', () => {
  assert.deepStrictEqual(qualifiersInSql('SELECT 1.5 AS x, Name FROM Client'), []);
});

// ── resolveRoute ─────────────────────────────────────────────────────────────
test('resolveRoute: a connection without routes always answers its own database', () => {
  assert.deepStrictEqual(resolveRoute(BASE, { schemas: ['tenant4'], fallback: 'tenant13' }),
    { server: 'srv-a', database: 'app_a', routed: false, via: [] });
});

test('resolveRoute: the routed schema named in the call decides; aliases and unrouted names are ignored', () => {
  const c = conn('tenant4:app_b');
  const r = resolveRoute(c, { schemas: ['c', 'tenant4', 'o'] });
  assert.deepStrictEqual([r.database, r.routed, r.via], ['app_b', true, ['tenant4']]);
});

test('resolveRoute: no routed name → the fallback (--schema) decides; none → own database', () => {
  const c = conn('tenant4:app_b');
  assert.strictEqual(resolveRoute(c, { schemas: ['c'], fallback: 'tenant4' }).database, 'app_b');
  assert.strictEqual(resolveRoute(c, { schemas: ['c'], fallback: 'tenant1' }).database, 'app_a');
  assert.strictEqual(resolveRoute(c, { schemas: [] }).database, 'app_a');
});

test('resolveRoute: a named routed schema wins over the fallback', () => {
  const c = conn('tenant4:app_b, tenant13:app_c');
  assert.strictEqual(resolveRoute(c, { schemas: ['tenant13'], fallback: 'tenant4' }).database, 'app_c');
});

test('resolveRoute: tenants of two databases in one call are refused, naming both', () => {
  const c = conn('tenant4:app_b, tenant13:app_c, tenant12:app_a');
  assert.throws(() => resolveRoute(c, { schemas: ['tenant4', 'tenant13'] }),
    /names tenants of 2 databases \(tenant4 → app_b; tenant13 → app_c\)\. One statement runs in one database/);
  // listed with the own database, a tenant there conflicts too
  assert.throws(() => resolveRoute(c, { schemas: ['tenant12', 'tenant4'] }), /2 databases/);
});

test('resolveRoute: two tenants of the same database are fine', () => {
  const c = conn('tenant4:app_b, tenant5:app_b');
  const r = resolveRoute(c, { schemas: ['tenant4', 'tenant5'] });
  assert.deepStrictEqual([r.database, r.via], ['app_b', ['tenant4', 'tenant5']]);
});

// ── revertDatabaseProblem ────────────────────────────────────────────────────
test('revertDatabaseProblem: same database → null; another one → refusal naming both', () => {
  const entry = { seq: 7, connection: 'M', schema: 'tenant4', database: 'app_b' };
  assert.strictEqual(revertDatabaseProblem(entry, { database: 'APP_B' }), null);
  assert.match(revertDatabaseProblem(entry, { database: 'app_a' }),
    /#7 was made in database "app_b", but M now sends schema "tenant4" to "app_a"\. Revert refused/);
});

test('revertDatabaseProblem: an entry written before the database was recorded is not blocked', () => {
  assert.strictEqual(revertDatabaseProblem({ seq: 1, schema: 's' }, { database: 'x' }), null);
});

test('revertDatabaseProblem: same database name on another server → refusal naming both servers', () => {
  const entry = { seq: 9, connection: 'M', schema: 'tenant4', server: 'host-a.invalid', database: 'app_b' };
  assert.match(revertDatabaseProblem(entry, { server: 'host-b.invalid', database: 'app_b' }),
    /#9 was made in "host-a\.invalid\/app_b", but M now sends schema "tenant4" to "host-b\.invalid\/app_b"\. Revert refused/);
});

test('revertDatabaseProblem: the server is compared without case, tcp: prefix or default port', () => {
  const entry = { seq: 9, connection: 'M', schema: 's', server: 'tcp:Host-A.invalid,1433', database: 'app_b' };
  assert.strictEqual(revertDatabaseProblem(entry, { server: 'host-a.invalid', database: 'APP_B' }), null);
  assert.ok(revertDatabaseProblem(entry, { server: 'host-a.invalid,1444', database: 'app_b' }));
});

test('revertDatabaseProblem: an entry written before the server was recorded is checked by database only', () => {
  const entry = { seq: 3, connection: 'M', schema: 's', database: 'app_b' };
  assert.strictEqual(revertDatabaseProblem(entry, { server: 'host-b.invalid', database: 'app_b' }), null);
  assert.ok(revertDatabaseProblem(entry, { server: 'host-b.invalid', database: 'app_a' }));
});

test('serverKey: case, tcp: and the default port do not make another server', () => {
  assert.strictEqual(serverKey('tcp:SRV.example.invalid,1433'), 'srv.example.invalid');
  assert.strictEqual(serverKey('srv.example.invalid,1444'), 'srv.example.invalid,1444');
  assert.strictEqual(serverKey(undefined), '');
});

test('KNOWN_FLAGS: --schema stays a known flag (query/exec/ddl use it to pick a routed tenant)', () => {
  assert.ok(KNOWN_FLAGS.has('schema'));
});

// ── CLI against fake servers ─────────────────────────────────────────────────
// Each database on its own unresolvable host: the connection error names the host that was tried.
function runCli(args, extraEnv = [], { before, after } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dbq-routes-'));
  const envFile = path.join(dir, '.env');
  fs.writeFileSync(envFile, [
    'MULTI=Data Source=host-own.invalid;Initial Catalog=app_a;User Id=w;Password=x;Connect Timeout=5',
    'MULTI_ROUTES=tenant4:host-b.invalid/app_b, tenant13:host-c.invalid/app_c, tenant12:app_a',
    'MULTI_PROD=false',
    'MULTI_READONLY=false',
    'BROKEN=Data Source=host-own.invalid;Initial Catalog=app_a;User Id=w;Password=x',
    'BROKEN_ROUTES=tenant4',
    'PLAIN=Data Source=host-plain.invalid;Initial Catalog=app_p;User Id=w;Password=x',
    ...extraEnv,
  ].join('\n'));
  const env = { ...process.env, DBQ_ENV_FILE: envFile, DBQ_DB_FILE: path.join(dir, 'dbq.sqlite'), DBQ_STATE_DIR: path.join(dir, 'estado') };
  delete env.DBQ_JOURNAL_DAYS;
  try {
    if (before) before(env.DBQ_DB_FILE);
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'index.js'), ...args], { env, encoding: 'utf8', timeout: 60000 });
    if (after) after(env.DBQ_DB_FILE);
    return { code: r.status, out: r.stdout, err: r.stderr };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('CLI conns: lists the routes under the connection, and a broken _ROUTES as an error', () => {
  const r = runCli(['conns']);
  assert.strictEqual(r.code, 0, r.err);
  assert.match(r.out, /routes: tenant4 → host-b\.invalid\/app_b, tenant13 → host-c\.invalid\/app_c, tenant12 → app_a \(any other schema: app_a\)/);
  assert.match(r.out, /ROUTES ERROR: BROKEN_ROUTES: "tenant4" is not/);
});

test('CLI: a connection with a broken _ROUTES is refused before connecting', () => {
  const r = runCli(['query', 'BROKEN', 'SELECT 1']);
  assert.strictEqual(r.code, 1);
  assert.match(r.err, /BROKEN_ROUTES: "tenant4" is not <schema>:<database>/);
  assert.doesNotMatch(r.err, /ENOTFOUND|getaddrinfo/);
});

test('CLI query: SQL naming a routed tenant connects to that tenant\'s server', () => {
  const r = runCli(['query', 'MULTI', 'SELECT TOP 1 c.Id FROM [tenant13].[Client] c']);
  assert.strictEqual(r.code, 1);
  assert.match(r.err, /-- MULTI: tenant13 → host-c\.invalid\/app_c/);
  assert.match(r.err, /host-c\.invalid/);
  assert.doesNotMatch(r.err, /host-own\.invalid|host-b\.invalid/);
});

test('CLI query: SQL mixing tenants of two databases is refused before connecting', () => {
  const r = runCli(['query', 'MULTI', 'SELECT 1 FROM tenant4.A a JOIN tenant12.B b ON 1=1']);
  assert.strictEqual(r.code, 1);
  assert.match(r.err, /MULTI: the call names tenants of 2 databases/);
  assert.doesNotMatch(r.err, /ENOTFOUND|getaddrinfo/);
});

test('CLI query: unqualified SQL + --schema of a routed tenant goes there', () => {
  const r = runCli(['query', 'MULTI', 'SELECT 1', '--schema', 'tenant4']);
  assert.match(r.err, /-- MULTI: tenant4 → host-b\.invalid\/app_b/);
  assert.match(r.err, /host-b\.invalid/);
});

test('CLI query: a tenant not routed stays on the connection\'s own server, with no route line', () => {
  const r = runCli(['query', 'MULTI', 'SELECT 1 FROM tenant1.T']);
  assert.doesNotMatch(r.err, /-- MULTI:/);
  assert.match(r.err, /host-own\.invalid/);
});

test('CLI select/count/describe: the table\'s schema picks the database', () => {
  for (const args of [
    ['select', 'MULTI', '--table', 'tenant4.Client'],
    ['count', 'MULTI', 'Client', '--schema', 'tenant4'],
    ['describe', 'MULTI', 'tenant4.Client'],
  ]) {
    const r = runCli(args);
    assert.match(r.err, /-- MULTI: tenant4 → host-b\.invalid\/app_b/, args.join(' '));
    assert.match(r.err, /host-b\.invalid/, args.join(' '));
  }
});

test('CLI select: <CONN>_SCHEMA of a routed tenant routes table commands', () => {
  const r = runCli(['select', 'MULTI', '--table', 'Client'], ['MULTI_SCHEMA=tenant13']);
  assert.match(r.err, /-- MULTI: tenant13 → host-c\.invalid\/app_c/);
});

test('CLI update: the dry-run of a routed tenant connects to that tenant\'s database', () => {
  const r = runCli(['update', 'MULTI', '--table', 'tenant4.Client', '--set', '{"A":1}', '--where', 'Id=1']);
  assert.match(r.err, /-- MULTI: tenant4 → host-b\.invalid\/app_b/);
  assert.match(r.err, /host-b\.invalid/);
});

test('CLI ddl: the dry-run prints the routed database, not the connection\'s', () => {
  const r = runCli(['ddl', 'MULTI', 'ALTER TABLE tenant4.Client ADD X int']);
  assert.strictEqual(r.code, 0, r.err);
  assert.match(r.out, /Connection: MULTI \(app_b\)/);
});

test('CLI exec: EXEC of a routed tenant\'s procedure goes to that database', () => {
  const r = runCli(['exec', 'MULTI', 'EXEC tenant13.usp_X @a = 1']);
  assert.match(r.err, /-- MULTI: tenant13 → host-c\.invalid\/app_c/);
  assert.match(r.err, /host-c\.invalid/);
});

// A journal row as dbq writes it; `withServer` false builds the table as it was before the server column.
function seedJournal(dbFile, { withServer, server = null }) {
  const { DatabaseSync } = require('node:sqlite');
  const { gzipSync } = require('node:zlib');
  const d = new DatabaseSync(dbFile);
  d.exec(`CREATE TABLE journal (seq INTEGER PRIMARY KEY, id TEXT, ts TEXT, connection TEXT, database TEXT,
    ${withServer ? 'server TEXT,' : ''} schema TEXT, "table" TEXT, pk TEXT, op TEXT, statement TEXT, affected INTEGER,
    where_clause TEXT, set_json TEXT, values_json TEXT, undo_kind TEXT, snapshot_gz BLOB, reverted INTEGER DEFAULT 0, reverted_at TEXT)`);
  const undo = { kind: 'restore', rows: [{ Id: 1, Name: 'old' }] };
  const cols = 'seq,id,ts,connection,database,' + (withServer ? 'server,' : '') + 'schema,"table",pk,op,affected,undo_kind,snapshot_gz';
  const vals = [1, 'u1', new Date().toISOString(), 'MULTI', 'app_b', ...(withServer ? [server] : []),
    'tenant4', 'Client', 'Id', 'update', 1, 'restore', gzipSync(Buffer.from(JSON.stringify(undo)))];
  d.prepare(`INSERT INTO journal (${cols}) VALUES (${vals.map(() => '?').join(',')})`).run(...vals);
  d.close();
}

test('CLI revert: same database name on another server is refused before connecting', () => {
  const r = runCli(['revert', '1'], [], { before: (f) => seedJournal(f, { withServer: true, server: 'host-x.invalid' }) });
  assert.strictEqual(r.code, 1);
  assert.match(r.err, /made in "host-x\.invalid\/app_b", but MULTI now sends schema "tenant4" to "host-b\.invalid\/app_b"\. Revert refused/);
  assert.doesNotMatch(r.err, /ENOTFOUND|getaddrinfo/);
});

test('CLI revert: a journal from before server tracking gains the column, and its entry is checked by database only', () => {
  let cols = [];
  const r = runCli(['revert', '1'], [], {
    before: (f) => seedJournal(f, { withServer: false }),
    after: (f) => {
      const { DatabaseSync } = require('node:sqlite');
      const d = new DatabaseSync(f);
      cols = d.prepare('PRAGMA table_info(journal)').all().map(c => c.name);
      d.close();
    },
  });
  assert.match(r.err, /entry #1 predates server tracking: only the database name \("app_b"\) was checked/);
  assert.match(r.err, /host-b\.invalid/); // it went on to connect to the routed server
  assert.ok(cols.includes('server'));
});

test('CLI: a connection without routes behaves exactly as before (no route line)', () => {
  const r = runCli(['query', 'PLAIN', 'SELECT 1 FROM tenant4.T']);
  assert.doesNotMatch(r.err, /-- PLAIN:/);
  assert.match(r.err, /host-plain\.invalid/);
});
