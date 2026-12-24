import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execSync } from 'node:child_process';
import { NewCommand } from '../src/cli/commands/NewCommand.js';

vi.mock('node:child_process', { spy: true });
const steps = ['npm install', 'npx svelte-kit sync', 'npm run ui:install', 'npx svelar migrate', 'npx svelar seed:run'];

describe('new setup', () => {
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
