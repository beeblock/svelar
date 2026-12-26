import type { StarterModules } from './StarterModules.js';

/** Select sections of the bundled starter before the flat/DDD import transforms. */
export function starterBootstrap(
  path: string,
  content: string,
  modules: StarterModules,
): string {
  const { auth, teams, permissions } = modules;
  if (![auth, teams, permissions].every(value => typeof value === 'boolean') || (!auth && (teams || permissions))) {
    throw new Error('Invalid starter modules: teams and permissions require auth.');
  }
  if (auth && teams && permissions) return content;
  if (path !== 'src/app.ts' && path !== 'src/hooks.server.ts' && path !== 'src/svelar.d.ts') return content;
  if (auth && path !== 'src/app.ts') return content;

  // These are build-time stubs, not application source. Fail on template drift
  // instead of silently dropping a guard or emitting a partial configuration.
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(eol);
  function anchor(prefix: string): number {
    const matches = (line: string) => line.trimStart().startsWith(prefix);
    const index = lines.findIndex(matches);
    if (index < 0 || lines.slice(index + 1).some(matches)) {
      throw new Error(`Expected one starter section "${prefix}" in ${path}.`);
    }
    return index;
  }
  function line(prefix: string, ...replacement: string[]) {
    lines.splice(anchor(prefix), 1, ...replacement);
  }
  function section(start: string, until: string, ...replacement: string[]) {
    const from = anchor(start);
    const end = anchor(until);
    if (end <= from) throw new Error(`Unexpected starter section order in ${path}.`);
    lines.splice(from, end - from, ...replacement);
  }

  if (path === 'src/svelar.d.ts') {
    line('import type { AuthManager }');
    line('import type { User }');
    line('auth: AuthManager;');
    line('user: User | null;');
    line('authenticatedVia?:');
  } else if (path === 'src/hooks.server.ts') {
    line('// Import app.ts');
    line('import { auth }', "import './app.js';");
    line('auth,');
    line('authThrottleStore:');
    line('authThrottleCacheStore:');
    line('// Layout guards do not protect');
    line('authenticatedRoutes:');
    // Override the framework defaults: this starter has no signed ingress routes.
    line('csrfExcludePaths:', '  csrfExcludePaths: [],');
    line('csrfExcludeExactPaths:', '  csrfExcludeExactPaths: [],');
  } else {
    section('* Configures database', '* This runs once');
    if (!teams) {
      line('import { Teams }');
      section('// ── Teams', '// ── Uploads');
    }
    if (!permissions) {
      line('import { ApiKeys }');
      line('import { BackgroundOperation }');
      line('import { configureDashboard }');
      line('import { Permissions }');
      line('import { createDashboardProviders,');
      line('import { permissionManifest }');
      line('Permissions.registerManifest(');
      section('// ── API Keys', '// ── Webhooks');
      section("Broadcast.channel('private-operations.", '// ── Feature Flags');
      section('// ── Dashboard', '// ── Scheduler');
      if (auth) {
        section('import { DailyDigestJob }', '// ── Events', '', 'Queue.registerAll([SendWelcomeEmail]);', '');
      }
    }
    if (!auth) {
      line('import { container }');
      line('import { AuthManager }', "import { ReadinessRepository } from '$lib/shared/repositories/ReadinessRepository.js';");
      section('import { User }', 'await config.loadFromDirectory', '');
      section('// ── Auth (session-based', '// ── Cache');
      line("container.instance('auth', auth);");
      section('// Channel authorization', '// ── Feature Flags');
      section('// ── Job Registration', '// Readiness proves');
      line('database: async (signal)',
        "  database: async (signal) => { await new ReadinessRepository().probe(); return !signal.aborted; },");
    }
  }
  return lines.join(eol);
}
