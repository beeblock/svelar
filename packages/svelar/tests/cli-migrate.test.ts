import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Connection } from '../src/database/Connection.js';
import { Migrator } from '../src/database/Migration.js';
import { Schema } from '../src/database/SchemaBuilder.js';
import { MigrateCommand } from '../src/cli/commands/MigrateCommand.js';
import { SeedCommand } from '../src/cli/commands/SeedCommand.js';

describe('MigrateCommand', () => {
  let originalCwd: string;
  let root: string;
  const dir = 'src/lib/database/migrations';
  const valid = 'export default class Example { async up() {} async down() {} }';

  beforeEach(async () => {
    originalCwd = process.cwd();
    root = await mkdtemp(join(tmpdir(), 'svelar-cli-migrate-'));
    process.chdir(root);
    vi.stubEnv('DB_DRIVER', 'sqlite');
    vi.stubEnv('DB_PATH', ':memory:');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    process.chdir(originalCwd);
    delete (globalThis as any).__svelarSeedRan;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await Connection.disconnect();
    await rm(root, { recursive: true, force: true });
  });

  it('runs the default seeder after migrations when --seed is provided', async () => {
    const migrationsDir = join(root, 'src/lib/database/migrations');
    const seedersDir = join(root, 'src/lib/database/seeders');
    await mkdir(migrationsDir, { recursive: true });
    await mkdir(seedersDir, { recursive: true });

    await writeFile(
      join(root, 'svelar.database.json'),
      JSON.stringify({
        default: 'sqlite',
        connections: {
          sqlite: {
            driver: 'sqlite',
            filename: join(root, 'database.sqlite'),
          },
        },
      }),
    );

    await writeFile(
      join(migrationsDir, '20260101000000_create_widgets_table.ts'),
      `export default class CreateWidgetsTable {
  async up() {}
  async down() {}
}
`,
    );

    await writeFile(
      join(seedersDir, 'DatabaseSeeder.ts'),
      `export default class DatabaseSeeder {
  async run() {
    globalThis.__svelarSeedRan = (globalThis.__svelarSeedRan ?? 0) + 1;
  }
}
`,
    );

    await new MigrateCommand().handle([], { seed: true });

    expect((globalThis as any).__svelarSeedRan).toBe(1);
  });

  it('uses env defaults with migration metadata only and loads named, default and inherited exports in order', async () => {
    // disconnect() closes clients, but keeps the previous test's configured driver.
    vi.spyOn(Connection, 'getDriver').mockImplementationOnce(() => { throw new Error('Not configured'); });
    await writeFile('svelar.database.json', JSON.stringify({ migrations: { path: 'custom', table: 'custom_history' } }));
    await mkdir('custom');
    await writeFile('custom/002_named.ts', 'export class Named { async up() {} } export default Named;');
    await writeFile('custom/001_wrapper.ts', 'class Base { async up() {} } export default class Child extends Base {}');
    await writeFile('custom/types.d.ts', 'declare const unused: string;');
    await writeFile('custom/003_forward.js', 'export class Forward { async up() {} }');
    const command = new MigrateCommand();
    await command.handle([], {});
    await command.handle([], {});
    expect(Connection.getConfig().filename).toBe(':memory:');
    expect(await new Migrator({ table: 'custom_history' }).getRanMigrations()).toEqual(['001_wrapper', '002_named', '003_forward']);
    expect(await new Schema().hasTable('migrations')).toBe(false);
  });

  it.each([{}, { status: true }])('allows a real empty directory for ordinary %j', async flags => {
    await mkdir(dir, { recursive: true });
    await new MigrateCommand().handle([], flags);
    expect(await new Migrator().getRanMigrations()).toEqual([]);
  });

  it.each(['fresh', 'reset', 'refresh', 'rollback'])('refuses --%s with no executable migrations, even with force', async flag => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, '.gitkeep'), '');
    await writeFile(join(dir, 'empty.d.ts'), 'declare const unused: string;');
    const drop = vi.spyOn(Migrator.prototype, 'dropAllTables');
    const seed = vi.spyOn(SeedCommand.prototype, 'handle');
    await expect(new MigrateCommand().handle([], { [flag]: true, force: true, seed: true }))
      .rejects.toThrow('empty migration directory');
    expect(drop).not.toHaveBeenCalled();
    expect(seed).not.toHaveBeenCalled();
  });

  it.each(['{', 'null', '[]', '{"migrations":false}', '{"migrations":{"table":42}}', '{"migrations":{"path":" "}}'])
    ('rejects an invalid config before default discovery: %s', async source => {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, '001_valid.ts'), valid);
      await writeFile('svelar.database.json', source);
      const fresh = vi.spyOn(Migrator.prototype, 'fresh');
      await expect(new MigrateCommand().handle([], { fresh: true, force: true })).rejects.toThrow('svelar.database.json');
      expect(fresh).not.toHaveBeenCalled();
    });

  it.each(['missing', 'not-directory'])('preserves the filesystem error for a %s path', async path => {
    await writeFile('svelar.database.json', JSON.stringify({ migrations: { path } }));
    if (path === 'not-directory') await writeFile(path, '');
    const run = vi.spyOn(Migrator.prototype, 'run');
    await expect(new MigrateCommand().handle([], {})).rejects.toMatchObject({
      message: expect.stringContaining(path), cause: { code: path === 'missing' ? 'ENOENT' : 'ENOTDIR' },
    });
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    ['throw new Error("broken dependency");', 'broken dependency'],
    ['export const marker = 1;', 'exactly one migration'],
    ['export class A { up() {} } export class B { up() {} }', 'exactly one migration'],
    ['export default class Broken { constructor() { throw new Error("constructor failure"); } up() {} }', 'constructor failure'],
    ['export default class Broken { constructor() { this.up = null; } up() {} }', 'callable up()'],
  ])('rejects a partial catalog before dropping, running or seeding: %s', async (source, reason) => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, '001_valid.ts'), valid);
    await writeFile(join(dir, '002_broken.ts'), source);
    const drop = vi.spyOn(Migrator.prototype, 'dropAllTables');
    const run = vi.spyOn(Migrator.prototype, 'run');
    const seed = vi.spyOn(SeedCommand.prototype, 'handle');
    await expect(new MigrateCommand().handle([], { fresh: true, force: true, seed: true }))
      .rejects.toMatchObject({ message: expect.stringContaining('002_broken.ts'), cause: { message: expect.stringContaining(reason) } });
    expect(drop).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(seed).not.toHaveBeenCalled();
  });

  it('rejects duplicate catalog names from mixed outputs before tracking', async () => {
    await mkdir(dir, { recursive: true });
    for (const ext of ['ts', 'js']) await writeFile(join(dir, '001_duplicate.' + ext), valid);
    const track = vi.spyOn(Migrator.prototype, 'ensureMigrationsTable');
    await expect(new MigrateCommand().handle([], {})).rejects.toThrow('duplicate migration name');
    expect(track).not.toHaveBeenCalled();
  });

  it('preflights down() for reverse operations before starting a rollback', async () => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, '001_forward.ts'), 'export class Forward { async up() {} }');
    const rollback = vi.spyOn(Migrator.prototype, 'rollback');
    await expect(new MigrateCommand().handle([], { rollback: true })).rejects.toThrow('down()');
    expect(rollback).not.toHaveBeenCalled();
  });
});
