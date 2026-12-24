import { execSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_COMMANDS } from '../src/cli/BuiltinCommands.js';
import { Cli } from '../src/cli/Cli.js';
import { featureDependencies, InstallFeatureCommand } from '../src/cli/commands/InstallFeatureCommand.js';

vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execSync: vi.fn(),
}));

const core = { '@beeblock/svelar': '^0.8.0' };
const manifest = JSON.stringify({ name: 'app', dependencies: core });
let root: string;
let app: string;
const read = (file: string) => readFileSync(join(app, file), 'utf8');
const write = (file: string, content: string) => writeFileSync(join(app, file), content);

describe('project-local feature installers', () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'svelar-feature-'));
    app = join(root, 'app');
    mkdirSync(join(app, 'src'), { recursive: true });
    write('package.json', manifest);
    write('.env', 'S3_SECRET_KEY=private');
    write('src/app.ts', 'throw new Error("must not bootstrap");');
    vi.spyOn(process, 'cwd').mockReturnValue(app);
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(execSync).mockReset();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });

  it.each([
    ['search', { meilisearch: '^0.64.2' }, '# MEILISEARCH_HOST=http://localhost:7700'],
    ['storage', { '@aws-sdk/client-s3': '^3.1150.0', '@aws-sdk/s3-request-presigner': '^3.1150.0' }, '# STORAGE_DISK=s3'],
    ['pdf', { pdfkit: '^0.18.0' }, '# PDF_DRIVER=pdfkit'],
    ['queue', { ioredis: '^5.11.1', bullmq: '^6.9.0' }, '# QUEUE_DRIVER=redis'],
  ] as const)('registers install:%s with real CLI flags and adds only the requested dependencies', async (feature, deps, sample) => {
    expect(featureDependencies[feature]).toEqual(deps);
    const name = `install:${feature}`;
    const commands = BUILTIN_COMMANDS.filter(Command => new Command().name === name);
    expect(commands).toHaveLength(1);
    const cli = new Cli().register(commands[0]);
    await cli.run([name, '--dry-run']);
    expect(read('package.json')).toBe(manifest);
    expect(existsSync(join(app, '.env.example'))).toBe(false);
    expect(execSync).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining(Object.keys(deps)[0]));
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Would run npm install'));

    await cli.run([name, '--no-install']);
    expect(execSync).not.toHaveBeenCalled();
    expect(JSON.parse(read('package.json'))).toEqual({ name: 'app', dependencies: { ...core, ...deps } });
    expect(read('.env.example')).toContain(sample);
    expect(read('.env.example').trim().split('\n').every(line => line.startsWith('# '))).toBe(true);
    expect(read('.env')).toBe('S3_SECRET_KEY=private');
    expect(read('src/app.ts')).toBe('throw new Error("must not bootstrap");');
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain('private');
  });

  it('preserves ranges and configuration, appends only missing samples, and does not rerun npm on a no-op', async () => {
    const pkg = { devDependencies: { ...core, ioredis: '~5.0.0' }, scripts: { prepare: 'custom' }, overrides: { x: '1' } };
    write('package.json', JSON.stringify(pkg, null, '\t').replaceAll('\n', '\r\n') + '\r\n');
    const original = '# QUEUE_DRIVER=database\r\nexport REDIS_HOST = custom\r\nREDIS_PORT=5000';
    write('.env.example', original);
    const command = new InstallFeatureCommand('queue');
    await command.handle([], {});
    expect(execSync).toHaveBeenCalledWith('npm install', { cwd: app, stdio: 'inherit' });
    const installed = read('package.json');
    expect(JSON.parse(installed)).toEqual({ ...pkg, dependencies: { bullmq: '^6.9.0' } });
    expect(installed).toContain('\r\n\t"dependencies"');
    const expected = original + '\r\n# REDIS_PASSWORD=\r\n';
    expect(read('.env.example')).toBe(expected);
    await command.handle([], {});
    expect(read('package.json')).toBe(installed);
    expect(read('.env.example')).toBe(expected);
    expect(execSync).toHaveBeenCalledTimes(1);
  });

  it('keeps existing optional and peer ranges byte-for-byte when only the example needs changes', async () => {
    const pkg = JSON.stringify({ dependencies: core, optionalDependencies: { ioredis: '*' }, peerDependencies: { bullmq: '^5' } });
    write('package.json', pkg);
    await new InstallFeatureCommand('queue').handle([], {});
    expect(read('package.json')).toBe(pkg);
    expect(read('.env.example')).toContain('# REDIS_HOST=');
    expect(execSync).not.toHaveBeenCalled();
  });

  it('keeps the reviewed file changes on npm failure and gives a retry command', async () => {
    const cause = new Error('offline');
    vi.mocked(execSync).mockImplementationOnce(() => { throw cause; });
    await expect(new InstallFeatureCommand('pdf').handle([], {})).rejects.toMatchObject({
      message: expect.stringContaining('run npm install'), cause,
    });
    expect(JSON.parse(read('package.json')).dependencies.pdfkit).toBe('^0.18.0');
    expect(read('.env.example')).toContain('# PDF_DRIVER=pdfkit');
  });

  it.each(['{', 'null', '{}', '{"dependencies":[]}', '{"dependencies":{"@beeblock/svelar":false}}',
    JSON.stringify({ dependencies: core, workspaces: ['apps/*'] }),
  ])('rejects malformed, unrelated or workspace manifests before writes: %s', async source => {
    write('package.json', source);
    await expect(new InstallFeatureCommand('pdf').handle([], {})).rejects.toThrow();
    expect(read('package.json')).toBe(source);
    expect(existsSync(join(app, '.env.example'))).toBe(false);
    expect(execSync).not.toHaveBeenCalled();
  });

  it('does not let npm mutate an enclosing workspace and allows manual dependency installation', async () => {
    writeFileSync(join(root, 'package.json'), '{"workspaces":["app"]}');
    const command = new InstallFeatureCommand('search');
    await expect(command.handle([], {})).rejects.toThrow('--no-install');
    expect(read('package.json')).toBe(manifest);
    await command.handle([], { 'no-install': true });
    expect(JSON.parse(read('package.json')).dependencies.meilisearch).toBe('^0.64.2');
    expect(execSync).not.toHaveBeenCalled();
  });

  it.each(['package.json', '.env.example', 'package-lock.json', 'npm-shrinkwrap.json', 'node_modules'])(
    'rejects linked %s before any write or install', async file => {
      const outside = join(root, 'outside');
      if (file === 'node_modules') mkdirSync(outside);
      else writeFileSync(outside, manifest);
      if (file === 'package.json') rmSync(join(app, file));
      symlinkSync(outside, join(app, file), file === 'node_modules' ? 'dir' : 'file');
      await expect(new InstallFeatureCommand('storage').handle([], {})).rejects.toThrow('not a link');
      expect(read('package.json')).toBe(manifest);
      if (file !== 'node_modules') expect(readFileSync(outside, 'utf8')).toBe(manifest);
      if (file !== '.env.example') expect(existsSync(join(app, '.env.example'))).toBe(false);
      expect(execSync).not.toHaveBeenCalled();
    },
  );

  it('rejects an example hardlinked to live secrets', async () => {
    linkSync(join(app, '.env'), join(app, '.env.example'));
    await expect(new InstallFeatureCommand('storage').handle([], { 'no-install': true })).rejects.toThrow('not a link');
    expect(read('.env')).toBe('S3_SECRET_KEY=private');
    expect(read('package.json')).toBe(manifest);
  });

  it('rejects positional paths and malformed flags before writing', async () => {
    const command = new InstallFeatureCommand('pdf');
    await expect(command.handle(['../other'], {})).rejects.toThrow('positional');
    await expect(command.handle([], { force: true })).rejects.toThrow('--force');
    await expect(command.handle([], { 'dry-run': 'false' })).rejects.toThrow('--dry-run');
    expect(read('package.json')).toBe(manifest);
    expect(execSync).not.toHaveBeenCalled();
  });
});
