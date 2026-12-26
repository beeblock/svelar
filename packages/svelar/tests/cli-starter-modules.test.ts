import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NewCommand } from '../src/cli/commands/NewCommand.js';
import { UpdateCommand } from '../src/cli/commands/UpdateCommand.js';
import { parseModules, readStarter, starterFile } from '../src/cli/StarterModules.js';

describe('starter module selection', () => {
  let root: string;
  let app: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'svelar-modules-'));
    app = join(root, 'app');
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });

  it.each(['teams', 'permissions', 'teams,permissions', 'auth,auth', 'auth,all', 'none,auth', '__proto__', ''])(
    'rejects invalid module set "%s" before creating files', async modules => {
      await expect(new NewCommand().handle([app], { modules, 'no-install': true })).rejects.toThrow('--modules');
      expect(existsSync(app)).toBe(false);
    },
  );

  it('accepts legacy apps, but refuses invalid module metadata', () => {
    mkdirSync(app);
    expect(readStarter(app)).toBeUndefined();
    for (const modules of [null, ['team'], ['teams'], ['auth', 'auth'], ['all']]) {
      writeFileSync(join(app, starterFile), JSON.stringify({ layout: 'ddd', modules }));
      expect(() => readStarter(app)).toThrow();
    }
  });

  for (const flat of [true, false]) {
    it.each(['none', 'auth', 'auth,teams', 'permissions,auth', 'all'])(
      (flat ? 'flat/Valibot' : 'DDD/Zod') + ' generates and updates %s with the same guards', async modules => {
        await new NewCommand().handle([app], { modules, flat, 'no-install': true, validation: flat ? 'valibot' : 'zod' });
        const exists = (path: string) => existsSync(join(app, path));
        const read = (path: string) => readFileSync(join(app, path), 'utf8');
        const selection = readStarter(app)!;
        expect(selection).toEqual({ flat, modules: parseModules(modules) });
        const { auth, teams, permissions } = selection.modules;
        vi.spyOn(process, 'cwd').mockReturnValue(app);
        const update = new UpdateCommand();
        const files = update['getFileManifest'](!flat, 'app', selection.modules);
        const check = (path: string, enabled: boolean) => {
          expect(exists(path), path).toBe(enabled);
          expect(files.some(file => file.path === path), 'update: ' + path).toBe(enabled);
        };
        check('src/routes/api/health/+server.ts', true);
        check(flat ? 'src/lib/repositories/ReadinessRepository.ts' : 'src/lib/shared/repositories/ReadinessRepository.ts', !auth);
        check('src/routes/login/+page.server.ts', auth);
        check('src/routes/api/posts/+server.ts', auth);
        check('src/routes/dashboard/team/+page.server.ts', teams);
        check('src/routes/api/invitations/[token]/accept/+server.ts', teams);
        check('src/routes/dashboard/api-keys/+page.server.ts', permissions);
        check('src/routes/admin/dashboard/+page.svelte', permissions);
        check('src/routes/api/admin/permissions/+server.ts', permissions);
        check('src/lib/database/migrations/00000000_000014_create_teams_table.ts', teams);
        check('src/lib/database/migrations/00000000_000019_create_permissions_table.ts', permissions);
        expect(read('src/app.ts').includes('new AuthManager')).toBe(auth);
        expect(read('src/app.ts').includes('Permissions.registerManifest')).toBe(permissions);
        expect(read('src/app.ts').includes('Teams.configure')).toBe(teams);
        expect(read('src/hooks.server.ts')).not.toContain('csrf: false');
        expect(read('src/hooks.server.ts').includes('authenticatedRoutes:')).toBe(auth);
        expect(exists('src/lib/database/seeders/DemoSeeder.ts')).toBe(permissions);
        if (auth && !permissions) {
          const policy = read(flat ? 'src/lib/gates.ts' : 'src/lib/modules/auth/domain/policies/gates.ts');
          expect(policy).toContain('user.id === post.user_id');
          expect(policy).not.toContain('defineSuperUser');
        }
        if (permissions && !teams) {
          expect(read('src/routes/admin/dashboard/+page.svelte')).not.toContain('<option value="team">');
          const provider = read(flat ? 'src/lib/services/DashboardProvidersService.ts' : 'src/lib/modules/admin/application/services/DashboardProvidersService.ts');
          expect(provider).not.toContain('Teams.');
          expect(provider.match(/Only platform assignments are enabled/g)).toHaveLength(2);
        }
      },
    );
  }
});
