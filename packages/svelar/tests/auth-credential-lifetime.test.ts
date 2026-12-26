import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthManager, signJwt, verifyJwt } from '../src/auth/index.js';
import { Connection } from '../src/database/Connection.js';
import { svelarCoreMigrations } from '../src/database/CoreMigrations.js';
import { Migrator } from '../src/database/Migration.js';
import { Schema } from '../src/database/SchemaBuilder.js';
import { EmailTemplates } from '../src/email-templates/index.js';
import { Hash } from '../src/hashing/Hash.js';
import { Mailer } from '../src/mail/index.js';
import { Model } from '../src/orm/Model.js';
import { Session } from '../src/session/index.js';

const secret = 'credential-lifetime-secret';
class Account extends Model { static table = 'users'; static timestamps = false; }
const credentials = { email: 'owner@example.com', password: 'old-secret' };

describe('credential lifetime', () => {
  let root: string;
  const manager = (expiresIn: number | string = 60) => new AuthManager({
    guard: 'jwt', model: Account, audit: false, jwt: { secret, expiresIn, refreshTokens: true, refreshExpiresIn: '30d' },
  });

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'svelar-credentials-'));
    await Connection.disconnect();
    Connection.configure({ default: 'sqlite', connections: { sqlite: { driver: 'sqlite', filename: join(root, 'db.sqlite') } } });
    await new Migrator().fresh(svelarCoreMigrations());
    await new Schema().createTable('users', (table) => {
      table.increments('id');
      table.string('email');
      table.string('name').nullable();
      table.string('password');
    });
    Hash.configure({ driver: 'scrypt', scryptCost: 16384 });
    EmailTemplates.configure({ driver: 'memory' });
    EmailTemplates.registerDefaults();
    Mailer.configure({ default: 'null', mailers: { null: { driver: 'null' } } });
    await Account.create({ email: credentials.email, name: 'Owner', password: await Hash.make(credentials.password) });
  });
  afterEach(async () => { await Connection.disconnect(); await rm(root, { recursive: true, force: true }); });

  const signIn = async () => { const session = new Session(Session.generateId()); expect(await manager().attempt(credentials, session)).not.toBeNull(); return session; };
  const changePassword = async () => Account.where('email', credentials.email).update({ password: await Hash.make('new-secret') });

  it('ends sessions, access tokens and refresh tokens when the password is reset', async () => {
    const session = await signIn();
    const pair = (await manager().attemptJwt(credentials))!;
    expect(await manager().resolveFromSession(session)).not.toBeNull();
    expect(await manager().resolveFromToken(pair.token)).not.toBeNull();

    let token = '';
    const auth = manager();
    (auth as any).sendAuthEmail = async (_name: string, _to: string, vars: { resetUrl: string }) => { token = new URL(vars.resetUrl).searchParams.get('token')!; };
    await auth.sendPasswordReset(credentials.email);
    expect(await auth.resetPassword(token, credentials.email, 'new-secret')).toBe(true);

    expect(await manager().resolveFromSession(session)).toBeNull();
    expect(session.has('auth_user_id')).toBe(false);
    expect(await manager().resolveFromToken(pair.token)).toBeNull();
    expect(await manager().refreshJwt(pair.refreshToken!)).toBeNull();
  });

  it('keeps only the refreshed session after a user changes their own password', async () => {
    const current = await signIn();
    const other = await signIn();
    const auth = manager();
    const user = (await auth.resolveFromSession(current))!;
    await changePassword();
    await auth.refreshSession(user, current);
    expect(await manager().resolveFromSession(current)).not.toBeNull();
    expect(await manager().resolveFromSession(other)).toBeNull();
  });

  it('adopts sessions opened before the upgrade, then binds them', async () => {
    const legacy = new Session(Session.generateId(), { auth_user_id: 1 });
    expect(await manager().resolveFromSession(legacy)).not.toBeNull();
    await changePassword();
    expect(await manager().resolveFromSession(legacy)).toBeNull();
  });

  it('follows an app that switches auth_user_id in the session itself', async () => {
    const other = await Account.create({ email: 'other@example.com', name: 'Other', password: await Hash.make('other-secret') });
    const session = await signIn();
    session.set('auth_user_id', other.getAttribute('id'));
    expect((await manager().resolveFromSession(session))?.getAttribute('email')).toBe('other@example.com');
    await Account.where('email', 'other@example.com').update({ password: await Hash.make('changed') });
    expect(await manager().resolveFromSession(session)).toBeNull();
  });

  it.each([[90, 90], ['90', 90], ['15m', 900], ['24h', 86400], ['7d', 604800]])('issues a token that expires for expiresIn %j', async (expiresIn, seconds) => {
    const payload = verifyJwt((await manager(expiresIn).attemptJwt(credentials))!.token, secret)!;
    expect(payload.exp - payload.iat).toBe(seconds);
  });

  it.each(['soon', '', '-1h', 0, -5, 1.5, Number.NaN, Infinity])('rejects expiresIn %j when auth is configured', (expiresIn) => {
    expect(() => manager(expiresIn as any)).toThrow('jwt.expiresIn');
  });

  it('refuses tokens already issued without a usable expiry', async () => {
    const now = Math.floor(Date.now() / 1000);
    expect(verifyJwt(signJwt({ sub: 1, iat: now, exp: `${now}24h` as any }, secret), secret)).toBeNull();
    for (const exp of [`${now}24h`, undefined, null, 0]) {
      expect(await manager().resolveFromToken(signJwt({ sub: 1, iat: now, exp: exp as any }, secret))).toBeNull();
    }
    // Tokens issued before the password claim existed stay valid until they expire.
    expect(await manager().resolveFromToken(signJwt({ sub: 1, iat: now, exp: now + 60 }, secret))).not.toBeNull();
  });
});
