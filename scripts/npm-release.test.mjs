import assert from 'node:assert/strict';
import test from 'node:test';
import { releaseVersion } from './npm-release.mjs';

const previous = { name: '@beeblock/svelar', version: '0.8.0' };
const manifest = {
  name: previous.name, version: '0.8.1',
  repository: { url: 'git+https://github.com/beeblock/svelar.git' },
};
const registry = { 'dist-tags.latest': '0.8.0', versions: ['0.8.0'] };
const check = (version, metadata = registry) =>
  releaseVersion(previous, { ...manifest, version }, { version }, metadata);

test('accepts stable patch, minor and major increases and compares numeric components', () => {
  for (const version of ['0.8.1', '0.10.0', '1.0.0']) {
    assert.deepEqual(check(version), { version, latest: '0.8.0' });
  }
});

test('rejects unchanged versions, rollbacks and prereleases on latest', () => {
  for (const version of ['0.8.0', '0.7.9', '0.9.0-rc.1', '0.8.2+build', 'v0.8.2', '0.8.2\n', undefined]) {
    assert.throws(() => check(version));
  }
});

test('refuses an already uploaded version even if tagged separately', () => {
  assert.throws(() => check('0.8.1', { ...registry, versions: ['0.8.0', '0.8.1'] }), /already published/);
});

test('fails closed when registry data is incomplete or ahead of main', () => {
  assert.throws(() => check('0.8.1', {}), /current npm release/);
  assert.throws(() => check('0.8.1', { ...registry, versions: [] }), /current npm release/);
  assert.throws(() => check('0.8.1', { 'dist-tags.latest': '0.8.2', versions: ['0.8.2'] }), /backwards/);
});

test('only releases the public core with a matching lockfile', () => {
  for (const change of [{ private: true }, { name: '@beeblock/svelar-stripe' }, { repository: {} }]) {
    assert.throws(() => releaseVersion(previous, { ...manifest, ...change }, manifest, registry), /public/);
  }
  assert.throws(() => releaseVersion(previous, manifest, previous, registry), /lock/);
});
