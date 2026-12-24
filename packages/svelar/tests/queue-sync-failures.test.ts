import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Connection } from '../src/database/Connection.js';
import { svelarCoreMigrations } from '../src/database/CoreMigrations.js';
import { Migrator } from '../src/database/Migration.js';
import { Job, Queue } from '../src/queue/index.js';
import { ApplicationContext } from '../src/support/Context.js';

describe('synchronous queue failures', () => {
  beforeEach(async () => {
    await Queue.stop();
    Queue.configure({ default: 'sync', connections: { sync: { driver: 'sync' } } });
    Connection.configure({ default: 'sqlite', connections: { sqlite: { driver: 'sqlite', filename: ':memory:' } } });
    await new Migrator().fresh(svelarCoreMigrations());
  });

  afterEach(async () => {
    await Queue.stop();
    await Connection.disconnect();
  });

  it.each([undefined, null, false, 0, '', NaN, 0n])('records an exhausted falsy rejection (case %#)', async (reason) => {
    const failed = vi.fn<(error: Error) => void>();
    const events: string[] = [];
    class RejectingJob extends Job {
      maxAttempts = 2;
      async handle() {
        events.push('handle-' + this.attempts);
        if (this.attempts === 1) throw new Error('first attempt');
        throw reason;
      }
      async retrying(attempt: number) {
        await Promise.resolve();
        events.push('retry-' + attempt);
      }
      async failed(error: Error) {
        await Promise.resolve();
        events.push('failed-' + this.attempts);
        expect(ApplicationContext.get('jobId')).toBe(this.id);
        failed(error);
      }
    }

    const job = new RejectingJob();
    await Queue.dispatchSync(job);
    expect(events).toEqual(['handle-1', 'retry-1', 'handle-2', 'failed-2']);
    expect(failed).toHaveBeenCalledExactlyOnceWith(expect.any(Error));
    const error = failed.mock.calls[0][0];
    expect(error).toHaveProperty('cause');
    expect(error.cause).toBe(reason);
    expect(await Queue.failed()).toMatchObject([{
      jobClass: 'RejectingJob', originalJobId: job.id, exception: expect.stringContaining('non-Error'),
    }]);
  });

  it('keeps the original Error and records it even when the async failure hook rejects', async () => {
    const original = new Error('original job failure');
    const hookError = new Error('failed hook error');
    const failed = vi.fn();
    class HookFailureJob extends Job {
      maxAttempts = 1;
      async handle() { throw original; }
      async failed(error: Error) { failed(error); throw hookError; }
    }
    await expect(Queue.dispatch(new HookFailureJob())).rejects.toBe(hookError);
    expect(failed).toHaveBeenCalledExactlyOnceWith(original);
    expect(failed.mock.calls[0][0]).toBe(original);
    expect(await Queue.failed()).toMatchObject([{ exception: expect.stringContaining(original.message) }]);
  });

  it('does not call failed or write a failure after a successful retry', async () => {
    const failed = vi.fn();
    class RecoveredJob extends Job {
      async handle() { if (this.attempts === 1) throw false; }
      failed(error: Error) { failed(error); }
    }
    const job = new RecoveredJob();
    await Queue.dispatch(job);
    expect(job.attempts).toBe(2);
    expect(failed).not.toHaveBeenCalled();
    expect(await Queue.failed()).toEqual([]);
  });
});
