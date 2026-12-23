import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { assertProof, installedProof, parseOptions, poolConfiguration, requiredChecks } from './pgbouncer-prepared-certification.mjs';

const args = ['--tarball=/owned/core.tgz', '--expected-sha256=' + 'a'.repeat(64), '--report-dir=/owned/reports'];

test('requires an immutable archive, exact hash and bounded explicit options', () => {
  assert.equal(parseOptions(args).timeout, 180);
  assert.equal(parseOptions([...args, '--timeout=60']).timeout, 60);
  for (const invalid of [[], ['--tarball=x.tgz'], [...args, '--timeout=0'], [...args, '--timeout=601'],
    [...args, '--timeout=NaN'], [...args, '--force=true'], [...args, 'toString=x'], [...args, '--tarball=other.tgz'], [...args, '--timeout']]) {
    assert.throws(() => parseOptions(invalid));
  }
});

test('does not write reports inside the selected existing app', () => {
  assert.throws(() => parseOptions([...args, '--app-dir=/owned/app', '--report-dir=/owned/app/reports']));
  assert.throws(() => parseOptions([...args, '--app-dir=/owned/app', '--report-dir=/owned/app']));
  assert.equal(parseOptions([...args, '--app-dir=/owned/app', '--report-dir=/owned/app-other']).reportDir, '/owned/app-other');
});

test('pool configuration explicitly enables transaction prepared support with exactly two backends', () => {
  const config = poolConfiguration('owned_proof', 'a'.repeat(32));
  assert.match(config.ini, /^owned_proof = host=postgres port=5432 dbname=owned_proof$/m);
  assert.match(config.ini, /^pool_mode = transaction$/m);
  assert.match(config.ini, /^max_prepared_statements = 200$/m);
  assert.match(config.ini, /^default_pool_size = 2$/m);
  assert.match(config.ini, /^reserve_pool_size = 0$/m);
  assert.throws(() => poolConfiguration('bad\n[pgbouncer]', 'a'.repeat(32)));
  assert.throws(() => poolConfiguration('owned_proof', 'bad"\npassword'));
});

function proof() {
  return { checks: [...requiredChecks], pool: { pool_mode: 'transaction', max_prepared_statements: '200', default_pool_size: '2' },
    client: { before: '0xc1e17', after: '0xc1e17' },
    backends: { before: 10, after: 11, targetStatementsBeforeSwitchExecution: 0, targetStatementsAfterSwitchExecution: 1 },
    unpreparedStatements: 0, counters: { clientParses: 15, serverParses: 18, binds: 100 }, statementCalls: 21 };
}

test('acceptance requires actual switching on the same client and real prepared/bind counters', () => {
  assertProof(proof());
  for (const change of [
    r => { r.checks.pop(); }, r => { r.checks.push(r.checks[0]); },
    r => { r.pool.pool_mode = 'session'; }, r => { r.pool.max_prepared_statements = '0'; },
    r => { r.pool.default_pool_size = '1'; }, r => { r.client.after = 'replacement'; },
    r => { delete r.client.before; delete r.client.after; }, r => { r.backends.after = undefined; },
    r => { r.backends.after = 10; }, r => { r.backends.targetStatementsBeforeSwitchExecution = 1; },
    r => { r.backends.targetStatementsAfterSwitchExecution = 0; }, r => { r.unpreparedStatements = 1; },
    r => { r.counters.clientParses = 0; }, r => { r.counters.serverParses = 0; },
    r => { r.counters.binds = 0; }, r => { r.counters.clientParses = 100; },
    r => { r.statementCalls = 0; },
  ]) { const value = proof(); change(value); assert.throws(() => assertProof(value)); }
});

test('the isolated installed proof compiles without importing or mocking the app SDK', () => {
  const result = spawnSync(process.execPath, ['--input-type=module', '--check'], {
    input: `const proof = (${installedProof.toString()});`, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
});
