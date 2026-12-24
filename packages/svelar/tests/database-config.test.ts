import { describe, expect, it } from 'vitest';
import { databaseConfig } from '../src/database/index.js';
import { NewCommandTemplates } from '../src/cli/commands/NewCommandTemplates.js';

describe('generated database configuration', () => {
  it('uses the shared resolver in the app bootstrap', () => {
    expect(NewCommandTemplates.appTs()).toContain("Connection.configure(databaseConfig(config.get('database')))");
  });

  it.each(['mysql', 'mysql2'])('keeps %s URL fields free from scaffold defaults', (DB_DRIVER) => {
    const url = 'mysql://fixture:test@db.invalid:13457/review?timezone=Z';
    const { connections } = databaseConfig({ connections: {
      mysql: { host: 'localhost', port: 3306, database: 'wrong', connectionLimit: 4 },
    } }, { DB_DRIVER, DATABASE_URL: url, DB_USER: 'root', DB_PASSWORD: 'wrong', DB_MYSQL_SERVER_PUBLIC_KEY: 'key' });
    expect(connections.mysql).toEqual({ driver: 'mysql', url, serverPublicKey: 'key', connectionLimit: 4 });
    expect(connections.postgres.url).toBeUndefined();
  });

  it.each(['postgres', 'postgresql'])('never guesses prepared statement support for %s from the hostname', (DB_DRIVER) => {
    const url = 'postgresql://test:test@pool.internal:6432/db';
    const env = { DB_DRIVER, DATABASE_URL: url };
    expect(databaseConfig({}, env).connections.postgres).toEqual({ driver: 'postgres', url, prepare: false });
    expect(databaseConfig({}, { ...env, DB_PREPARE: 'true' }).connections.postgres.prepare).toBe(true);
    expect(databaseConfig({ connections: { postgres: { prepare: false } } }, { ...env, DB_PREPARE: 'true' }).connections.postgres.prepare).toBe(false);
    expect(() => databaseConfig({}, { ...env, DB_PREPARE: 'flase' })).toThrow('DB_PREPARE');
  });

  it('supports explicit URLs on both connections and retains named connections', () => {
    const options = { driver: 'sqlite' as const, filename: 'custom.sqlite' };
    const { connections } = databaseConfig({ default: 'mysql', connections: {
      mysql: { url: 'mysql://db' }, postgres: { url: 'postgres://other' }, local: options,
    } }, { DATABASE_URL: 'mysql://unused' });
    expect(connections.local).toEqual(options);
    expect(connections.mysql.url).toBe('mysql://db');
    expect(connections.postgres.url).toBe('postgres://other');
  });

  it('keeps separate fields when no URL was provided', () => {
    const { connections } = databaseConfig({ connections: { mysql: { host: 'db', url: '' } } }, { DB_PORT: '3309' });
    expect(connections.mysql).toMatchObject({ host: 'db', port: 3309, user: 'root' });
    expect(connections.mysql.url).toBeUndefined();
    expect(connections.sqlite.filename).toBe('database.db');
  });

  it('rejects a mismatched URL without exposing credentials', () => {
    expect(() => databaseConfig({}, { DB_DRIVER: 'postgres', DATABASE_URL: 'mysql://user:secret@db' }))
      .toThrow(/^Expected a postgres database URL\.$/);
  });
});
