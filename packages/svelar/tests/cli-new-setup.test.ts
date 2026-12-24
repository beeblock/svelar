import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execSync } from 'node:child_process';
import { NewCommand } from '../src/cli/commands/NewCommand.js';

vi.mock('node:child_process', { spy: true });
const steps = ['npm install', 'npx svelte-kit sync', 'npm run ui:install', 'npx svelar migrate', 'npx svelar seed:run'];

describe('new setup', () => {
  it.each(['postgres', 'mysql'])('selects %s and installs only selected service drivers', async db => {
    const root = mkdtempSync(join(tmpdir(), 'svelar-new-'));
    const dir = join(root, 'starter');
    const read = (name: string) => readFileSync(join(dir, name), 'utf8');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.mocked(execSync).mockReturnValue(Buffer.alloc(0));
    try {
      await new NewCommand().handle([dir], { db, docker: true, features: 'queue,search', validation: 'valibot' });
      expect(vi.mocked(execSync).mock.calls.map(([cmd]) => cmd)).toEqual(steps.slice(0, 3));
      for (const name of ['.env', '.env.example']) expect(read(name)).toContain('\nDB_DRIVER=' + db + '\n');
      expect(JSON.parse(read('svelar.database.json')).default).toBe(db);
      const dependencies = JSON.parse(read('package.json')).dependencies;
      expect(dependencies.bullmq).toBeTruthy();
      expect(dependencies.meilisearch).toBeTruthy();
      expect(dependencies.pdfkit).toBeUndefined();
      expect(dependencies['@aws-sdk/client-s3']).toBeUndefined();
      const compose = read('docker-compose.yml');
      expect(compose).toContain('  redis:');
      expect(compose).toContain('  meilisearch:');
      expect(compose).not.toContain('  gotenberg:');
      expect(compose).not.toContain('  rustfs:');
      expect(read('src/app.ts')).toContain('Performance.configure(');
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  it.each([{ db: 'unknown' }, { features: 'search,unknown' }, { features: '__proto__' }])('validates %j before writing', async flags => {
    const root = mkdtempSync(join(tmpdir(), 'svelar-new-'));
    try {
      const dir = join(root, 'starter');
      await expect(new NewCommand().handle([dir], { ...flags, validation: 'zod' })).rejects.toThrow('Use --');
      expect(existsSync(dir)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(execSync).mockReset();
  });

  it.each(steps)('stops at %s without announcing successful setup', async failed => {
    const root = mkdtempSync(join(tmpdir(), 'svelar-new-'));
    const dir = join(root, 'app');
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.mocked(execSync).mockImplementation(command => {
      if (command === failed) throw new Error('fixture failure');
      return Buffer.alloc(0);
    });
    try {
      await expect(new NewCommand().handle([dir], { validation: 'zod' }))
        .rejects.toThrow(steps.slice(steps.indexOf(failed)).join(' && '));
      expect(vi.mocked(execSync).mock.calls.map(([command]) => command)).toEqual(steps.slice(0, steps.indexOf(failed) + 1));
      expect(existsSync(join(dir, 'src/app.ts'))).toBe(true);
      expect(output.mock.calls.flat().join(' ')).not.toContain('created successfully');
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
});
