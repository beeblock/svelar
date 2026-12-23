import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import semver from 'semver';
import { extractSmokeArtifact, verifySmokeArtifact } from './release-smoke.mjs';

const core = '@beeblock/svelar';
const registry = '--registry=https://registry.npmjs.org';
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const npm = (...args) => execFileSync('npm', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

export function releaseVersion(previous, manifest, locked, metadata) {
  const { name, version } = manifest;
  if (name !== core || previous.name !== core || manifest.private ||
      manifest.repository?.url !== 'git+https://github.com/beeblock/svelar.git') {
    throw new Error('Expected the public beeblock/svelar core package.');
  }
  if (locked?.version !== version) throw new Error('Update the core version in package-lock.json too.');
  if (!semver.valid(version) || semver.valid(version) !== version || semver.prerelease(version)) {
    throw new Error('Only an exact stable version can be published to latest.');
  }
  const latest = metadata['dist-tags.latest'];
  if (!semver.valid(latest) || semver.valid(latest) !== latest ||
      !Array.isArray(metadata.versions) || !metadata.versions.includes(latest)) {
    throw new Error('Cannot determine the current npm release.');
  }
  if (!semver.gt(version, previous.version)) throw new Error('Core version must increase on main.');
  if (metadata.versions.includes(version)) throw new Error(core + '@' + version + ' is already published.');
  if (!semver.gt(version, latest)) throw new Error('Refusing to move npm latest backwards.');
  return { version, latest };
}

export function packCore(directory, version) {
  const [packed] = JSON.parse(npm('pack', '-w', 'packages/svelar', '--ignore-scripts', '--json', '--pack-destination', directory));
  const path = join(directory, 'svelar.tgz');
  renameSync(join(directory, packed.filename), path);
  const artifact = extractSmokeArtifact(path);
  try {
    if (artifact.manifest.version !== version) throw new Error('Packed core version changed.');
    const integrity = 'sha512-' + createHash('sha512').update(readFileSync(path)).digest('base64');
    if (packed.integrity !== integrity) throw new Error('Pack integrity mismatch.');
    npm('publish', path, '--dry-run', '--ignore-scripts', '--access=public', '--tag=latest', registry);
    verifySmokeArtifact(artifact);
    return integrity;
  } finally {
    artifact.cleanup();
  }
}

if (import.meta.main) {
  const { RUNNER_TEMP, GITHUB_OUTPUT } = process.env;
  const { version, latest } = releaseVersion(
    json(join(RUNNER_TEMP, 'previous.json')),
    json('packages/svelar/package.json'),
    json('package-lock.json').packages['packages/svelar'],
    JSON.parse(npm('view', core, 'dist-tags.latest', 'versions', '--json', '--prefer-online', registry)),
  );
  const integrity = packCore(RUNNER_TEMP, version);
  appendFileSync(GITHUB_OUTPUT, `version=${version}\nlatest=${latest}\nintegrity=${integrity}\n`);
}
