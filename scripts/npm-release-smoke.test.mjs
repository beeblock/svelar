import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { checkCpuBudget, smokeCandidate } from './npm-release-smoke.mjs';
import { mysqlFixtureKey, postgresFixtureQuery, smokeTestFlags } from './release-smoke.mjs';

test('only disposable MySQL fixtures extend the schema setup deadline, not the test timeout', () => {
  assert.deepEqual(smokeTestFlags({ db: 'mysql', ownedDatabase: true }), ['--maxWorkers=1', '--hookTimeout=90000']);
  for (const target of [{ db: 'mysql' }, { db: 'sqlite' }, { db: 'postgres', ownedDatabase: true }]) {
    assert.deepEqual(smokeTestFlags(target), ['--maxWorkers=1']);
  }
});

test('Postgres readiness requires a real TCP query against the app database, including through PgBouncer', () => {
  for (const [host, port, cmd] of [
    ['127.0.0.1', '5432', postgresFixtureQuery()],
    ['pool', '6432', postgresFixtureQuery('SELECT 1', 'pool', 6432)],
  ]) {
    assert.match(cmd[2], /PGPASSWORD="\$POSTGRES_PASSWORD".*exec psql "\$@"/);
    for (const [flag, expected] of Object.entries({
      '-h': host, '-p': port, '-U': 'svelar', '-d': 'svelar_db', '-v': 'ON_ERROR_STOP=1', '-c': 'SELECT 1',
    })) assert.equal(cmd[cmd.indexOf(flag) + 1], expected);
  }
});

test('only a trusted MySQL public PEM may cross the fixture environment boundary', () => {
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = publicKey.export({ format: 'pem', type: 'spki' });
  assert.equal(mysqlFixtureKey(pem), pem.trim());
  assert.equal(mysqlFixtureKey(pem + '\0'), pem.trim());
  assert.throws(() => mysqlFixtureKey(pem.replace('\n', '\n\0')));
  assert.throws(() => mysqlFixtureKey(''));
  assert.throws(() => mysqlFixtureKey('-----BEGIN PUBLIC KEY-----\ninvalid\n-----END PUBLIC KEY-----'));
});

test('CPU guard requires a large non-overlapping regression, and rejects malformed measurements', () => {
  const sample = (min, median, max) => ({ cpuUsPerOperation: { min, median, max } });
  const check = next => checkCpuBudget({ status: 'complete', comparisons: Array(5).fill({
    case: 'fixture', baseline: sample(8, 10, 12), candidate: next,
  }) });
  check(sample(12, 14, 15));
  check(sample(12.1, 12.5, 13));
  assert.throws(() => check(sample(13, 14, 15)), /budget exceeded/);
  assert.throws(() => check(sample(0, 0, 0)), /Invalid CPU/);
});

const core = '@beeblock/svelar';
const version = '1.2.3';
const write = (path, data) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data));
};

// Exercise real extraction, version/registry preflight and installed-file verification without installing dependencies.
function fixture(t, afterStep = () => {}) {
  const parent = mkdtempSync(join(realpathSync(tmpdir()), 'candidate-'));
  let root;
  t.after(() => {
    try { if (root) assert(!existsSync(root), 'Runner leaked the generated apps'); }
    finally { rmSync(parent, { recursive: true, force: true }); }
  });
  const source = join(parent, 'package');
  write(join(source, 'package.json'), {
    name: core, version, type: 'module', bin: { svelar: './bin.js' },
    exports: { './package.json': './package.json', './cli': { import: './cli.js' } },
  });
  write(join(source, 'bin.js'), "console.log('Svelar v1.2.3')");
  write(join(source, 'cli.js'), "export const builtinCommandNames = ['new', 'update'];");
  const tarball = join(parent, 'svelar.tgz');
  execFileSync('tar', ['-czf', tarball, '-C', parent, 'package']);
  const integrity = 'sha512-' + createHash('sha512').update(readFileSync(tarball)).digest('base64');
  const commands = [];
  const run = async (command, args, { cwd, env, timeoutMs }) => {
    assert(timeoutMs > 0 && timeoutMs <= 300000);
    assert.equal(env.RAYON_NUM_THREADS, '2');
    assert.equal(env.APP_ENV, env.NODE_ENV);
    assert.equal(env.GITHUB_OUTPUT, undefined);
    if (command === 'npm' && args[0] === '--version') return { stdout: '11.21.3\n' };
    if (command === process.execPath) {
      root = cwd;
      assert.equal(readFileSync(args[0], 'utf8'), readFileSync(join(source, 'bin.js'), 'utf8'));
      const app = join(root, args[2]);
      write(join(app, 'package.json'), { dependencies: { [core]: '^' + version } });
      write(join(app, 'svelar.validation.json'), { validation: args[4].split('=')[1] });
      write(join(app, 'src/lib', args.includes('--flat') ? 'models/User.ts' : 'modules/auth/domain/models/User.ts'), '');
      commands.push(args.slice(1).join(' '));
      return;
    }
    const installed = join(cwd, 'node_modules', core);
    if (args[0] === 'install') {
      const resolved = JSON.parse(readFileSync(join(cwd, 'package.json'))).dependencies[core];
      cpSync(source, installed, { recursive: true });
      mkdirSync(join(cwd, 'node_modules/.bin'));
      symlinkSync(join(installed, 'bin.js'), join(cwd, 'node_modules/.bin/svelar'));
      write(join(cwd, 'package-lock.json'), { packages: { ['node_modules/' + core]: { version, resolved, integrity } } });
    }
    const step = [basename(command), ...args].join(' ');
    commands.push(step + (env.NODE_ENV ? ' ' + env.NODE_ENV : ''));
    afterStep(step, installed, tarball);
  };
  return { commands, start: (sri = integrity) => smokeCandidate(tarball, version, sri, { parent, run }) };
}

test('checks both layouts sequentially with development seeding and production builds', async t => {
  const { start, commands } = fixture(t);
  await start();
  const checks = ['npm install --no-audit --no-fund', 'npm run ui:install', 'svelar migrate development',
    'svelar seed:run development', 'svelte-check --tsconfig ./tsconfig.json',
    'npm run test -- --maxWorkers=1 --no-file-parallelism test', 'npm run build production'];
  assert.deepEqual(commands, [
    'new ddd-zod --no-install --validation=zod', ...checks,
    'new flat-valibot --no-install --validation=valibot --flat', ...checks,
  ]);
});

test('rejects wrong pack output before executing the candidate', async t => {
  const { start, commands } = fixture(t);
  await assert.rejects(start('sha512-wrong'), /Candidate integrity mismatch/);
  assert.deepEqual(commands, []);
});

test('rejects an unexpected archive in the install lock before UI generation', async t => {
  const { start, commands } = fixture(t, (step, installed) => {
    if (step === 'npm install --no-audit --no-fund') {
      write(join(installed, '../../../package-lock.json'), { packages: {
        ['node_modules/' + core]: { version, integrity: 'sha512-wrong' },
      } });
    }
  });
  await assert.rejects(start(), /Lock integrity differs/);
  assert.equal(commands.at(-1), 'npm install --no-audit --no-fund');
});

test('rejects modified installed code after UI installation even with a matching lock', async t => {
  const { start, commands } = fixture(t, (step, installed) => {
    if (step === 'npm run ui:install') write(join(installed, 'cli.js'), 'changed');
  });
  await assert.rejects(start(), /Installed artifact mismatch/);
  assert.equal(commands.at(-1), 'npm run ui:install');
});

test('fails closed if the upload archive changes during build', async t => {
  const { start } = fixture(t, (step, installed, tarball) => {
    if (step === 'npm run build') write(tarball, 'changed');
  });
  await assert.rejects(start(), /Tarball differs/);
});

test('a failing generated command stops the gate and unwinds the owned directory', async t => {
  const { start, commands } = fixture(t, step => {
    if (step === 'svelar seed:run') throw new Error('seed failed');
  });
  await assert.rejects(start(), /seed failed/);
  assert.equal(commands.at(-1), 'svelar seed:run development');
});
