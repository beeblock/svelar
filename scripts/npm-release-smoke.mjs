import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { extractSmokeArtifact, validateTarballPath, verifySmokeArtifact } from './release-smoke.mjs';
import { runCommand } from './runtime-certification.mjs';
import { packageName, verifyInstallation } from './scheduler-installed-process-certification.mjs';

const json = path => JSON.parse(readFileSync(path, 'utf8'));
const apps = resolve(import.meta.dirname, '../../svelar-testing-area/apps');

export function checkCpuBudget(report) {
  assert.equal(report.status, 'complete');
  assert.equal(report.comparisons.length, 5);
  for (const result of report.comparisons) {
    const prior = result.baseline.cpuUsPerOperation;
    const next = result.candidate.cpuUsPerOperation;
    for (const { min, median, max } of [prior, next]) {
      assert(min > 0 && min <= median && median <= max && Number.isFinite(max), 'Invalid CPU sample summary');
    }
    const ratio = next.median / prior.median;
    console.log('[CPU] %s: %s x prior median', result.case, ratio.toFixed(3));
    // A noisy shared runner is not evidence of a sustained regression.
    assert(ratio <= 1.25 || next.min <= prior.max, 'CPU budget exceeded for ' + result.case);
  }
}

export async function smokeCandidate(tarball, version, integrity, { run = runCommand, parent = apps, baseline } = {}) {
  tarball = validateTarballPath(tarball);
  const bytes = readFileSync(tarball);
  assert.equal('sha512-' + createHash('sha512').update(bytes).digest('base64'), integrity, 'Candidate integrity mismatch');
  const expectedSha256 = createHash('sha256').update(bytes).digest('hex');
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, CI: 'true', RAYON_NUM_THREADS: '2', GOMAXPROCS: '2' };
  const { stdout } = await run('npm', ['--version'], { env, timeoutMs: 15000 });
  assert.equal('npm@' + stdout.trim(), json(new URL('../package.json', import.meta.url)).packageManager, 'Use the pinned npm version');

  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(realpathSync(parent), 'release-'));
  try {
    const artifact = extractSmokeArtifact(tarball, { temporaryRoot: root });
    assert.equal(artifact.sha256, expectedSha256, 'Candidate changed before extraction');
    assert.equal(artifact.manifest.version, version, 'Candidate version mismatch');
    for (const [layout, validation] of [['ddd', 'zod'], ['flat', 'valibot']]) {
      const name = layout + '-' + validation;
      const appDir = join(root, name);
      const appEnv = { ...env, DB_DRIVER: 'sqlite', DB_PATH: join(appDir, 'database.db') };
      const step = (command, args, mode, cwd = appDir) => {
        console.log('[%s] %s %s', name, command, args.join(' '));
        const stepEnv = mode ? { ...appEnv, NODE_ENV: mode, APP_ENV: mode } : appEnv;
        return run(command, args, { cwd, env: stepEnv, timeoutMs: 300000, stream: true });
      };
      verifySmokeArtifact(artifact);
      const args = [artifact.cliPath, 'new', name, '--no-install', '--validation=' + validation];
      if (layout === 'flat') args.push('--flat');
      await step(process.execPath, args, undefined, root);
      assert.equal(json(join(appDir, 'svelar.validation.json')).validation, validation);
      const model = layout === 'flat' ? 'models/User.ts' : 'modules/auth/domain/models/User.ts';
      assert(existsSync(join(appDir, 'src/lib', model)), 'Missing ' + layout + ' user model');

      // Keep all scaffold defaults except the dependency on the not-yet-published version.
      const path = join(appDir, 'package.json');
      const manifest = json(path);
      assert.equal(manifest.dependencies[packageName], '^' + version);
      const pin = 'file:' + relative(appDir, tarball);
      manifest.dependencies[packageName] = pin;
      writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n');

      const cli = join(appDir, 'node_modules/.bin/svelar');
      const verify = async () => {
        assert.equal(json(path).dependencies[packageName], pin, 'App no longer pins the candidate');
        const scratch = mkdtempSync(join(root, 'verify-'));
        const { packageRoot } = await verifyInstallation({ appDir, tarball, expectedSha256 }, scratch);
        assert.equal(packageRoot, join(appDir, 'node_modules', packageName), 'Core must be installed inside this app');
        assert.equal(realpathSync(cli), join(packageRoot, relative(artifact.packageRoot, artifact.cliPath)));
      };
      await step('npm', ['install', '--no-audit', '--no-fund']);
      await verify();
      await step('npm', ['run', 'ui:install']);
      await verify(); // ui:install runs npm again.
      await step(cli, ['migrate'], 'development');
      await step(cli, ['seed:run'], 'development');
      await step(join(appDir, 'node_modules/.bin/svelte-check'), ['--tsconfig', './tsconfig.json']);
      await step('npm', ['run', 'test', '--', '--maxWorkers=1', '--no-file-parallelism'], 'test');
      await step('npm', ['run', 'build'], 'production');
      await verify();
      if (baseline && layout === 'ddd') {
        assert.match(baseline, /^\d+\.\d+\.\d+$/);
        const prior = join(root, 'baseline');
        mkdirSync(prior);
        writeFileSync(join(prior, 'package.json'), JSON.stringify({
          private: true, dependencies: { ...manifest.dependencies, [packageName]: baseline },
          devDependencies: manifest.devDependencies, overrides: manifest.overrides,
        }));
        await step('npm', ['install', '--no-audit', '--no-fund'], undefined, prior);
        assert.equal(json(join(prior, 'node_modules', packageName, 'package.json')).version, baseline);
        const output = join(root, 'cpu.json');
        await step(process.execPath, [join(import.meta.dirname, 'benchmark-superapp-performance.mjs'),
          '--baseline', join(prior, 'package.json'), '--candidate', path, '--output', output]);
        checkCpuBudget(json(output));
        await verify();
      }
    }
    verifySmokeArtifact(artifact);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (import.meta.main) {
  const [, , tarball, version, integrity, baseline] = process.argv;
  await smokeCandidate(tarball, version, integrity, { baseline });
}
