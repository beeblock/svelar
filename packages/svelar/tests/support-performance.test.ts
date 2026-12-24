import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Connection } from '../src/database/Connection.js';
import { ApplicationContext, Performance, type PerformanceEvent } from '../src/support/index.js';

const sql = 'SELECT ? AS value';
const query = (value = 'binding-private') => Connection.raw(sql, [value]);

beforeEach(() => {
  Performance.reset();
  Connection.configure({
    default: 'private-connection',
    connections: {
      'private-connection': { driver: 'sqlite', filename: ':memory:' },
      secondary: { driver: 'sqlite', filename: ':memory:' },
    },
  });
});

afterEach(async () => {
  Performance.reset();
  vi.restoreAllMocks();
  await Connection.disconnect();
});

describe('opt-in performance telemetry', () => {
  it('bypasses instrumentation by default and when explicitly disabled', async () => {
    const instrument = vi.spyOn(Performance, 'query');
    const startSpan = vi.fn();
    const onEvent = vi.fn();
    expect(Performance.enabled).toBe(false);
    expect(await query()).toEqual([{ value: 'binding-private' }]);
    Performance.configure({ enabled: false, slowQueryMs: 0, tracer: { startSpan }, onEvent });
    expect(await Performance.run('request', () => Performance.measure('db.read', query))).toEqual([{ value: 'binding-private' }]);
    expect(Performance.snapshot()).toMatchObject({ enabled: false, operations: [], recent: [] });
    expect(instrument).not.toHaveBeenCalled();
    expect(startSpan).not.toHaveBeenCalled();
    expect(onEvent).not.toHaveBeenCalled();
  });

  it.each([
    { sampleSize: 0 }, { sampleSize: 1025 }, { sampleSize: 1.5 }, { slowQueryMs: NaN },
    { slowQueryMs: -1 }, { repeatThreshold: 1 }, { repeatThreshold: Infinity },
  ])('rejects invalid settings without enabling instrumentation: %o', options => {
    expect(() => Performance.configure({ enabled: true, ...options })).toThrow(RangeError);
    expect(Performance.enabled).toBe(false);
  });

  it('uses rolling nearest-rank p95, keeps totals and never mutates the ring during reads', async () => {
    Performance.configure({ enabled: true, sampleSize: 20 });
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const measure = (duration: number) => Performance.measure('cache.read', () => { clock += duration; });
    await measure(500);
    for (let duration = 1; duration <= 19; duration++) await measure(duration);
    expect(Performance.snapshot().operations).toEqual([
      { name: 'cache.read', count: 20, failures: 0, samples: 20, p95Ms: 19 },
    ]);
    await measure(0);
    expect(Performance.snapshot().operations[0]).toMatchObject({ count: 21, samples: 20, p95Ms: 18 });
    const error = new Error('private-error');
    await expect(Performance.measure('cache.read', () => { throw error; })).rejects.toBe(error);
    expect(Performance.snapshot().operations[0]).toMatchObject({ count: 22, failures: 1, samples: 20 });
  });

  it('bounds operation names even for concurrent work and groups unsafe labels', async () => {
    Performance.configure({ enabled: true });
    await Performance.measure('/account/123?token=sensitive', () => true);
    await Promise.all(Array.from({ length: 100 }, (_, i) =>
      Performance.measure('item.' + String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26)), async () => i)));
    const { operations } = Performance.snapshot();
    expect(operations).toHaveLength(65);
    expect(operations.find(row => row.name === 'other')?.count).toBe(37);
    expect(JSON.stringify(operations)).not.toContain('sensitive');
  });

  it('does not reserve names for suppressed measurements from an event sink', async () => {
    const nested = vi.fn();
    Performance.configure({ enabled: true, slowQueryMs: 0, onEvent() {
      for (let i = 1; i <= 64; i++) void Performance.measure('a'.repeat(i), nested);
    } });
    await query();
    await Performance.measure('cache.read', () => true);
    expect(nested).toHaveBeenCalledTimes(64);
    expect(Performance.snapshot().operations.map(row => row.name)).toEqual(['db.query', 'cache.read']);
  });

  it.each(['request', 'job'] as const)('caps %s template labels across metrics, events and spans', async kind => {
    const labels = new Set<unknown>();
    Performance.configure({ enabled: true, slowQueryMs: 0, tracer: { startSpan: () => ({
      setAttribute(key, value) { if (key === 'svelar.template') labels.add(value); }, end() {},
    }) } });
    const prefix = kind === 'request' ? '/route/' : 'jobs.';
    for (const unsafe of ['https://private/path', '/path?token=private', '//private', prefix + 'a'.repeat(161)]) {
      await Performance.run(kind, query, unsafe);
    }
    expect(labels.size).toBe(0);
    expect(Performance.snapshot().recent.every(event => event.template === undefined)).toBe(true);
    await Promise.all(Array.from({ length: 70 }, (_, i) => Performance.run(kind, query, prefix + i)));
    await Performance.run(kind, query, prefix + '0');
    const { operations, recent } = Performance.snapshot();
    expect(labels.size).toBe(64);
    expect(operations.filter(row => row.name.startsWith(kind + ' '))).toHaveLength(64);
    expect(operations.find(row => row.name === kind)?.count).toBe(75);
    expect(operations.find(row => row.name === kind + ' ' + prefix + '0')?.count).toBe(2);
    expect(recent.at(-2)?.template).toBeUndefined();
    expect(recent.at(-1)?.template).toBe(prefix + '0');
  });

  it('returns process CPU and memory readings and can reuse dashboard readings without copying other fields', () => {
    Performance.configure({ enabled: true });
    const live = Performance.snapshot();
    expect(live.cpuUsage.user).toBeGreaterThanOrEqual(0);
    expect(live.memoryUsage.rss).toBeGreaterThan(0);
    const measurements = {
      cpuUsage: { user: 20, system: 10, secret: 'sensitive' },
      memoryUsage: { rss: 1000, heapUsed: 200, heapTotal: 300, external: 4 },
      extra: 'sensitive',
    };
    const snapshot = Performance.snapshot(measurements);
    expect(snapshot.cpuUsage).toEqual({ user: 20, system: 10 });
    expect(snapshot.memoryUsage).toEqual(measurements.memoryUsage);
    expect(JSON.stringify(snapshot)).not.toContain('sensitive');
  });

  it('closes spans even on errors, without error text, SQL, connection names, bindings or application identity', async () => {
    const attributes: unknown[][] = [];
    const names: string[] = [];
    const end = vi.fn();
    const events: PerformanceEvent[] = [];
    Performance.configure({
      enabled: true, slowQueryMs: 0, onEvent: event => events.push(event),
      tracer: { startSpan(name) {
        names.push(name);
        return { setAttribute: (...args: unknown[]) => attributes.push(args), end };
      } },
    });
    const work = ApplicationContext.runIsolated({ teamId: 'team-private', userId: 'actor-private' }, () =>
      Performance.run('job', () => Performance.measure('invoice.load', async () => {
        expect(await query()).toEqual([{ value: 'binding-private' }]);
        await Connection.raw("SELECT 'literal-private' FROM missing_private_table");
      })));
    await expect(work).rejects.toThrow('missing_private_table');
    expect(end).toHaveBeenCalledTimes(4);
    expect(names).toEqual(['svelar.job', 'svelar.invoice.load', 'svelar.db.query', 'svelar.db.query']);
    expect(attributes).toContainEqual(['svelar.failed', true]);
    expect(attributes).toContainEqual(['svelar.scope', 'job']);
    expect(events.map(event => event.failed)).toEqual([false, true]);
    const snapshot = Performance.snapshot();
    expect(snapshot.operations).toContainEqual(expect.objectContaining({ name: 'db.query', count: 2, failures: 1 }));
    expect(JSON.stringify({ snapshot, events, names, attributes })).not.toMatch(/SELECT|private|binding|literal|actor/i);
  });

  it('isolates throwing tracers and failing async DB observers from application output and recursion', async () => {
    let sink: Promise<unknown> | undefined;
    const onEvent = vi.fn(() => {
      sink = query('observer');
      return sink.then(() => { throw new Error('sink'); });
    });
    const startSpan = vi.fn(() => { throw new Error('tracer'); });
    Performance.configure({ enabled: true, slowQueryMs: 0, onEvent, tracer: { startSpan } });
    expect(await query('application')).toEqual([{ value: 'application' }]);
    expect(await sink).toEqual([{ value: 'observer' }]);
    expect(onEvent).toHaveBeenCalledOnce();
    expect(startSpan).toHaveBeenCalledOnce();
    expect(Performance.snapshot().slowQueries).toBe(1);
    const original = new Error('original');
    Performance.configure({
      enabled: true, slowQueryMs: 0,
      onEvent: () => { throw new Error('listener'); },
      tracer: { startSpan: () => ({ end() { throw new Error('export'); } }) },
    });
    await expect(Performance.query(sql, 'main', async () => { throw original; })).rejects.toBe(original);
  });
});

describe('query observation and scope isolation', () => {
  it('shares one recorder across module reloads and rotates opaque fingerprints on reconfiguration', async () => {
    vi.resetModules();
    const support = await import('../src/support/index.js');
    expect(support.Performance).toBe(Performance);
    support.Performance.configure({ enabled: true, slowQueryMs: 0 });
    await query('one');
    await query('two');
    const [first, second] = support.Performance.snapshot().recent;
    expect(first.fingerprint).toMatch(/^[a-f0-9]{32}$/);
    expect(second.fingerprint).toBe(first.fingerprint);
    Performance.configure({ enabled: true, slowQueryMs: 0 });
    await query('one');
    expect(support.Performance.snapshot().recent[0].fingerprint).not.toBe(first.fingerprint);
  });

  it('includes SQLite connection acquisition in the threshold and preserves caller-visible results', async () => {
    Performance.configure({ enabled: true, slowQueryMs: 100 });
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const open = Connection.connection.bind(Connection);
    vi.spyOn(Connection, 'connection').mockImplementationOnce(name => {
      clock += 100;
      return open(name);
    });
    expect(await query()).toEqual([{ value: 'binding-private' }]);
    await query();
    expect(Performance.snapshot().recent).toEqual([expect.objectContaining({
      type: 'slow-query', scope: null, failed: false, durationMs: 100,
    })]);
  });

  it('isolates concurrent requests and jobs, even with the same parameterized query', async () => {
    Performance.configure({ enabled: true, slowQueryMs: 60_000, repeatThreshold: 3 });
    let resume!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    const first = Performance.run('request', async () => {
      await query('first');
      await gate;
      await query('second');
    });
    const second = Performance.run('request', async () => {
      await query('third');
      await query('fourth');
      resume();
    });
    await Promise.all([first, second]);
    expect(Performance.snapshot().repeatCandidates).toBe(0);
    await Promise.all((['request', 'job'] as const).map(kind => Performance.run(kind, async () => {
      for (const value of ['a', 'b', 'c', 'd']) await query(value);
    })));
    const snapshot = Performance.snapshot();
    expect(snapshot.repeatCandidates).toBe(2);
    expect(snapshot.recent.map(event => event.scope).sort()).toEqual(['job', 'request']);
    for (const event of snapshot.recent) {
      expect(event).toMatchObject({ type: 'repeated-query-candidate', occurrences: 3, failed: false });
    }
    expect(snapshot.operations).toContainEqual(expect.objectContaining({ name: 'db.query', count: 12 }));
  });

  it('separates connections, restores nested scopes and ignores failed or unscoped repeats', async () => {
    Performance.configure({ enabled: true, repeatThreshold: 2, slowQueryMs: 60_000 });
    await query();
    await query();
    await Performance.run('request', async () => {
      await query();
      await Connection.usingConnection('secondary', query);
      await Performance.run('job', query);
      for (let i = 0; i < 2; i++) await expect(Connection.raw('SELECT missing')).rejects.toThrow();
      expect(Performance.snapshot().repeatCandidates).toBe(0);
      await query();
    });
    expect(Performance.snapshot().recent).toEqual([expect.objectContaining({
      scope: 'request', type: 'repeated-query-candidate', occurrences: 2,
    })]);
  });

  it('bounds the per-scope shape map and recent events, returning detached copies', async () => {
    Performance.configure({ enabled: true, slowQueryMs: 0, repeatThreshold: 2 });
    await Performance.run('job', async () => {
      for (let i = 0; i < 130; i++) await Connection.raw('SELECT ' + i);
      await Connection.raw('SELECT 0');
    });
    const snapshot = Performance.snapshot();
    expect(snapshot).toMatchObject({ untrackedQueries: 2, slowQueries: 131, repeatCandidates: 1 });
    expect(snapshot.recent).toHaveLength(64);
    expect(snapshot.recent.at(-1)?.type).toBe('repeated-query-candidate');
    snapshot.recent[0].fingerprint = 'tampered';
    snapshot.operations.length = 0;
    expect(Performance.snapshot().recent[0].fingerprint).not.toBe('tampered');
    expect(Performance.snapshot().operations).toHaveLength(2);
  });

  it('does not attribute detached work or in-flight data to a subsequent configuration', async () => {
    Performance.configure({ enabled: true, slowQueryMs: 0 });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let detached!: Promise<unknown>;
    await Performance.run('request', () => {
      detached = gate.then(() => query());
    });
    release();
    await detached;
    expect(Performance.snapshot().slowQueries).toBe(0);
    await Performance.run('job', async () => {
      await query();
      Performance.configure({ enabled: true, slowQueryMs: 0 });
      await query();
    });
    expect(Performance.snapshot()).toMatchObject({ operations: [], recent: [], slowQueries: 0 });
    await query();
    expect(Performance.snapshot().slowQueries).toBe(1);
  });
});
