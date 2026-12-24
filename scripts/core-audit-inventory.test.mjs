import assert from 'node:assert/strict';
import test from 'node:test';
import { inventory, references } from './core-audit-inventory.mjs';

test('classifies literal references without treating generated source or comments as imports', () => {
  const refs = references('tests/example.test.ts', [
    "// import { Queue } from '../src/queue';",
    "const fixture = \"import { Job } from '../src/queue';\";",
    "import type { A } from 'a';",
    "import { type B } from 'b';",
    "import { type C, D } from 'c';",
    "type E = import('e').E;",
    "await import('f');",
    "require('g');",
    "await import(path);",
    "other.require('x');",
  ].join('\n'));
  assert.deepEqual(refs.map(r => [r.specifier, r.kind, r.line]), [
    ['a', 'type', 3], ['b', 'type', 4], ['c', 'static', 5],
    ['e', 'type', 6], ['f', 'dynamic', 7], ['g', 'require', 8],
  ]);
});

test('maps real tsup entries, public aliases, source exports and distinct importing suites', () => {
  const report = inventory();
  const byName = new Map(report.modules.map(row => [row.name, row]));
  assert.ok(byName.get('support').exports.includes('./dates'));
  assert.ok(byName.get('ui').exports.includes('./ui/*'));
  assert.ok(byName.get('cli').entries.includes('dist/cli/bin.js'));
  assert.ok(byName.get('auth').imports.includes('tests/auth-recovery.test.ts'));
  assert.equal(report.modules.reduce((n, row) => n + row.files, 0), report.sourceFiles);
  for (const row of report.modules) {
    const tests = [...row.imports, ...row.typeOnly];
    assert.equal(new Set(tests).size, tests.length);
  }
  for (const row of report.tests) {
    assert.equal(row.classification === 'no-direct-link', row.links.length === 0);
  }
});
