import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { regressions, surface } from './public-api-compatibility.mjs';

const entry = { types: './dist/index.d.ts', import: './dist/index.js' };
const mappings = {
  '.': entry,
  './alias': { types: './dist/lib/api.d.ts', import: './dist/lib/api.js' },
  './ui/*': { svelte: './src/ui/*' },
  './package.json': './package.json',
};
const barrel = 'export * from "./lib/api.js"; export { Model as Entity } from "./lib/api.js";';
const api = 'export class Model {} export interface Data {} export const limit = 5;';

function tree(index = barrel, module = api, exports = mappings) {
  return new Map([
    ['package.json', JSON.stringify({ exports })],
    ['tsup.config.ts', "export default defineConfig({ entry: { index: 'src/index.ts', 'lib/api': 'src/lib/api.ts' } });"],
    ['src/index.ts', index],
    ['src/lib/api.ts', module],
    ['src/ui/Button.svelte', '<button/>'],
  ]);
}

const baseline = surface(tree());

test('resolves direct, aliased and star exports per subpath, including both class meanings', () => {
  assert.deepEqual(baseline.entries['.'], {
    conditions: entry, values: ['Entity', 'Model', 'limit'], types: ['Data', 'Entity', 'Model'],
  });
  assert.deepEqual(baseline.entries['./alias'].values, ['Model', 'limit']);
  assert.deepEqual(regressions(baseline, surface(tree(barrel, api + ' export type Extra = number;'))), []);
});

test('a surviving subpath does not mask removal of a value or type from the root', () => {
  const current = surface(tree('export { Model, Model as Entity } from "./lib/api.js";'));
  assert.deepEqual(regressions(baseline, current), ['.: missing values: limit', '.: missing types: Data']);
});

test('type-only named and star re-exports no longer expose runtime classes', () => {
  const current = surface(tree('export type * from "./lib/api.js"; export { type Model as Entity } from "./lib/api.js";'));
  assert.deepEqual(regressions(baseline, current), ['.: missing values: Entity, Model, limit']);
});

test('a replacement value cannot hide loss of the class type', () => {
  const current = surface(tree(barrel, api.replace('class Model {}', 'const Model = {};')));
  assert.deepEqual(regressions(baseline, current), ['.: missing types: Entity, Model', './alias: missing types: Model']);
});

test('protects mapped conditions, literal package exports and concrete wildcard targets', () => {
  const files = tree(barrel, api, {
    '.': { import: entry.import }, './ui/*': { svelte: './src/views/*' },
  });
  files.delete('src/ui/Button.svelte');
  files.set('src/views/Card.svelte', '<div/>');
  assert.deepEqual(regressions(baseline, surface(files)), [
    '.: expected types -> ./dist/index.d.ts', './alias: missing subpath',
    './ui/*: expected svelte -> ./src/ui/*', './ui/Button.svelte: missing subpath',
    './package.json: missing subpath',
  ]);
});

test('condition order matters even when the target paths have not changed', () => {
  const prior = { entries: { './ui': { conditions: { svelte: './src/ui.ts', import: './src/ui.ts' } } } };
  const swapped = { import: './src/ui.ts', svelte: './src/ui.ts' };
  const shadowed = { default: './fallback.js', ...prior.entries['./ui'].conditions };
  for (const conditions of [swapped, shadowed]) {
    const errors = regressions(prior, { entries: { './ui': { conditions } } });
    assert.match(errors[0], /changed condition priority/);
  }
});

test('missing build entries and unresolved exports fail closed', () => {
  const files = tree();
  files.set('tsup.config.ts', 'export default defineConfig({ entry: {} });');
  assert.throws(() => surface(files), /Missing tsup entry/);
  assert.throws(() => surface(tree('export { Model } from "./missing.js";')), /Unresolved export/);
});

test('the checked-in release includes root, nested, renamed and Svelte entries', () => {
  const release = JSON.parse(readFileSync(new URL('./fixtures/core-api-0.8.2.json', import.meta.url)));
  assert.equal(release.version, '0.8.2');
  assert.equal(Object.keys(release.entries).length, 92);
  assert.ok(release.entries['.'].values.includes('Model'));
  assert.ok(release.entries['./orm'].types.includes('ModelAttributes'));
  assert.ok(release.entries['./validation/valibot'].values.includes('v'));
  assert.equal(release.entries['./dates'].conditions.import, './dist/support/date.js');
  assert.ok(release.entries['./ui'].values.includes('Button'));
  assert.ok(release.entries['./ui/Button.svelte']);
});
