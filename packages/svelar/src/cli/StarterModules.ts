import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { starterBootstrap } from './StarterBootstrap.js';
import { starterPage } from './StarterPages.js';

export const starterFile = 'svelar.modules.json';
const names = ['auth', 'teams', 'permissions'] as const;
export type StarterModules = Record<typeof names[number], boolean>;

export function parseModules(input: string): StarterModules {
  const list = input === 'all' ? names : input === 'none' ? [] : input.split(',').map(item => item.trim());
  const selected = new Set<string>(list);
  if (selected.size !== list.length || [...selected].some(key => !names.some(name => name === key))) {
    throw new Error('Use --modules=all, none or a comma-separated list of auth, teams, permissions without duplicates.');
  }
  if (selected.size && !selected.has('auth')) throw new Error('Teams and permissions require auth in --modules.');
  return { auth: selected.has('auth'), teams: selected.has('teams'), permissions: selected.has('permissions') };
}

export function starterConfig(modules: StarterModules, flat: boolean) {
  return JSON.stringify({ layout: flat ? 'flat' : 'ddd', modules: names.filter(key => modules[key]) }, null, 2) + '\n';
}

export function readStarter(cwd: string) {
  const path = join(cwd, starterFile);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return; // Older projects used the full scaffold.
  if (!stat.isFile()) throw new Error('Expected a regular file: ' + starterFile);
  const config = JSON.parse(readFileSync(path, 'utf8'));
  if (!['flat', 'ddd'].includes(config?.layout) || !Array.isArray(config.modules)
    || config.modules.some((key: unknown) => !names.some(name => name === key))) {
    throw new Error('Invalid ' + starterFile + ': expected layout and a list of modules.');
  }
  return { flat: config.layout === 'flat', modules: parseModules(config.modules.join(',') || 'none') };
}

// The RBAC store owns both assignment scopes, even on platform-only dashboards.
const migrationOwners = new Map<string, keyof StarterModules>();
for (const name of ['create_users_table', 'create_posts_table', 'add_role_to_users', 'create_refresh_tokens_table',
  'create_password_resets_table', 'create_email_verifications_table', 'create_otp_codes_table']) {
  migrationOwners.set(name, 'auth');
}
for (const name of ['create_teams_table', 'create_team_members_table', 'create_team_invitations_table']) {
  migrationOwners.set(name, 'teams');
}
for (const name of ['create_api_keys_table', 'add_service_account_fields_to_api_keys_table', 'add_api_key_rotation_state',
  'create_permissions_table', 'create_roles_table', 'create_role_has_permissions_table', 'create_model_has_roles_table',
  'create_model_has_permissions_table', 'create_team_role_has_permissions_table', 'create_team_model_has_roles_table',
  'create_team_model_has_permissions_table', 'create_role_capability_profiles_table', 'create_team_role_capability_profiles_table']) {
  migrationOwners.set(name, 'permissions');
}

// Evaluate the canonical paths before rewriting DDD imports or flattening files.
// Both new and update use this list so upgrades cannot restore excluded routes.
export function includesStarterFile(path: string, modules: StarterModules): boolean {
  const { auth, teams, permissions } = modules;
  if (teams && permissions) return true;
  if (path.startsWith('src/lib/database/migrations/')) {
    const name = path.split('/').pop()!.replace(/^\d+_(?:\d+_)?/, '').replace(/\.ts$/, '');
    const owner = migrationOwners.get(name);
    return !owner || modules[owner];
  }
  if (path.startsWith('src/routes/')) {
    const route = path.slice('src/routes/'.length);
    if (!auth) return ['+page.svelte', '+layout.svelte', '+error.svelte',
      'api/health/+server.ts', 'api/ready/+server.ts', 'api/traffic/+server.ts'].includes(route);
    if (/^(api\/)?invitations\/|^dashboard\/team\//.test(route)) return teams;
    if (/^(api\/)?admin\/|^api\/operations\/|^dashboard\/api-keys\//.test(route)) return permissions;
  }
  if (path.startsWith('src/lib/modules/')) {
    const mod = path.split('/')[3];
    if (mod === 'team') return teams;
    if (mod === 'admin' || mod === 'api-keys' || path.endsWith('/PlatformIdentityService.ts')) return permissions;
    return auth;
  }
  if (/\/(permissions|components\/patterns)\/|\/(OperationsWidget\.svelte|CapabilitySeeder\.ts|CatalogSeeder\.ts|DemoSeeder\.ts)$/.test(path)) return permissions;
  if (/\/(ExportDataJob|DailyDigestJob|DailyDigestEmail)\.ts$/.test(path)) return permissions;
  if (!auth && (/\/(providers|factories|jobs)\//.test(path)
    || /\/(AuthFrame\.svelte|auth-links\.ts|CleanupExpiredTokens\.ts)$/.test(path)
    || path.startsWith('tests/feature/') || path.startsWith('tests/e2e/'))) return false;
  return true;
}

export function renderStarter(path: string, source: string, modules: StarterModules): string {
  if (modules.teams && modules.permissions) return source;
  if (!modules.teams && modules.permissions) {
    if (path === 'src/routes/admin/dashboard/+page.svelte') return source
      .replaceAll('<option value="team">Team</option>', '')
      .replaceAll("$state<'team' | 'platform'>('team')", "$state<'team' | 'platform'>('platform')")
      .replaceAll("scope:'team',", "scope:'platform',");
    if (path.endsWith('/DashboardProvidersService.ts')) {
      const platform = source.replace("import { Teams } from '@beeblock/svelar/teams';\n", '')
        .replace(/^  if \((scope|input)\.scope === 'team'\) \{\n(?:    [^\n]+\n)+  \}$/gm,
          "  if ($1.scope !== 'platform') throw new DashboardOperationError(403, 'Only platform assignments are enabled.');");
      if (platform.includes('Teams.') || platform.split('Only platform assignments are enabled.').length !== 3) {
        throw new Error('Unexpected dashboard provider template: cannot restrict team access.');
      }
      return platform;
    }
  }
  if (path.startsWith('src/routes/')) return starterPage(path, source, modules);
  if (!modules.permissions) {
    if (path.endsWith('/scheduler/index.ts')) return source.split('\n')
      .filter(line => !/DailyDigestEmail|BackgroundOperationSweep/.test(line) && (modules.auth || !line.includes('CleanupExpiredTokens'))).join('\n');
    if (path.endsWith('/DatabaseSeeder.ts')) return `import { Seeder } from '@beeblock/svelar/database';

export class DatabaseSeeder extends Seeder {
  async run(): Promise<void> {
    // Add application reference data here. No accounts are provisioned by default.
  }
}
`;
    if (path.endsWith('/auth/gates.ts')) return `import { Gate } from '@beeblock/svelar/auth';

Gate.define('edit-post', (user, post) => !!user && user.id === post.user_id);
Gate.define('delete-post', (user, post) => !!user && user.id === post.user_id);
`;
    if (path.endsWith('/auth/User.ts')) return source
      .replace("import { HasRoles } from '@beeblock/svelar/permissions';\n", '')
      .replace('with HasRoles mixin and audit logging', 'with audit logging')
      .replace('extends HasRoles(Model)', 'extends Model')
      .replace("['name', 'email', 'password', 'role']", "['name', 'email', 'password']");
  }
  if (!modules.auth) {
    if (path === 'tests/unit/example.test.ts') return `import { expect, it } from 'vitest';
import { GET } from '../../src/routes/api/health/+server.js';

it('serves liveness without an authenticated session', async () => {
  const response = await GET({} as Parameters<typeof GET>[0]);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ status: 'ok' });
});
`;
  }
  return starterBootstrap(path, source, modules);
}
