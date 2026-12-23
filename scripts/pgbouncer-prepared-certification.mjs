#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { comparePackageFiles, inside, verifyInstallation } from './scheduler-installed-process-certification.mjs';
import { cleanupOwned, ownerLabel, runCommand, writeEvidence } from './runtime-certification.mjs';

const script = fileURLToPath(import.meta.url);
const repository = resolve(dirname(script), '..');
const testingRoot = resolve(repository, '../svelar-testing-area');
export const requiredChecks = Object.freeze([
  'actual-transaction-pool-and-prepared-statement-settings',
  'unprepared-named-connection-remains-unprepared',
  'prepared-raw-and-orm-queries-reuse-server-statements',
  'same-client-prepared-statement-survives-forced-backend-switch',
  'array-bindings-empty-null-uuid-and-hostile-values',
  'nested-savepoint-and-outer-rollback-preserve-data',
  'concurrent-named-connections-preserve-transaction-values',
  'pool-bind-counters-and-pg-stat-statements-prove-execution',
]);

export function parseOptions(args) {
  const options = { appDir: join(testingRoot, 'apps/svelar-smoke-flat-postgres'),
    reportDir: join(testingRoot, 'artifacts/pgbouncer-prepared'), timeout: 180 };
  const keys = { '--app-dir': 'appDir', '--tarball': 'tarball', '--expected-sha256': 'expectedSha256', '--report-dir': 'reportDir' };
  for (const arg of args) {
    const at = arg.indexOf('=');
    const key = arg.slice(0, at); const value = arg.slice(at + 1);
    if (at < 0 || !value) throw new Error('Use explicit --option=value arguments.');
    if (key === '--timeout') {
      assert(/^\d+$/.test(value) && Number(value) >= 30 && Number(value) <= 600, 'Timeout must be 30..600 seconds.');
      options.timeout = Number(value);
    } else {
      assert(Object.hasOwn(keys, key), `Unknown option ${key}.`);
      assert(options[keys[key]] === undefined || ['appDir', 'reportDir'].includes(keys[key]), `Duplicate ${key}.`);
      options[keys[key]] = value;
    }
  }
  assert(options.tarball?.endsWith('.tgz'), 'Provide --tarball=<existing immutable .tgz>.');
  assert(/^[a-f0-9]{64}$/.test(options.expectedSha256 ?? ''), 'Provide --expected-sha256=<exact archive SHA256>.');
  for (const key of ['appDir', 'tarball', 'reportDir']) options[key] = resolve(options[key]);
  assert(options.reportDir !== options.appDir && !inside(options.appDir, options.reportDir), 'Reports must not modify the selected app.');
  return options;
}

export function poolConfiguration(database, password) {
  assert(/^[a-z][a-z0-9_]+$/.test(database), 'Unsafe owned database name.');
  assert(/^[a-f0-9]{32}$/.test(password), 'Expected an owned random hexadecimal password.');
  return {
    ini: `[databases]\n${database} = host=postgres port=5432 dbname=${database}\n\n[pgbouncer]\nlisten_addr = 0.0.0.0\nlisten_port = 6432\nauth_type = plain\nauth_file = /etc/pgbouncer/userlist.txt\nadmin_users = svelar\npool_mode = transaction\ndefault_pool_size = 2\nreserve_pool_size = 0\nmax_client_conn = 30\nmax_prepared_statements = 200\nserver_round_robin = 0\nserver_idle_timeout = 0\nserver_lifetime = 3600\nquery_timeout = 15\nquery_wait_timeout = 15\nignore_startup_parameters = extra_float_digits\n`,
    users: `"svelar" "${password}"\n`,
  };
}

export function assertProof(proof) {
  assert.deepEqual(proof.checks, requiredChecks, 'Every required prepared/pool check must actually run.');
  assert.equal(proof.pool.pool_mode, 'transaction');
  assert.equal(Number(proof.pool.max_prepared_statements), 200);
  assert.equal(Number(proof.pool.default_pool_size), 2);
  assert(typeof proof.client.before === 'string' && /^0x[0-9a-f]+$/i.test(proof.client.before));
  assert(Number.isSafeInteger(proof.backends.before) && proof.backends.before > 0);
  assert(Number.isSafeInteger(proof.backends.after) && proof.backends.after > 0);
  assert.equal(proof.client.before, proof.client.after, 'The same PgBouncer client must survive the backend switch.');
  assert.notEqual(proof.backends.before, proof.backends.after, 'A single backend does not prove transaction pooling.');
  assert.equal(proof.backends.targetStatementsBeforeSwitchExecution, 0);
  assert.equal(proof.backends.targetStatementsAfterSwitchExecution, 1);
  assert.equal(proof.unpreparedStatements, 0);
  assert(proof.counters.binds > proof.counters.clientParses && proof.counters.clientParses > 0);
  assert(proof.counters.serverParses > 0 && proof.counters.binds > proof.counters.serverParses);
  assert(proof.statementCalls >= 20);
}

// Runs in a separate Node process using only the selected app's physical public package entries.
export async function installedProof(input) {
  const { default: assert } = await import('node:assert/strict');
  const { createRequire } = await import('node:module');
  const { readFile } = await import('node:fs/promises');
  const { dirname, resolve } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const require = createRequire(input.appManifest);
  const manifestPath = require.resolve('@beeblock/svelar/package.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const publicEntry = async name => {
    const exported = manifest.exports[name];
    const target = typeof exported === 'string' ? exported : exported?.import;
    assert(typeof target === 'string' && target.startsWith('./'), 'Missing installed public ESM entry.');
    return import(pathToFileURL(resolve(dirname(manifestPath), target)).href);
  };
  const { Connection, Migration } = await publicEntry('./database');
  const { Model } = await publicEntry('./orm');
  const postgres = require('postgres');
  const admin = postgres(input.adminUrl, { prepare: false, fetch_types: false, max: 1, connect_timeout: 3 });
  const blockers = [0, 1].map(() => postgres(input.url, { prepare: false, max: 1, connect_timeout: 3 }));
  const held = new Set();
  const checks = [];
  const observations = {};
  const scopedUrl = (name) => {
    const url = new URL(input.url); url.searchParams.set('max', '1');
    url.searchParams.set('connect_timeout', '3'); url.searchParams.set('application_name', name);
    return url.href;
  };
  const names = ['prepared', 'plain', 'parallel_a', 'parallel_b', 'parallel_c', 'parallel_d'];
  Connection.configure({ default: 'prepared', connections: Object.fromEntries(names.map(name => [name,
    { driver: 'postgres', url: scopedUrl(input.runId + '_' + name), prepare: name !== 'plain' }])) });
  const table = 'prepared_probe_' + input.runId.replaceAll('-', '');
  class CreateProbe extends Migration {
    async up() { await this.schema.createTable(table, t => {
      t.increments(); t.uuid('public_id').unique(); t.string('label').nullable(); t.integer('value');
    }); }
    async down() { await this.schema.dropTableIfExists(table); }
  }
  class Probe extends Model {
    static table = table; static timestamps = false;
    static fillable = ['public_id', 'label', 'value'];
  }
  const uuid = index => `01900000-0000-7000-8000-${String(index).padStart(12, '0')}`;
  // Different aliases/comments alone share a pg_stat_statements query ID with the unprepared control.
  const target = `SELECT abs(?::integer) AS prepared_pool_value /* ${input.runId} */`;
  const targetSql = target.replace('?', '$1');
  const statements = () => Connection.raw('SELECT name, statement FROM pg_prepared_statements WHERE statement = ?', [targetSql]);
  const backend = async () => Number((await Connection.raw('SELECT pg_backend_pid() AS pid'))[0].pid);
  const stats = async () => (await admin.unsafe('SHOW STATS').simple()).find(row => row.database === input.database);
  const client = async () => {
    const matches = (await admin.unsafe('SHOW CLIENTS').simple()).filter(row => row.application_name === input.runId + '_prepared');
    assert.equal(matches.length, 1, 'Expected exactly one physical Svelar client for forced switching.');
    return matches[0].ptr;
  };
  const migration = new CreateProbe();
  let migrated = false;
  try {
    const rows = await admin.unsafe('SHOW CONFIG').simple();
    const pool = Object.fromEntries(rows.map(row => [row.key, row.value]));
    assert.equal(pool.pool_mode, 'transaction');
    assert.equal(Number(pool.max_prepared_statements), 200);
    assert.equal(Number(pool.default_pool_size), 2);
    observations.pool = { pool_mode: pool.pool_mode, max_prepared_statements: pool.max_prepared_statements,
      default_pool_size: pool.default_pool_size, version: (await admin.unsafe('SHOW VERSION').simple())[0].version };
    checks.push('actual-transaction-pool-and-prepared-statement-settings');
    const start = await stats();
    const plainSql = `SELECT ?::integer AS unprepared_pool_value /* ${input.runId} */`;
    await Connection.usingConnection('plain', () => Connection.transaction(async () => {
      for (let i = 0; i < 20; i++) assert.equal((await Connection.raw(plainSql, [i]))[0].unprepared_pool_value, i);
      const plans = await Connection.raw('SELECT name FROM pg_prepared_statements WHERE statement = ?', [plainSql.replace('?', '$1')]);
      observations.unpreparedStatements = plans.length; assert.equal(plans.length, 0);
    }));
    const afterPlain = await stats();
    assert.equal(Number(afterPlain.total_bind_count), Number(start.total_bind_count), 'prepare:false must not bind named prepared statements.');
    checks.push('unprepared-named-connection-remains-unprepared');

    await migration.up(); migrated = true;
    await Probe.create({ public_id: uuid(1), label: 'first', value: 1 });
    await Probe.create({ public_id: uuid(2), label: 'second', value: 2 });
    await Probe.create({ public_id: uuid(3), label: null, value: 3 });
    await Connection.transaction(async () => {
      for (let i = 0; i < 20; i++) {
        assert.equal((await Connection.raw(target, [i]))[0].prepared_pool_value, i);
        const records = await Probe.query().select('public_id').whereIn('public_id', i % 2 ? [uuid(1)] : [uuid(1), uuid(2)]).orderBy('id').get();
        assert.deepEqual(records.map(row => row.public_id), i % 2 ? [uuid(1)] : [uuid(1), uuid(2)]);
      }
      const plans = await statements(); assert.equal(plans.length, 1); assert.match(plans[0].name, /^PGBOUNCER_/);
      const membership = Probe.query().select('public_id').whereIn('public_id', [uuid(1)]).orderBy('id').toSQL().sql.replace('?', '$1');
      assert(membership.includes('ANY($1)'));
      const arrays = await Connection.raw('SELECT name FROM pg_prepared_statements WHERE statement = ?', [membership]);
      assert.equal(arrays.length, 1, 'Different list sizes must share one server-side statement.');
      observations.backends = { before: await backend() };
    });
    observations.client = { before: await client() };
    checks.push('prepared-raw-and-orm-queries-reuse-server-statements');

    // Hold both real backends, then release only the backend NOT used by the prepared client.
    const holderPids = [];
    for (const holder of blockers) {
      await holder.unsafe('BEGIN'); held.add(holder);
      holderPids.push(Number((await holder.unsafe('SELECT pg_backend_pid() AS pid'))[0].pid));
    }
    assert.equal(new Set(holderPids).size, 2); assert(holderPids.includes(observations.backends.before));
    const released = blockers[holderPids.findIndex(pid => pid !== observations.backends.before)];
    await released.unsafe('COMMIT'); held.delete(released);
    await Connection.transaction(async () => {
      observations.backends.after = await backend();
      assert.notEqual(observations.backends.after, observations.backends.before);
      observations.backends.targetStatementsBeforeSwitchExecution = (await statements()).length;
      assert.equal(observations.backends.targetStatementsBeforeSwitchExecution, 0);
      const beforeBind = await stats();
      assert.equal((await Connection.raw(target, [123]))[0].prepared_pool_value, 123);
      const afterBind = await stats();
      assert.equal(Number(afterBind.total_client_parse_count), Number(beforeBind.total_client_parse_count), 'Reusing the same physical client must not resend Parse for the target statement.');
      assert.equal(Number(afterBind.total_server_parse_count), Number(beforeBind.total_server_parse_count) + 1, 'PgBouncer must prepare the existing client statement on the new backend.');
      observations.backends.targetStatementsAfterSwitchExecution = (await statements()).length;
      assert.equal(observations.backends.targetStatementsAfterSwitchExecution, 1);
    });
    observations.client.after = await client(); assert.equal(observations.client.after, observations.client.before);
    for (const holder of [...held]) { await holder.unsafe('COMMIT'); held.delete(holder); }
    checks.push('same-client-prepared-statement-survives-forced-backend-switch');

    const ids = async query => (await query.select('public_id').orderBy('id').get()).map(row => row.public_id);
    assert.deepEqual(await ids(Probe.query().whereIn('public_id', [])), []);
    assert.deepEqual(await ids(Probe.query().whereIn('public_id', [uuid(1), null])), [uuid(1)]);
    assert.deepEqual(await ids(Probe.query().whereNotIn('label', ['first', null])), []);
    assert.deepEqual(await ids(Probe.query().whereIn('label', ["first'); DROP TABLE " + table + '; --'])), []);
    assert.equal(Number(await Probe.query().count()), 3);
    checks.push('array-bindings-empty-null-uuid-and-hostile-values');

    const innerError = new Error('owned nested rollback');
    await Connection.transaction(async () => {
      await Probe.create({ public_id: uuid(4), label: 'outer', value: 4 });
      await assert.rejects(Connection.transaction(async () => {
        await Probe.create({ public_id: uuid(5), label: 'inner', value: 5 }); throw innerError;
      }), error => error === innerError);
      assert.equal(Number(await Probe.query().where('public_id', uuid(5)).count()), 0);
      await Connection.transaction(async () => { await Probe.query().where('public_id', uuid(4)).update({ value: 40 }); });
    });
    assert.equal((await Probe.query().where('public_id', uuid(4)).firstOrFail()).value, 40);
    const outerError = new Error('owned outer rollback');
    await assert.rejects(Connection.transaction(async () => {
      await Probe.create({ public_id: uuid(6), label: 'rolled back', value: 6 }); throw outerError;
    }), error => error === outerError);
    assert.equal(Number(await Probe.query().where('public_id', uuid(6)).count()), 0);
    checks.push('nested-savepoint-and-outer-rollback-preserve-data');

    const clients = names.filter(name => name.startsWith('parallel_'));
    const parallel = await Promise.all(clients.map((name, index) => Connection.usingConnection(name, () => Connection.transaction(async () => {
      const id = uuid(10 + index);
      await Probe.create({ public_id: id, label: name, value: 10 + index });
      await Connection.transaction(async () => { await Probe.query().where('public_id', id).update({ value: 100 + index }); });
      const row = await Probe.query().where('public_id', id).firstOrFail();
      assert.equal(row.label, name); assert.equal(row.value, 100 + index);
      return { connection: name, backend: await backend(), publicId: id, value: row.value };
    }))));
    assert.equal(parallel.length, 4); assert.equal(new Set(parallel.map(row => row.publicId)).size, 4);
    observations.concurrent = parallel;
    checks.push('concurrent-named-connections-preserve-transaction-values');

    const end = await stats();
    observations.counters = {
      clientParses: Number(end.total_client_parse_count) - Number(afterPlain.total_client_parse_count),
      serverParses: Number(end.total_server_parse_count) - Number(afterPlain.total_server_parse_count),
      binds: Number(end.total_bind_count) - Number(afterPlain.total_bind_count),
    };
    const calls = await Connection.raw('SELECT query, calls, plans, total_plan_time, total_exec_time FROM pg_stat_statements WHERE query LIKE ?', ['SELECT % AS prepared_pool_value%']);
    assert.equal(calls.length, 1); observations.statementCalls = Number(calls[0].calls);
    assert(observations.statementCalls >= 21); observations.postgresStatement = calls[0];
    observations.postgresVersion = (await Connection.raw('SHOW server_version'))[0].server_version;
    checks.push('pool-bind-counters-and-pg-stat-statements-prove-execution');
    return { checks, ...observations };
  } finally {
    for (const holder of held) await holder.unsafe('ROLLBACK').catch(() => {});
    await Promise.all(blockers.map(holder => holder.end({ timeout: 1 })));
    try { if (migrated) await migration.down(); }
    finally { await Connection.disconnect(); await admin.end({ timeout: 1 }); }
  }
}

export async function certify(options) {
  const runId = randomUUID(); const reportDir = join(options.reportDir, runId);
  await mkdir(reportDir, { recursive: true, mode: 0o700 });
  await mkdir(join(testingRoot, 'fixtures'), { recursive: true });
  const scratch = await mkdtemp(join(testingRoot, 'fixtures/pgbouncer-prepared-'));
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(new Error('Prepared pool certification deadline exceeded.')), options.timeout * 1000);
  const { signal } = controller;
  const interrupt = () => controller.abort(new Error('Prepared pool certification interrupted.'));
  process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
  const evidence = { runId, startedAt: new Date().toISOString(), status: 'running', app: options.appDir,
    checks: [], timeline: [], cleanupErrors: [], reportDir };
  const record = stage => evidence.timeline.push({ stage, at: new Date().toISOString() });
  const command = async (args, extra = {}) => {
    const result = await runCommand('docker', args, { signal, timeoutMs: 60000, ...extra });
    return result.stdout.trim();
  };
  const label = `${ownerLabel}=${runId}`;
  const network = `svelar-prepared-${runId}`;
  const pg = `${network}-postgres`; const pool = `${network}-pool`;
  const password = randomUUID().replaceAll('-', ''); const database = 'prepared_proof';
  let installation; let failure;
  try {
    installation = await verifyInstallation(options, scratch, signal);
    evidence.artifact = installation.metadata;
    record('selected-archive-and-physical-installed-package-verified');
    const endpoint = process.env.DOCKER_HOST ?? JSON.parse(await command(['context', 'inspect', '--format', '{{json .Endpoints.docker.Host}}']));
    assert(new URL(endpoint).protocol === 'unix:', 'This proof requires a local Unix-socket Docker daemon.');
    const require = createRequire(join(options.appDir, 'package.json'));
    const postgres = require('postgres');
    const config = poolConfiguration(database, password);
    await writeFile(join(scratch, 'pgbouncer.ini'), config.ini, { mode: 0o644 });
    await writeFile(join(scratch, 'userlist.txt'), config.users, { mode: 0o644 });
    await command(['network', 'create', '--label', label, network]);
    await command(['run', '-d', '--rm', '--label', label, '--name', pg, '--network', network, '--network-alias', 'postgres',
      '--cpus=1', '--memory=512m', '--tmpfs', '/var/lib/postgresql/data:rw', '-e', `POSTGRES_DB=${database}`,
      '-e', 'POSTGRES_USER=svelar', '-e', `POSTGRES_PASSWORD=${password}`, 'postgres:17-alpine',
      'postgres', '-c', 'shared_preload_libraries=pg_stat_statements', '-c', 'pg_stat_statements.track_planning=on']);
    const deadline = Date.now() + 30000;
    for (;;) {
      // The entrypoint's temporary init server accepts Unix sockets before the database exists.
      try { await command(['exec', pg, 'pg_isready', '-h', '127.0.0.1', '-U', 'svelar', '-d', database]); break; }
      catch (error) { if (Date.now() > deadline) throw error; await new Promise(done => setTimeout(done, 250)); }
    }
    await command(['exec', pg, 'psql', '-U', 'svelar', '-d', database, '-v', 'ON_ERROR_STOP=1', '-c', 'CREATE EXTENSION pg_stat_statements']);
    record('owned-postgres-ready-with-pg-stat-statements');
    await command(['run', '-d', '--rm', '--label', label, '--name', pool, '--network', network, '--cpus=1', '--memory=128m',
      '--publish', '127.0.0.1::6432', '--mount', `type=bind,src=${join(scratch, 'pgbouncer.ini')},dst=/etc/pgbouncer/pgbouncer.ini,readonly`,
      '--mount', `type=bind,src=${join(scratch, 'userlist.txt')},dst=/etc/pgbouncer/userlist.txt,readonly`, 'edoburu/pgbouncer:v1.25.1-p0']);
    const mapping = await command(['port', pool, '6432/tcp']);
    assert(/^127\.0\.0\.1:\d+$/.test(mapping)); const port = Number(mapping.split(':')[1]);
    assert(port > 1024 && ![3000, 5432, 6432, 6379, 5330].includes(port));
    evidence.port = port;
    evidence.images = [];
    for (const name of [pg, pool]) {
      const value = JSON.parse(await command(['inspect', '--format', '{{json .}}', name]));
      assert.equal(value.Config.Labels[ownerLabel], runId);
      evidence.images.push({ container: name, configuredImage: value.Config.Image, imageId: value.Image });
    }
    const url = `postgres://svelar:${password}@127.0.0.1:${port}/${database}`;
    for (;;) {
      const client = postgres(url, { prepare: false, max: 1, connect_timeout: 1 });
      try { await client.unsafe('SELECT 1'); break; }
      catch (error) { if (Date.now() > deadline) throw error; await new Promise(done => setTimeout(done, 250)); }
      finally { await client.end({ timeout: 1 }); }
    }
    record('owned-transaction-pool-ready-on-nondefault-loopback-port');
    const input = { appManifest: join(options.appDir, 'package.json'), url, adminUrl: url.replace(`/${database}`, '/pgbouncer'), database, runId };
    const runner = join(scratch, 'proof.mjs');
    await writeFile(runner, `const input = JSON.parse(process.env.SVELAR_PREPARED_PROOF);\nconst result = await (${installedProof.toString()})(input);\nconsole.log('PREPARED_POOL_PROOF ' + JSON.stringify(result));\n`);
    const result = await runCommand(process.execPath, [runner], { cwd: options.appDir, signal, timeoutMs: 60000,
      env: { ...process.env, SVELAR_PREPARED_PROOF: JSON.stringify(input) } });
    await writeEvidence(reportDir, 'proof.log', result.stdout + '\n' + result.stderr);
    const lines = result.stdout.split('\n').filter(line => line.startsWith('PREPARED_POOL_PROOF '));
    assert.equal(lines.length, 1); evidence.proof = JSON.parse(lines[0].slice('PREPARED_POOL_PROOF '.length));
    assertProof(evidence.proof); evidence.checks = evidence.proof.checks;
    record('all-eight-installed-package-pool-checks-passed');
    await comparePackageFiles(installation.archiveRoot, installation.packageRoot, installation.files, signal);
    const sha = bytes => createHash('sha256').update(bytes).digest('hex');
    assert.equal(sha(await readFile(join(options.appDir, 'package.json'))), installation.metadata.appManifestSha256);
    assert.equal(sha(await readFile(join(options.appDir, 'package-lock.json'))), installation.metadata.lockSha256);
    evidence.selectedAppAndInstalledCoreUnchanged = true;
    record('selected-app-manifest-lock-and-core-files-reverified-unchanged');
  } catch (error) {
    failure = error; evidence.failure = { message: error.message, stack: error.stack };
    if (error.stdout || error.stderr) await writeEvidence(reportDir, 'proof-failure.log', `${error.stdout ?? ''}\n${error.stderr ?? ''}`);
  } finally {
    clearTimeout(timer);
    process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt);
    for (const name of [pool, pg]) {
      try { const result = await runCommand('docker', ['logs', '--tail', '100', name], { timeoutMs: 10000 });
        await writeEvidence(reportDir, `${name === pool ? 'pgbouncer' : 'postgres'}.log`, result.stdout + '\n' + result.stderr); } catch {}
    }
    try { await cleanupOwned('docker', runId); }
    catch (error) { evidence.cleanupErrors.push(error.message); }
    for (const [kind, args] of [['containers', ['ps', '-a', '-q']], ['networks', ['network', 'ls', '-q']], ['volumes', ['volume', 'ls', '-q']]]) {
      try {
        const result = await runCommand('docker', [...args, '--filter', `label=${label}`], { timeoutMs: 10000 });
        assert.equal(result.stdout.trim(), '', `Owned ${kind} remain after cleanup.`);
      } catch (error) { evidence.cleanupErrors.push(error.message); }
    }
    try { await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
    catch (error) { evidence.cleanupErrors.push(error.message); }
    evidence.status = !failure && !evidence.cleanupErrors.length ? 'passed' : 'failed';
    evidence.finishedAt = new Date().toISOString(); record('owned-resources-cleaned-and-result-recorded');
    await writeEvidence(reportDir, 'report.json', evidence);
    await writeEvidence(reportDir, 'timeline.md', '# PgBouncer Prepared Statement Verification\n\n'
      + evidence.timeline.map(item => `- ${item.at}: ${item.stage}`).join('\n')
      + `\n\nResult: ${evidence.status}. Selected app files were not edited.\n`);
  }
  console.log(`PgBouncer prepared certification: ${evidence.status}; ${join(reportDir, 'report.json')}`);
  if (failure || evidence.cleanupErrors.length) throw failure ?? new Error(evidence.cleanupErrors.join('\n'));
  return evidence;
}

if (process.argv[1] && resolve(process.argv[1]) === script) {
  try { await certify(parseOptions(process.argv.slice(2))); }
  catch (error) { console.error(error.stack ?? error); process.exitCode = 1; }
}
