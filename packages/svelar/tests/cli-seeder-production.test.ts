import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NewCommand } from '../src/cli/commands/NewCommand.js';
import { NewCommandTemplates as T } from '../src/cli/commands/NewCommandTemplates.js';
import type { Migration, Seeder } from '../src/database/index.js';

type App = typeof import('../src/database/index.js') & typeof import('../src/permissions/index.js')
  & typeof import('../src/orm/index.js') & typeof import('../src/hashing/index.js') & {
    migrations: (new () => Migration)[];
    DatabaseSeeder: new () => Seeder;
    DemoSeeder: new () => Seeder;
    CatalogSeeder: new () => Seeder;
  };

const credentials = /admin@svelar\.dev|demo@svelar\.dev|admin123|password/i;

describe.each([{ flat: false, validation: 'zod' }, { flat: true, validation: 'valibot' }])(
  'generated seeders (flat=$flat, $validation)', ({ flat, validation }) => {
    let root: string;
    let app: App;
    const table = (name: string) => new app.QueryBuilder(name);

    beforeAll(async () => {
      root = mkdtempSync(resolve('.test-seeders-'));
      const directory = join(root, 'fixture');
      const output = vi.spyOn(console, 'log').mockImplementation(() => {});
      try {
        vi.stubEnv('APP_ENV', 'production');
        await new NewCommand().handle([directory], { flat, validation, 'no-install': true });
        expect(output.mock.calls.flat().join('\n')).not.toMatch(credentials);
      } finally {
        output.mockRestore();
        vi.unstubAllEnvs();
      }

      // Resolve the actual scaffold imports against source, without an installed app or dist.
      const outfile = join(root, 'fixture.mjs');
      await build({
        stdin: { resolveDir: directory, loader: 'ts', contents: `
          export { Connection, svelarCoreMigrations } from '@beeblock/svelar/database';
          export { QueryBuilder } from '@beeblock/svelar/orm';
          export { Hash } from '@beeblock/svelar/hashing';
          export { Permissions } from '@beeblock/svelar/permissions';
          export { DatabaseSeeder } from '$lib/database/seeders/DatabaseSeeder.js';
          export { DemoSeeder } from '$lib/database/seeders/DemoSeeder.js';
          export { CatalogSeeder } from '$lib/database/seeders/CatalogSeeder.js';
          import Users from '$lib/database/migrations/00000001_create_users_table.js';
          import Posts from '$lib/database/migrations/00000002_create_posts_table.js';
          import Roles from '$lib/database/migrations/00000003_add_role_to_users.js';
          export const migrations = [Users, Posts, Roles];
        ` },
        alias: { '$lib': join(directory, 'src/lib'), '@beeblock/svelar': resolve('src') },
        bundle: true, platform: 'node', format: 'esm', packages: 'external', target: 'node22',
        tsconfig: resolve('tsconfig.json'), outfile,
      });
      app = await import(pathToFileURL(outfile).href);
    });

    beforeEach(async () => {
      app.Connection.configure({ default: 'sqlite', connections: { sqlite: { driver: 'sqlite', filename: ':memory:' } } });
      for (const { migration } of app.svelarCoreMigrations()) await migration.up();
      for (const Schema of app.migrations) await new Schema().up();
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      app.Permissions.clearCapabilities();
      await app.Connection.disconnect();
    });
    afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));

    it.each([
      ['production', 'testing'], ['development', 'production'], [undefined, ' PRODUCTION '],
      ['production', undefined], ['test', 'staging'], [undefined, undefined],
    ])('seeds only the catalog with NODE_ENV=%s APP_ENV=%s', async (nodeEnv, appEnv) => {
      vi.stubEnv('NODE_ENV', nodeEnv);
      vi.stubEnv('APP_ENV', appEnv);
      const output = vi.spyOn(console, 'log').mockImplementation(() => {});
      const hash = vi.spyOn(app.Hash, 'make');
      await expect(new app.DemoSeeder().run()).rejects.toThrow('restricted to local');
      expect(await table('roles').count()).toBe(0);

      const existing = await app.Permissions.createRole({ name: 'admin', description: 'Custom role' });
      await new app.DatabaseSeeder().run();
      await new app.DatabaseSeeder().run();
      expect(await app.Permissions.findRole('admin')).toEqual(existing);
      for (const name of ['editor', 'user', 'platform-operator']) {
        expect(await app.Permissions.findRole(name)).not.toBeNull();
      }
      for (const name of ['manage-users', 'manage-roles', 'manage-posts', 'create-posts', 'view-dashboard', 'view-admin', 'screen.operations.view']) {
        expect(await app.Permissions.findPermission(name)).not.toBeNull();
      }
      expect(await table('role_capability_profiles').count()).toBeGreaterThan(0);
      for (const name of ['users', 'posts', 'model_has_roles', 'model_has_permissions', 'role_has_permissions']) {
        expect(await table(name).count(), name).toBe(0);
      }
      expect(hash).not.toHaveBeenCalled();
      expect(output.mock.calls.flat().join('\n')).not.toMatch(credentials);
    });

    it.each(['DatabaseSeeder', 'DemoSeeder'] as const)('keeps local login and posts via %s', async (entry) => {
      vi.stubEnv('NODE_ENV', entry === 'DatabaseSeeder' ? undefined : 'test');
      vi.stubEnv('APP_ENV', 'local');
      const output = vi.spyOn(console, 'log').mockImplementation(() => {});
      await new app[entry]().run();
      expect(await table('users').count()).toBe(2);
      expect(await table('posts').count()).toBe(3);
      for (const [email, password, role] of [['admin@svelar.dev', 'admin123', 'admin'], ['demo@svelar.dev', 'password', 'user']]) {
        const account = await table('users').where('email', email).firstOrFail();
        expect(account.role).toBe(role);
        expect(await app.Hash.verify(password, account.password)).toBe(true);
        expect(await app.Permissions.modelHasRole('User', account.id, role)).toBe(true);
        expect(await app.Permissions.modelHasPermission('User', account.id, 'view-admin')).toBe(role === 'admin');
        expect(await app.Permissions.modelHasPermission('User', account.id, 'create-posts')).toBe(true);
        expect(output.mock.calls.flat().join('\n')).toContain(email + ' / ' + password);
      }
    });

    it('does not grant, replace or print credentials on a local account collision', async () => {
      vi.stubEnv('NODE_ENV', 'development');
      vi.stubEnv('APP_ENV', 'testing');
      const output = vi.spyOn(console, 'log').mockImplementation(() => {});
      await new app.CatalogSeeder().run();
      const now = new Date().toISOString();
      await table('users').insert({ email: 'demo@svelar.dev', name: 'Existing', password: 'unchanged', role: 'user', created_at: now, updated_at: now });
      await expect(new app.DatabaseSeeder().run()).rejects.toThrow(/unique/i);
      expect(await table('users').get()).toMatchObject([{ name: 'Existing', password: 'unchanged' }]);
      for (const name of ['posts', 'model_has_roles', 'role_has_permissions']) expect(await table(name).count()).toBe(0);
      expect(output.mock.calls.flat().join('\n')).not.toMatch(credentials);
    });
  },
);

it('keeps the update template catalog-only without requiring new companion files', () => {
  const source = T.databaseSeeder();
  expect(source).toContain('export class DatabaseSeeder');
  expect(source).toContain('this.call(CapabilitySeeder)');
  expect(source).not.toMatch(/DemoSeeder|CatalogSeeder|assignRole|giveRolePermission/);
  expect(source).not.toMatch(credentials);
});
