import { AsyncLocalStorage } from 'node:async_hooks';
import { createHmac, randomBytes } from 'node:crypto';
import { singleton } from './singleton.js';

export type PerformanceScope = 'request' | 'job';

export interface PerformanceEvent {
  type: 'slow-query' | 'repeated-query-candidate';
  scope: PerformanceScope | null;
  template?: string;
  timestamp: number;
  durationMs: number;
  failed: boolean;
  /** Keyed per configuration. Never a SQL string or a binding. */
  fingerprint: string;
  occurrences?: number;
}

/** Structural subset of an OpenTelemetry tracer. No SDK or exporter is required. */
export interface PerformanceTracer {
  startSpan(name: string): {
    setAttribute?(key: string, value: string | number | boolean): unknown;
    end(): void;
  };
}

export interface PerformanceOptions {
  enabled: boolean;
  /** Inclusive wall time for Connection.raw(), including acquisition. Defaults to 100 ms. */
  slowQueryMs?: number;
  /** Emit once at this many successful matches within a single run(). Defaults to 5. */
  repeatThreshold?: number;
  /** Number of recent durations retained per operation, 1..1024. */
  sampleSize?: number;
  /** Best-effort notification. Asynchronous listeners are not awaited. */
  onEvent?: (event: Readonly<PerformanceEvent>) => unknown;
  tracer?: PerformanceTracer;
}

export interface PerformanceOperation {
  name: string;
  count: number;
  failures: number;
  samples: number;
  p95Ms: number;
}

interface ProcessReadings {
  /** Cumulative process CPU time in microseconds, not utilization. */
  cpuUsage: { user: number; system: number };
  memoryUsage: { rss: number; heapUsed: number; heapTotal: number; external: number };
}

export interface PerformanceSnapshot extends ProcessReadings {
  enabled: boolean;
  operations: PerformanceOperation[];
  slowQueries: number;
  repeatCandidates: number;
  /** Successful queries excluded from repeat tracking after the per-scope shape limit. */
  untrackedQueries: number;
  recent: PerformanceEvent[];
}

interface Scope {
  kind: PerformanceScope;
  template?: string;
  generation: symbol;
  closed: boolean;
  repeats: Map<string, number>;
}

interface Operation {
  count: number;
  failures: number;
  durations: number[];
}

type RecorderOptions = PerformanceOptions & Required<Pick<PerformanceOptions, 'slowQueryMs' | 'repeatThreshold' | 'sampleSize'>>;

const maxQueryShapes = 128;
const maxCustomOperations = 64;
const maxTemplatesPerScope = 64;
const recentLimit = 64;

class Recorder {
  readonly generation = Symbol();
  readonly key = randomBytes(32);
  readonly operations = new Map<string, Operation>();
  private readonly labels = new Set<string>();
  private readonly templates = { request: new Set<string>(), job: new Set<string>() };
  readonly recent: PerformanceEvent[] = [];
  slowQueries = 0;
  repeatCandidates = 0;
  untrackedQueries = 0;

  constructor(readonly options: RecorderOptions) {}

  template(kind: PerformanceScope, value?: string | null): string | undefined {
    const names = this.templates[kind];
    if (!value || typeof value !== 'string' || value.length > 160) return;
    if (names.has(value)) return value;
    if (names.size >= maxTemplatesPerScope) return;
    const valid = kind === 'request'
      ? !value.includes('//') && /^\/[A-Za-z0-9_./()[\]=+-]*$/.test(value)
      : /^[A-Za-z_][A-Za-z0-9_.:-]*$/.test(value);
    if (!valid) return;
    names.add(value);
    return value;
  }

  label(name: string): string {
    if (this.labels.has(name)) return name;
    if (this.labels.size >= maxCustomOperations || typeof name !== 'string' || name.length > 64
      || !/^[a-z]+(?:[._-][a-z]+)*$/i.test(name) || name === 'request' || name === 'job' || name === 'db.query') return 'other';
    // Reserve before awaiting work: concurrent first calls must share the same cap.
    this.labels.add(name);
    return name;
  }

  record(name: string, duration: number, failed: boolean): void {
    let operation = this.operations.get(name);
    if (!operation) {
      operation = { count: 0, failures: 0, durations: [] };
      this.operations.set(name, operation);
    }
    operation.durations[operation.count % this.options.sampleSize] = duration;
    operation.count++;
    if (failed) operation.failures++;
  }

  summary(): PerformanceOperation[] {
    return Array.from(this.operations, ([name, { count, failures, durations }]) => {
      // Sort a copy only on demand. Keep the write path and ring order independent of reads.
      const sorted = [...durations].sort((a, b) => a - b);
      return { name, count, failures, samples: sorted.length, p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1] };
    });
  }
}

class PerformanceManager {
  private recorder?: Recorder;
  /** null suppresses instrumentation inside observers, including asynchronous DB sinks. */
  private readonly scopes = new AsyncLocalStorage<Scope | null>();

  get enabled(): boolean { return this.recorder !== undefined; }

  /** Bootstrap once. Reconfiguration starts a fresh window and invalidates in-flight scopes. */
  configure(options: PerformanceOptions): void {
    if (options.enabled !== true) return this.reset();
    const { slowQueryMs = 100, repeatThreshold = 5, sampleSize = 256 } = options;
    if (!Number.isFinite(slowQueryMs) || slowQueryMs < 0) throw new RangeError('slowQueryMs must be non-negative.');
    if (!Number.isSafeInteger(repeatThreshold) || repeatThreshold < 2) throw new RangeError('repeatThreshold must be an integer >= 2.');
    if (!Number.isInteger(sampleSize) || sampleSize < 1 || sampleSize > 1024) throw new RangeError('sampleSize must be an integer in 1..1024.');
    this.recorder = new Recorder({ ...options, slowQueryMs, repeatThreshold, sampleSize });
  }

  /** Disable and discard data, callbacks and fingerprint key. */
  reset(): void { this.recorder = undefined; }

  /** Only supply a router template ID or registered job key, never a resolved URL or payload. */
  async run<T>(kind: PerformanceScope, work: () => T | Promise<T>, template?: string | null): Promise<T> {
    const recorder = this.recorder;
    if (!recorder || this.scopes.getStore() === null) return work();
    if (kind !== 'request' && kind !== 'job') throw new TypeError('Expected request or job scope.');
    const scope: Scope = { kind, template: recorder.template(kind, template), generation: recorder.generation, closed: false, repeats: new Map() };
    return this.scopes.run(scope, async () => {
      try {
        return await this.time(kind, work);
      } finally {
        scope.closed = true;
        scope.repeats.clear();
      }
    });
  }

  /** Supply a fixed operation name, never a URL, payload, user identifier or query. */
  measure<T>(name: string, work: () => T | Promise<T>): Promise<T> {
    return this.time({ custom: name }, work);
  }

  /** Instrument a driver operation without ever accepting its bindings or result as telemetry. */
  query<T>(sql: string, connection: string, work: () => Promise<T>): Promise<T> {
    return this.time('db.query', work, sql, connection);
  }

  private async time<T>(operation: PerformanceScope | 'db.query' | { custom: string }, work: () => T | Promise<T>, sql?: string, connection?: string): Promise<T> {
    const recorder = this.recorder;
    const scope = this.scopes.getStore();
    if (!recorder || scope === null || scope?.closed || (scope && scope.generation !== recorder.generation)) return work();
    // Suppressed observers and stale scopes must not consume the live label budget.
    const name = typeof operation === 'string' ? operation : recorder.label(operation.custom);
    const tracer = recorder.options.tracer;
    const span = tracer && this.observe(() => tracer.startSpan('svelar.' + name));
    const started = performance.now();
    let failed = true;
    try {
      const value = await work();
      failed = name === 'request' && value instanceof Response && value.status >= 500;
      return value;
    } finally {
      const durationMs = performance.now() - started;
      if (span) this.observe(() => {
        try {
          span.setAttribute?.('svelar.failed', failed);
          if (scope) span.setAttribute?.('svelar.scope', scope.kind);
          if (scope?.template) span.setAttribute?.('svelar.template', scope.template);
        } finally { span.end(); }
      });
      if (this.recorder === recorder && !scope?.closed) {
        recorder.record(name, durationMs, failed);
        if (scope?.template && name === scope.kind) recorder.record(name + ' ' + scope.template, durationMs, failed);
        if (typeof sql === 'string' && typeof connection === 'string') {
          this.recordQuery(recorder, scope, sql, connection, durationMs, failed);
        }
      }
    }
  }

  private recordQuery(recorder: Recorder, scope: Scope | undefined, sql: string, connection: string, durationMs: number, failed: boolean): void {
    const slow = durationMs >= recorder.options.slowQueryMs;
    if (!slow && (!scope || failed)) return;
    // Exact parameterized templates only. Do not parse SQL or retain even raw literals.
    const fingerprint = createHmac('sha256', recorder.key).update(JSON.stringify(connection)).update(sql).digest('hex').slice(0, 32);
    let occurrences = 0;
    if (scope && !failed) {
      const count = scope.repeats.get(fingerprint);
      if (count !== undefined || scope.repeats.size < maxQueryShapes) {
        occurrences = (count ?? 0) + 1;
        scope.repeats.set(fingerprint, occurrences);
      } else recorder.untrackedQueries++;
    }
    if (!slow && occurrences !== recorder.options.repeatThreshold) return;
    const details = { timestamp: Date.now(), scope: scope?.kind ?? null, template: scope?.template, durationMs, failed, fingerprint };
    if (slow) {
      recorder.slowQueries++;
      this.emit(recorder, { type: 'slow-query', ...details });
    }
    if (occurrences === recorder.options.repeatThreshold && recorder === this.recorder) {
      recorder.repeatCandidates++;
      this.emit(recorder, { type: 'repeated-query-candidate', ...details, occurrences });
    }
  }

  private emit(recorder: Recorder, event: PerformanceEvent): void {
    recorder.recent.push(Object.freeze(event));
    if (recorder.recent.length > recentLimit) recorder.recent.shift();
    const listener = recorder.options.onEvent;
    if (listener) this.observe(() => {
      const result = listener(event);
      if (result) void Promise.resolve(result).catch(() => {});
    });
  }

  private observe<T>(callback: () => T): T | undefined {
    try { return this.scopes.run(null, callback); }
    catch { return undefined; } // An exporter must not replace the application's result or error.
  }

  /** Process-local totals and rolling nearest-rank p95. Accept existing dashboard readings. */
  snapshot(readings?: ProcessReadings): PerformanceSnapshot {
    const recorder = this.recorder;
    const { user, system } = readings?.cpuUsage ?? process.cpuUsage();
    const { rss, heapUsed, heapTotal, external } = readings?.memoryUsage ?? process.memoryUsage();
    return {
      enabled: this.enabled,
      cpuUsage: { user, system },
      memoryUsage: { rss, heapUsed, heapTotal, external },
      operations: recorder?.summary() ?? [],
      slowQueries: recorder?.slowQueries ?? 0,
      repeatCandidates: recorder?.repeatCandidates ?? 0,
      untrackedQueries: recorder?.untrackedQueries ?? 0,
      recent: recorder?.recent.map(event => ({ ...event })) ?? [],
    };
  }
}

export const Performance = singleton('svelar.performance', () => new PerformanceManager());
