import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { credentialAllows } from '../src/auth/index.js';
import { ApiKeys } from '../src/api-keys/index.js';
import { createSvelarApp, createSvelarHooks } from '../src/hooks/index.js';
import {
  CsrfMiddleware, RateLimitMiddleware, SignatureMiddleware, ThrottleMiddleware, setDefaultTrustedProxy,
} from '../src/middleware/index.js';
import { QueryBuilder } from '../src/orm/QueryBuilder.js';
import { FormRequest } from '../src/routing/FormRequest.js';
import { MemorySessionStore } from '../src/session/index.js';
import { Broadcast } from '../src/broadcasting/index.js';
import { EmailTemplates } from '../src/email-templates/index.js';
import { Uploads } from '../src/uploads/index.js';

function eventFor(path: string, options: { method?: string; routeId?: string; headers?: Record<string, string>; locals?: Record<string, unknown>; ip?: string } = {}) {
  const url = new URL(path, 'https://app.example');
  return {
    url, params: {}, locals: { ...options.locals } as Record<string, any>, route: { id: options.routeId ?? null },
    request: new Request(url, { method: options.method ?? 'GET', headers: options.headers }),
    cookies: { get: () => undefined, set: () => {}, delete: () => {}, getAll: () => [], serialize: () => '' },
    getClientAddress: () => options.ip ?? '203.0.113.7',
  };
}
const contextFor = (event: ReturnType<typeof eventFor>) => ({ event, params: event.params, locals: event.locals });
const ok = async () => new Response('ok');

afterEach(() => { setDefaultTrustedProxy(false); vi.restoreAllMocks(); });

describe('path checks use the routed path', () => {
  it.each(['/api/partner/ping', '/api/p%61rtner/ping', '/%61pi/partner/ping'])('requires a signature for %s', async (path) => {
    const middleware = new SignatureMiddleware({ secret: 'secret', onlyPaths: ['/api/partner'] });
    const response = await middleware.handle(contextFor(eventFor(path)), ok);
    expect(response?.status).toBe(401);
  });

  it('protects escaped mutation paths from CSRF', async () => {
    const middleware = new CsrfMiddleware({ onlyPaths: ['/api/'] });
    expect((await middleware.handle(contextFor(eventFor('/%61pi/posts', { method: 'POST' })), ok))?.status).toBe(419);
  });

  it('counts every spelling of a route against one throttle', async () => {
    const middleware = new ThrottleMiddleware({ maxAttempts: 2 });
    const failed = async () => new Response(null, { status: 401 });
    await middleware.handle(contextFor(eventFor('/api/login')), failed);
    await middleware.handle(contextFor(eventFor('/api/l%6Fgin')), failed);
    expect((await middleware.handle(contextFor(eventFor('/api/login/')), failed))?.status).toBe(429);
  });

  it('counts rerouted locales of a static route together', async () => {
    const middleware = new ThrottleMiddleware({ maxAttempts: 1 });
    const failed = async () => new Response(null, { status: 401 });
    await middleware.handle(contextFor(eventFor('/pt/login', { routeId: '/login' })), failed);
    expect((await middleware.handle(contextFor(eventFor('/es/login', { routeId: '/login' })), failed))?.status).toBe(429);
  });
});

describe('throttle and proxies', () => {
  it('counts successful requests only when countAll is set', async () => {
    const run = async (countAll: boolean) => {
      const middleware = new ThrottleMiddleware({ maxAttempts: 2, countAll });
      for (let index = 0; index < 2; index++) await middleware.handle(contextFor(eventFor('/api/forgot')), ok);
      return (await middleware.handle(contextFor(eventFor('/api/forgot')), ok))?.status;
    };
    expect(await run(false)).toBe(200);
    expect(await run(true)).toBe(429);
  });

  it('applies the application proxy setting to limiters that do not set one', async () => {
    const limiter = () => new RateLimitMiddleware({ maxRequests: 1 });
    const visit = (middleware: RateLimitMiddleware, client: string) => middleware.handle(contextFor(eventFor('/', { ip: '10.0.0.10', headers: { 'x-forwarded-for': client } })), ok);
    setDefaultTrustedProxy(['10.0.0.10']);
    const trusted = limiter();
    expect([(await visit(trusted, '198.51.100.1'))?.status, (await visit(trusted, '198.51.100.2'))?.status]).toEqual([200, 200]);
    const explicit = new RateLimitMiddleware({ maxRequests: 1, trustedProxy: false });
    expect([(await visit(explicit, '198.51.100.1'))?.status, (await visit(explicit, '198.51.100.2'))?.status]).toEqual([200, 429]);
  });
});

describe('middleware results', () => {
  it('resolves the request once when a middleware forgets to return next()', async () => {
    const resolve = vi.fn(ok);
    const handle = createSvelarHooks({ middleware: [async (_ctx, next) => { await next(); }] });
    expect((await handle({ event: eventFor('/'), resolve })).status).toBe(200);
    expect(resolve).toHaveBeenCalledOnce();
  });

  it('denies the request when a middleware neither responds nor continues', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const resolve = vi.fn(ok);
    const handle = createSvelarHooks({ middleware: [async () => {}] });
    expect((await handle({ event: eventFor('/'), resolve })).status).toBe(500);
    expect(resolve).not.toHaveBeenCalled();
  });
});

describe('authenticatedRoutes', () => {
  const app = (locals: Record<string, unknown>, options = {}) => {
    const auth = { fork() { return this; }, clearUser() {}, resolveFromSession: async () => null, user: () => null };
    return createSvelarApp({
      auth: { ...auth, resolveFromSession: async () => locals.user ?? null, apiKey: () => locals.apiKey ?? null } as any,
      secret: 'x'.repeat(32), sessionStore: new MemorySessionStore(), authenticatedRoutes: ['/dashboard'], ...options,
    });
  };
  const visit = async (locals: Record<string, unknown>, path: string, options: Parameters<typeof eventFor>[1] = {}) => {
    const resolve = vi.fn(ok);
    const response = await app(locals).handle({ event: eventFor(path, options), resolve });
    return { response, ran: resolve.mock.calls.length > 0 };
  };

  it.each([
    ['/dashboard', '/(app)/dashboard'], ['/d%61shboard/team', '/(app)/dashboard/team'], ['/pt/dashboard', '/(app)/dashboard'], ['/dashboard/unknown', undefined],
  ])('redirects signed-out visitors from %s before anything loads', async (path, routeId) => {
    const { response, ran } = await visit({}, path, { routeId });
    expect([response.status, response.headers.get('location'), ran]).toEqual([302, '/login', false]);
  });

  it('answers enhanced form actions with a serialized redirect', async () => {
    const { response, ran } = await visit({}, '/dashboard/team', { method: 'POST', headers: { 'x-sveltekit-action': 'true', origin: 'https://app.example' } });
    expect(await response.json()).toEqual({ type: 'redirect', status: 303, location: '/login' });
    expect(ran).toBe(false);
  });

  it('lets signed-in users in and leaves lookalike paths alone', async () => {
    expect((await visit({ user: { id: 1 } }, '/dashboard')).ran).toBe(true);
    expect((await visit({}, '/dashboards')).ran).toBe(true);
  });

  it('refuses API keys and invalid configuration', async () => {
    const { response, ran } = await visit({ user: { id: 1 }, apiKey: { id: 'key' } }, '/dashboard/api-keys');
    expect([response.status, ran]).toEqual([403, false]);
    expect(() => app({}, { authenticatedRoutes: ['/'] })).toThrow('authenticatedRoutes');
  });
});

it('limits an API key to its abilities and leaves sessions unrestricted', async () => {
  ApiKeys.configure({ driver: 'memory' });
  const { plainTextKey } = await ApiKeys.create({ name: 'reader', userId: 1, permissions: ['read'] });
  await ApiKeys.runWithKey(plainTextKey, {}, (apiKey) => {
    expect(credentialAllows({ locals: { apiKey } }, 'read')).toBe(true);
    expect(credentialAllows({ locals: { apiKey } }, 'write')).toBe(false);
  });
  expect(credentialAllows({ locals: { user: { id: 1 }, apiKey: null } }, 'write')).toBe(true);
});

describe('FormRequest route parameters', () => {
  class UpdateRequest extends FormRequest<z.ZodType<{ id: unknown; title?: string }>> {
    rules() { return z.object({ id: z.any(), title: z.string().optional() }); }
  }
  const validate = (body: unknown) => {
    const event = eventFor('/posts/5?id=7');
    event.request = new Request(event.url, { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
    return UpdateRequest.validate({ ...event, params: { id: '5' } } as any);
  };
  it('cannot be replaced by the body or query', async () => {
    expect(await validate({ id: 9, title: 'x' })).toEqual({ id: '5', title: 'x' });
    expect(await validate({})).toEqual({ id: '5' });
  });
  it('keeps the type of an equal body value', async () => { expect(await validate({ id: 5 })).toEqual({ id: 5 }); });
});

describe('query builder text that is compiled into SQL', () => {
  const query = () => new QueryBuilder('posts');
  it.each(['asc; DROP TABLE posts', '', null, 1])('rejects order direction %j', (direction) => {
    expect(() => query().orderBy('id', direction as any)).toThrow(TypeError);
  });
  it.each(['1; DROP TABLE posts', '1 UNION SELECT 1', -1, 1.5, Number.NaN, null])('rejects limit and offset %j', async (value) => {
    expect(() => query().limit(value as any)).toThrow(TypeError);
    expect(() => query().offset(value as any)).toThrow(TypeError);
    await expect(query().paginate(1, value as any)).rejects.toThrow(TypeError);
  });
  it('accepts query-string values', () => {
    expect(query().orderBy('id', 'DESC' as any).limit('10' as any).offset('20' as any).toSQL().sql).toMatch(/ORDER BY "id" DESC LIMIT 10 OFFSET 20$/);
  });
});

describe('broadcast authorization', () => {
  it.each([[undefined, false], [null, false], [0, false], [1, false], ['yes', false], [false, false], [true, true]])('treats a callback result of %j as %j', async (result, expected) => {
    Broadcast.channel('private-strict.{id}', (() => result) as any);
    expect(await Broadcast.authorize('private-strict.1', { id: 1 })).toBe(expected);
  });
  it('refuses to send a targeted event through Pusher', async () => {
    Broadcast.configure({ default: 'pusher', drivers: { pusher: { driver: 'pusher', key: 'k', secret: 's', appId: '1', host: '127.0.0.1', port: 1 } as any } });
    const fetch = vi.spyOn(globalThis, 'fetch');
    await expect(Broadcast.to('notifications', 5).send('secret', {})).rejects.toThrow('only supported by the SSE driver');
    expect(fetch).not.toHaveBeenCalled();
    Broadcast.configure({ default: 'sse', drivers: { sse: { driver: 'sse' } } });
  });
});

it('escapes template variables in HTML only and never expands injected placeholders', async () => {
  EmailTemplates.configure({ driver: 'memory' });
  await EmailTemplates.register({
    name: 'escape-proof', subject: '{{ name }}', active: true, variables: [],
    html: '<p>{{name}}</p>{{{trusted}}}{{#each items}}<i>{{this.label}}</i>{{/each}}', text: '{{name}}',
  } as any);
  const rendered = await EmailTemplates.render('escape-proof', {
    name: '<a href="x">O\'K</a>', trusted: '<b>ok</b>', items: [{ label: '{{secret}}{{#0}}<' }], secret: 'leaked',
  });
  expect(rendered).toEqual({
    subject: '<a href="x">O\'K</a>', text: '<a href="x">O\'K</a>',
    html: '<p>&lt;a href=&quot;x&quot;&gt;O&#39;K&lt;/a&gt;</p><b>ok</b><i>{{secret}}{{#0}}&lt;</i>',
  });
});

describe('upload allowlists', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  it.each([
    ['avatar.png', Buffer.from('<script>alert(1)</script>'), 'content does not match'],
    ['avatar.html', png, 'extension .html does not match'],
    ['avatar.svg', png, 'extension .svg does not match'],
  ])('rejects %s declared as image/png', async (name, data, message) => {
    await expect(Uploads.store({ name, data, type: 'image/png' }, { allowedMimes: ['image/png'] })).rejects.toThrow(message);
  });
});
