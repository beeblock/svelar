import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Connection } from '../src/database/Connection.js';
import { createSvelarApp, createSvelarHooks } from '../src/hooks/index.js';
import { Job, Queue } from '../src/queue/index.js';
import { MemorySessionStore } from '../src/session/Session.js';
import { ApplicationContext, Performance } from '../src/support/index.js';

const query = () => Connection.raw('SELECT ? AS value', ['private-binding']);
const operation = (name: string) => Performance.snapshot().operations.find(row => row.name === name);
function event(id: string | null) {
  const url = new URL('http://localhost/api/accounts/private-account?token=private-token');
  return {
    url, route: { id }, params: { id: 'private-account' }, locals: {}, getClientAddress: () => '127.0.0.1',
    request: new Request(url, { headers: { 'x-request-id': 'private-request' } }),
  };
}

class ReadJob extends Job {
  async handle() { await query(); }
}

beforeEach(() => {
  Performance.reset();
  Queue.configure({ default: 'sync', connections: { sync: { driver: 'sync' }, memory: { driver: 'memory' } } });
  Connection.configure({ default: 'sqlite', connections: { sqlite: { driver: 'sqlite', filename: ':memory:' } } });
});

afterEach(async () => {
  Performance.reset();
  vi.restoreAllMocks();
  await Queue.stop();
  await Connection.disconnect();
});

describe('request and job performance boundaries', () => {
  it('bypasses run entirely while disabled, including when disabled after hook construction', async () => {
    const run = vi.spyOn(Performance, 'run');
    const input = { event: event('/api/accounts/[id]'), resolve: async () => new Response('ok') };
    const hooks = createSvelarHooks();
    await hooks(input);
    await Queue.dispatchSync(new ReadJob());
    expect(run).not.toHaveBeenCalled();
    Performance.configure({ enabled: true });
    await hooks(input);
    Performance.reset();
    await hooks(input);
    await Queue.dispatch(new ReadJob());
    expect(run).toHaveBeenCalledOnce();
    expect(Performance.snapshot().operations).toEqual([]);
  });

  it('times i18n through resolve once, isolates nested job queries and restores request context', async () => {
    const app = createSvelarApp({
      secret: 'fixture-only-request-performance-secret', sessionStore: new MemorySessionStore(),
      i18n: { async paraglideMiddleware(request, next) {
        await query();
        return next({ request, locale: 'en' });
      } },
    });
    Performance.configure({ enabled: true, slowQueryMs: 0, repeatThreshold: 2 });
    const id = '/(api)/accounts/[id=uuid]';
    const response = await app.handle({ event: event(id), resolve: async () => {
      await Queue.dispatchSync(new ReadJob());
      await query();
      return new Response(String(ApplicationContext.get('requestId')));
    } });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('private-request');
    expect(response.headers.get('x-request-id')).toBe('private-request');
    expect(operation('request')).toMatchObject({ count: 1, failures: 0 });
    expect(operation('request ' + id)?.count).toBe(1);
    expect(operation('job ReadJob')?.count).toBe(1);
    const snapshot = Performance.snapshot();
    expect(snapshot.recent.map(item => [item.type, item.template])).toEqual([
      ['slow-query', id], ['slow-query', 'ReadJob'], ['slow-query', id], ['repeated-query-candidate', id],
    ]);
    expect(JSON.stringify(snapshot)).not.toContain('private');
  });

  it('records handled server failures but never labels unmatched routes with the request URL', async () => {
    const hooks = createSvelarHooks({ onError: () => new Response('handled', { status: 503 }) });
    Performance.configure({ enabled: true, slowQueryMs: 0 });
    const response = await hooks({ event: event(null), resolve: async () => {
      await query();
      throw new Error('private-error');
    } });
    expect(response.status).toBe(503);
    expect(await response.text()).toBe('handled');
    expect(operation('request')).toMatchObject({ count: 1, failures: 1 });
    expect(Performance.snapshot().recent).toEqual([expect.objectContaining({ scope: 'request', template: undefined })]);
    expect(JSON.stringify(Performance.snapshot())).not.toMatch(/private|accounts/);
  });

  it('times polling attempts separately and uses only the registered job key', async () => {
    class RetriedJob extends Job {
      retryDelay = 0;
      async handle() {
        await query();
        if (this.attempts === 1) throw new Error('private-retry');
      }
    }
    Queue.register(RetriedJob, { name: 'billing.retry' });
    Performance.configure({ enabled: true, slowQueryMs: 0, repeatThreshold: 2 });
    await Queue.dispatch(new RetriedJob(), {
      connection: 'memory', queue: 'private-queue', jobId: 'private-job', context: { tenantId: 'private-tenant' },
    });
    expect(Performance.snapshot().operations).toEqual([]);
    expect(await Queue.work({ connection: 'memory', queue: 'private-queue', maxJobs: 1 })).toBe(1);
    expect(operation('job billing.retry')).toMatchObject({ count: 2, failures: 1 });
    expect(operation('job')).toMatchObject({ count: 2, failures: 1 });
    const snapshot = Performance.snapshot();
    expect(snapshot.repeatCandidates).toBe(0);
    expect(snapshot.recent.map(item => item.template)).toEqual(['billing.retry', 'billing.retry']);
    expect(JSON.stringify(snapshot)).not.toMatch(/private|RetriedJob/);
  });

  it('does not combine matching queries from distinct chain members or retries', async () => {
    class FirstJob extends Job {
      retryDelay = 0;
      async handle() {
        await query();
        if (this.attempts === 1) throw new Error('retry');
      }
    }
    Queue.register(FirstJob, { name: 'first.step' });
    Performance.configure({ enabled: true, slowQueryMs: 0, repeatThreshold: 2 });
    await Queue.chain([new FirstJob(), new ReadJob()]);
    expect(operation('job ChainedJob')).toMatchObject({ count: 1, failures: 0 });
    expect(operation('job first.step')).toMatchObject({ count: 2, failures: 1 });
    expect(Performance.snapshot().recent.map(item => item.template)).toEqual(['first.step', 'first.step', 'ReadJob']);
    expect(Performance.snapshot().repeatCandidates).toBe(0);
  });

  it('isolates concurrent deliveries through the Redis processor, even without operations indexing', async () => {
    const deliveries = ['private-one', 'private-two'].map(id => ({
      id, attemptsMade: 0, data: { jobClass: 'reports.read', payload: '{}', context: { tenantId: id } },
    }));
    class Worker extends EventEmitter {
      constructor(_queue: string, private process: (job: typeof deliveries[number]) => Promise<void>) { super(); }
      async run() {
        await Promise.all(deliveries.map(async job => {
          await this.process(job);
          this.emit('completed', job);
        }));
        await Queue.stop();
      }
      async close() {}
    }
    vi.doMock('bullmq', () => ({ Worker }));
    try {
      Queue.configure({ default: 'redis', connections: {
        redis: { driver: 'redis', workerHeartbeat: false, operationsIndex: 'off' },
      } });
      Queue.register(ReadJob, { name: 'reports.read' });
      Performance.configure({ enabled: true, slowQueryMs: 0, repeatThreshold: 2 });
      expect(await Queue.work({ concurrency: 2 })).toBe(2);
      expect(operation('job reports.read')).toMatchObject({ count: 2, failures: 0 });
      const snapshot = Performance.snapshot();
      expect(snapshot.repeatCandidates).toBe(0);
      expect(snapshot.recent.map(item => item.template)).toEqual(['reports.read', 'reports.read']);
      expect(JSON.stringify(snapshot)).not.toContain('private');
    } finally {
      vi.doUnmock('bullmq');
    }
  });
});
