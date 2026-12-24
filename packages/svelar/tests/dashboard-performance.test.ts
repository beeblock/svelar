import { afterEach, describe, expect, it, vi } from 'vitest';
import { error } from '@sveltejs/kit';
import { compile, parse } from 'svelte/compiler';
import ts from 'typescript';
import { MakeDashboardCommand } from '../src/cli/commands/MakeDashboardCommand.js';
import { authorizeDashboard, DashboardController } from '../src/dashboard/index.js';
import { CapabilityAuthorizer } from '../src/permissions/CapabilityAuthorizer.js';
import { PermissionManifest } from '../src/permissions/PermissionManifest.js';
import { Performance } from '../src/support/index.js';

const access = '$lib/shared/permissions/access.server.js';
const files = new MakeDashboardCommand().files({
  public: false, resource: 'operations', scope: 'platform', route: '/admin/dashboard',
}, access);
const page = files.find(file => file.path.endsWith('/dashboard/+page.svelte'))!;
const capabilityAccess = new CapabilityAuthorizer(new PermissionManifest({
  screens: [{ resource: 'operations', label: 'Console', group: 'Admin', route: '/admin/dashboard', scope: 'platform' }],
  actions: [{ screen: 'operations', action: 'health.view', label: 'Health' }],
}), { platformOwner: () => true });

// Execute both generated server modules, including their real layout and endpoint guards.
function generated(grants: string[] = ['*']) {
  const imports: Record<string, unknown> = {
    '@sveltejs/kit': { error },
    '@beeblock/svelar/dashboard': { authorizeDashboard, DashboardController },
    '@beeblock/svelar/support': { Performance },
    [access]: { capabilityAccess, resolveCapabilityInput: () => ({
      principal: { kind: 'user', modelType: 'User', modelId: 1, credentialCapabilities: grants },
      scope: { platform: true },
    }) },
  };
  function evaluate(suffix: string) {
    const file = files.find(item => item.path.endsWith(suffix))!;
    const { outputText } = ts.transpileModule(file.content, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    });
    return new Function('require', 'exports', outputText + '\nreturn exports;')((id: string) => imports[id], {});
  }
  const { GET } = evaluate('/admin/health/+server.ts');
  const { load } = evaluate('/dashboard/+page.server.ts');
  const url = new URL('http://localhost/admin/dashboard');
  const locals = { user: { id: 1, role: 'admin' } };
  const fetch = vi.fn(async (path: string, _init?: RequestInit): Promise<Response> => {
    if (path !== '/api/admin/health') return Response.json({ data: {}, meta: {} });
    const target = new URL(path, url);
    return GET({ url: target, request: new Request(target), locals, params: {} });
  });
  const event = { url, fetch, locals, depends: vi.fn(), setHeaders: vi.fn() };
  return { event, load: () => load(event) };
}

afterEach(() => {
  Performance.reset();
  vi.restoreAllMocks();
});

describe('generated dashboard performance overview', () => {
  it('returns an opt-in, non-cacheable local snapshot only on the authorized overview', async () => {
    const { event, load } = generated();
    const snapshot = vi.spyOn(Performance, 'snapshot');
    expect((await load()).panels.health.data).not.toHaveProperty('performance');
    expect(snapshot).not.toHaveBeenCalled();
    Performance.configure({ enabled: true });
    await Performance.run('request', () => true, '/orders/[id]');
    const { panels } = await load();
    expect(panels.health.data.performance).toMatchObject({
      enabled: true, operations: [{ name: 'request', count: 1 }, { name: 'request /orders/[id]', count: 1 }],
    });
    expect(event.setHeaders).toHaveBeenCalledWith({ 'cache-control': 'private, no-store' });
    expect(event.fetch).toHaveBeenCalledWith('/api/admin/health', { redirect: 'manual' });
    expect(event.depends).toHaveBeenCalledWith('svelar:dashboard-overview');
    event.url.searchParams.set('tab', 'queues');
    expect((await load()).panels.health).toBeUndefined();
    expect(snapshot).toHaveBeenCalledOnce();
  });

  it('keeps screen, dashboard and health permissions independent', async () => {
    Performance.configure({ enabled: true });
    const snapshot = vi.spyOn(Performance, 'snapshot');
    const denied = generated([]);
    await expect(denied.load()).rejects.toMatchObject({ status: 403 });
    expect(denied.event.fetch).not.toHaveBeenCalled();
    const nonAdmin = generated();
    nonAdmin.event.locals.user.role = 'member';
    await expect(nonAdmin.load()).rejects.toMatchObject({ status: 403 });
    expect(nonAdmin.event.fetch).not.toHaveBeenCalled();
    const screenOnly = generated(['screen.operations.view']);
    expect((await screenOnly.load()).panels.health).toMatchObject({ data: null, error: expect.any(String) });
    expect(snapshot).not.toHaveBeenCalled();
  });

  it('does not infer health authorization from a redirect or unrelated success response', async () => {
    Performance.configure({ enabled: true });
    const snapshot = vi.spyOn(Performance, 'snapshot');
    for (const response of [
      Response.redirect('http://localhost/login'),
      Response.json({ data: { user: {} } }),
      Response.json({ data: { dependencies: [] } }, { status: 202 }),
    ]) {
      const { event, load } = generated();
      event.fetch.mockResolvedValue(response);
      await load();
    }
    expect(snapshot).not.toHaveBeenCalled();
  });

  it('compiles the metrics UI without a client recorder and refreshes via the protected load', async () => {
    const client = compile(page.content, { filename: page.path, generate: 'client' });
    expect(client.js.code).not.toContain('@beeblock/svelar/support');
    expect(client.js.code).toContain('Operation timings');
    expect(client.js.code).toContain('Recent query observations');
    const instance = parse(page.content).instance!.content;
    const script = ts.createSourceFile('page.ts', page.content.slice(instance.start, instance.end), ts.ScriptTarget.Latest, true);
    const refresh = script.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'refresh')!;
    const { outputText } = ts.transpileModule(refresh.getText(script), { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
    const invalidate = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Denied'));
    const panels = { health: { data: { performance: {} } } };
    const bindings = { invalidate, panels, pending: {}, endpoint: () => '/api/admin/stats', tab: 'overview', apiFetch: vi.fn() };
    const run = new Function(...Object.keys(bindings), outputText + '\nreturn refresh;')(...Object.values(bindings));
    await run('stats');
    expect(invalidate).toHaveBeenCalledWith('svelar:dashboard-overview');
    expect(panels.health).toBeDefined();
    await run('stats');
    expect(panels.health).toBeUndefined();
    expect(bindings.apiFetch).not.toHaveBeenCalled();
  });
});
