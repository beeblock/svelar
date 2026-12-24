import type { StarterModules } from './StarterModules.js';

// Only splice known, generator-owned sections. Keep branding, CSRF handling and
// toast wiring in the original template, and fail if its boundaries change.
function section(source: string, start: string, end: string, replacement = ''): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  if (from < 0 || to < 0) throw new Error(`Missing starter template section: ${start.trim()}`);
  return source.slice(0, from) + replacement + source.slice(to + end.length);
}

function rootLayout(content: string, modules: StarterModules): string {
  if (!modules.auth) {
    content = content.replace('Button, Toaster, toast, Seo, SessionWarning', 'Toaster, toast, Seo');
    content = section(content, "  import { page } from '$app/state';", "auth-links.js';\n");
    content = section(content, '  let { data, children }', "reason: 'session-expired' }));", '  let { children } = $props();');
    content = section(content, '{#if operational}', '{:else}\n');
    content = section(content, '        {#if data.user}', '\n  </nav>', '      </div>\n    </div>\n  </nav>');
    content = content.replace('{/if}\n\n<Toaster', '\n<Toaster');
    return section(content, '{#if data.user && data.sessionActivity}', '{/if}\n');
  }

  if (!modules.teams) content = content.replace(" || page.url.pathname.startsWith('/invitations/')", '');
  if (!modules.permissions) {
    content = section(content, '  import OperationsWidget ', '\n');
    content = section(content, '  const operational =', '\n');
    content = section(content, '{#if operational}', '{:else if authentication}', '{#if authentication}');
    content = section(content, '          {#if data.canOperate}', '{/if}\n');
    content = content.replace('          <OperationsWidget />\n', '');
  }
  return content;
}

// The full starter already has both sections. Partial starters have at most one.
function dashboardSection({ teams, permissions }: StarterModules) {
  if (teams) return {
    service: "import { Teams } from '@beeblock/svelar/teams';",
    list: 'Teams.getUserTeams', count: 'teamCount',
    title: 'Teams', href: '/dashboard/team', action: 'Manage team',
  };
  if (permissions) return {
    service: "import { ApiKeys } from '@beeblock/svelar/api-keys';",
    list: 'ApiKeys.listForUser', count: 'apiKeyCount',
    title: 'API Keys', href: '/dashboard/api-keys', action: 'Manage keys',
  };
  return null;
}

function dashboardServer(modules: StarterModules): string {
  const item = dashboardSection(modules);
  const stats = item ? `
    stats: { ${item.count}: await ${item.list}(user.id).then(rows => rows.length, () => null) },` : '';
  return `import type { PageServerLoad } from './$types';
import { redirect } from '@sveltejs/kit';
${item ? item.service + '\n' : ''}
export const load: PageServerLoad = async ({ locals }) => {
  const user = locals.user;
  if (!user) throw redirect(302, '/login');

  return {
    user: { id: user.id, name: user.name, email: user.email },${stats}
  };
};
`;
}

function dashboardPage(modules: StarterModules): string {
  const item = dashboardSection(modules);
  return `<script lang="ts">
  import type { PageProps } from './$types';
  let { data }: PageProps = $props();
</script>

<svelte:head><title>Dashboard</title></svelte:head>

<h1 class="text-3xl font-bold text-foreground">Dashboard</h1>
<p class="mt-2 text-muted-foreground">Welcome back, {data.user.name}</p>
<section class="mt-8 border-t border-border py-5">
  <h2 class="font-semibold">Account</h2>
  <p class="mt-1 break-words text-muted-foreground">{data.user.email}</p>
</section>
${item ? `<section class="border-t border-border py-5">
  <h2 class="font-semibold">${item.title}</h2>
  <p class="mt-1 text-muted-foreground">{data.stats.${item.count} ?? 'Count unavailable'}</p>
  <a href="${item.href}" class="mt-2 inline-block text-brand hover:underline">${item.action}</a>
</section>
` : ''}`;
}

/** Select page content before provider and directory transforms. The caller owns route inclusion. */
export function starterPage(path: string, content: string, modules: StarterModules): string {
  if (modules.auth && modules.teams && modules.permissions) return content;
  switch (path) {
    case 'src/routes/+layout.svelte':
      return rootLayout(content, modules);
    case 'src/routes/+layout.server.ts':
      if (modules.permissions) return content;
      return content
        .replace(/^import \{ capabilityAccess, resolveCapabilityInput \} .*\n/m, '')
        .replace(/^ +role: .*\n/m, '')
        .replace(/^ +canOperate: .*\n/m, '');
    case 'src/routes/+page.svelte':
      if (modules.auth) return content;
      content = section(content, '\n    <div class="flex items-center justify-center gap-3">', '    </div>\n');
      content = section(content, '    <Card class="p-5 text-center">\n      <h3 class="font-semibold mb-1">Auth', '    </Card>\n');
      return content.replace('Button, Card', 'Card').replace('sm:grid-cols-3', 'sm:grid-cols-2');
    case 'src/routes/dashboard/+layout.svelte':
      return `<script lang="ts">
  let { children } = $props();
</script>

<div class="mx-auto max-w-3xl">
  {@render children()}
</div>
`;
    case 'src/routes/dashboard/+page.server.ts':
      return dashboardServer(modules);
    case 'src/routes/dashboard/+page.svelte':
      return dashboardPage(modules);
    default:
      return content;
  }
}
