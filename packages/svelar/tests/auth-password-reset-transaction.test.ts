import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthManager, type AuthAuditEvent } from '../src/auth/Auth.js';
import { Connection } from '../src/database/Connection.js';
import { CreatePasswordResetsTable, CreateRefreshTokensTable } from '../src/database/CoreMigrations.js';
import { Schema } from '../src/database/SchemaBuilder.js';
import { Hash } from '../src/hashing/Hash.js';
import { Model } from '../src/orm/Model.js';
import { QueryBuilder } from '../src/orm/QueryBuilder.js';

const email = 'reset@example.test';
const secret = 'password-reset-fixture-key';
const digest = (token: string) => createHmac('sha256', secret).update(token).digest('hex');
const resets = () => new QueryBuilder('password_resets');
const refresh = () => new QueryBuilder('refresh_tokens');

class Account extends Model {
  static table = 'accounts';
  static timestamps = false;
  static primaryKey = 'account_id';
}

function manager(record: (event: AuthAuditEvent) => void = () => {}, model = Account) {
  return new AuthManager({
    guard: 'jwt', model, identifierColumn: 'login', passwordColumn: 'secret_hash',
    jwt: { secret, refreshTokens: true }, audit: { record },
  });
}

async function createAccount() {
  await new Schema().createTable(Account.table, (table) => {
    table.string('account_id').primary();
    table.string('login').unique();
    table.string('secret_hash');
  });
  await Account.create({ account_id: 'subject', login: email, secret_hash: 'original' });
}

async function issue(token: string, lifetime = 60_000) {
  await resets().insert({
    email, token: digest(token), expires_at: new Date(Date.now() + lifetime).toISOString(),
    created_at: new Date().toISOString(),
  });
}

async function password() {
  return (await Account.findOrFail('subject')).getAttribute('secret_hash');
}

// Interleave a real database change after lookup, without mocking token queries or transaction outcomes.
function duringHash(change: () => Promise<unknown>) {
  const make = Hash.make.bind(Hash);
  vi.spyOn(Hash, 'make').mockImplementationOnce(async (value) => {
    await change();
    return make(value);
  });
}

beforeEach(async () => {
  await Connection.disconnect();
  Connection.configure({ default: 'auth', connections: {
    auth: { driver: 'sqlite', filename: ':memory:' },
    separate: { driver: 'sqlite', filename: ':memory:' },
  } });
  await createAccount();
  await new CreatePasswordResetsTable().up();
  await new CreateRefreshTokensTable().up();
  await issue('valid');
  await refresh().insert({
    user_id: 'subject', token: digest('refresh'), expires_at: new Date(Date.now() + 60_000).toISOString(),
    created_at: new Date().toISOString(), revoked_at: null,
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Connection.disconnect();
});

describe('password reset transaction', () => {
  it('lets only one racing caller change the password and revoke refresh tokens', async () => {
    const record = vi.fn();
    const auth = manager(record);
    const make = Hash.make.bind(Hash);
    let release!: () => void;
    const ready = new Promise<void>((resolve) => { release = resolve; });
    let waiting = 0;
    vi.spyOn(Hash, 'make').mockImplementation(async (value) => {
      if (++waiting === 2) release();
      await ready;
      return make(value);
    });
    const choices = ['first', 'second'];
    const outcomes = await Promise.all(choices.map((value) => auth.fork().resetPassword('valid', email, value)));
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    expect(await Hash.verify(choices[outcomes.indexOf(true)], await password())).toBe(true);
    expect(await resets().count()).toBe(0);
    expect((await refresh().firstOrFail()).revoked_at).not.toBeNull();
    expect(record).toHaveBeenCalledExactlyOnceWith({
      action: 'auth.tokens.revoked', method: 'refresh', outcome: 'revoked', subjectId: 'subject', affected: 1,
    });
    expect(await auth.resetPassword('valid', email, 'replay')).toBe(false);
  });

  it('restores the password, every reset and the refresh token when revocation audit fails', async () => {
    await issue('other');
    const prior = await resets().orderBy('token').get();
    const failure = new Error('audit unavailable');
    const auth = manager(() => { throw failure; });
    await expect(auth.resetPassword('valid', email, 'new')).rejects.toBe(failure);
    expect(await password()).toBe('original');
    expect(await resets().orderBy('token').get()).toEqual(prior);
    expect((await refresh().firstOrFail()).revoked_at).toBeNull();
    expect(await manager().resetPassword('valid', email, 'retry')).toBe(true);
    expect(await resets().count()).toBe(0);
  });

  it('propagates database failures without committing a password change or consuming the token', async () => {
    await new CreateRefreshTokensTable().down();
    await expect(manager().resetPassword('valid', email, 'new')).rejects.toThrow('refresh_tokens');
    expect(await password()).toBe('original');
    expect((await resets().firstOrFail()).token).toBe(digest('valid'));
  });

  it.each(['deleted', 'renamed'])('rolls back the claim if the account is %s during hashing', async (change) => {
    const record = vi.fn();
    duringHash(() => change === 'deleted'
      ? Account.where('login', email).delete()
      : Account.where('login', email).update({ login: 'changed@example.test' }));
    expect(await manager(record).resetPassword('valid', email, 'new')).toBe(false);
    if (change === 'renamed') expect(await password()).toBe('original');
    expect((await resets().firstOrFail()).token).toBe(digest('valid'));
    expect((await refresh().firstOrFail()).revoked_at).toBeNull();
    expect(record).not.toHaveBeenCalled();
  });

  it.each(['replaced', 'expired'])('rejects a token %s during hashing', async (change) => {
    duringHash(() => resets().where('email', email).update(change === 'replaced'
      ? { token: digest('replacement') } : { expires_at: new Date(0).toISOString() }));
    expect(await manager().resetPassword('valid', email, 'new')).toBe(false);
    expect(await password()).toBe('original');
    expect((await refresh().firstOrFail()).revoked_at).toBeNull();
    if (change === 'replaced') expect((await resets().firstOrFail()).token).toBe(digest('replacement'));
  });

  it('does not invalidate a fresh sibling token when rejecting an expired one', async () => {
    await issue('expired', -60_000);
    expect(await manager().resetPassword('expired', email, 'new')).toBe(false);
    expect(await resets().get()).toMatchObject([{ token: digest('valid') }]);
  });

  it('fails closed before writing to a model outside the auth transaction', async () => {
    class SeparateAccount extends Account { static connection = 'separate'; }
    await Connection.usingConnection('separate', createAccount);
    await expect(manager(undefined, SeparateAccount).resetPassword('valid', email, 'new')).rejects.toThrow(/same .*connection/i);
    expect(await Connection.usingConnection('separate', password)).toBe('original');
    expect((await resets().firstOrFail()).token).toBe(digest('valid'));
    expect((await refresh().firstOrFail()).revoked_at).toBeNull();
  });
});
