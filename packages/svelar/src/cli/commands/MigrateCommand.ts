/**
 * migrate — Run database migrations
 */

import { Command, type CommandFlag } from '../Command.js';
import type { MigrationFile } from '../../database/Migration.js';
import { lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

type MigrationConfig = { table: string; path: string };

export class MigrateCommand extends Command {
  name = 'migrate';
  description = 'Run pending database migrations';
  flags: CommandFlag[] = [
    { name: 'rollback', description: 'Rollback the last batch of migrations', type: 'boolean' as const },
    { name: 'reset', description: 'Reset all migrations', type: 'boolean' as const },
    { name: 'refresh', description: 'Reset and re-run all migrations', type: 'boolean' as const },
    { name: 'fresh', description: 'Drop all tables and re-run all migrations', type: 'boolean' as const },
    { name: 'status', description: 'Show migration status', type: 'boolean' as const },
    { name: 'seed', description: 'Run seeders after migrating', type: 'boolean' as const },
    { name: 'force', description: 'Force destructive operations in production', type: 'boolean' as const },
  ];

  /** Destructive flags that require --force in production */
  private destructiveFlags = ['reset', 'refresh', 'fresh'];

  async handle(_args: string[], flags: Record<string, any>): Promise<void> {
    const config = this.loadMigrationConfig();
    await this.bootstrap();
    await this.runMigrations(config, flags);
  }

  protected async runMigrations(config: MigrationConfig, flags: Record<string, any>, deployment = false): Promise<void> {
    // Check production safety for destructive operations
    const activeDestructive = this.destructiveFlags.find((f) => flags[f]);
    if (activeDestructive && this.isProduction() && !flags.force) {
      throw new Error(
        `The --${activeDestructive} flag is destructive and cannot be run in production. Use --force to run this command in production: npx svelar migrate --${activeDestructive} --force`
      );
    }

    // Dynamically import to avoid loading DB deps at CLI parse time
    const { Migrator } = await import('../../database/Migration.js');
    const migrator = new Migrator({ table: config.table });

    const migrationsDir = join(process.cwd(), config.path);
    const reverse = Boolean(flags.rollback || flags.reset || flags.refresh);
    const migrations = await this.loadMigrations(migrationsDir, reverse);
    if (!migrations.length && (deployment || reverse || flags.fresh)) {
      throw new Error('Refusing to proceed with an empty migration directory: ' + migrationsDir);
    }

    if (flags.status) {
      const status = await migrator.status(migrations);
      this.table(
        ['Migration', 'Status', 'Batch'],
        status.map((s) => [
          s.name,
          s.ran ? '\x1b[32mRan\x1b[0m' : '\x1b[33mPending\x1b[0m',
          s.batch?.toString() ?? '-',
        ])
      );
      return;
    }

    if (flags.rollback) {
      this.info('Rolling back last batch...');
      const rolledBack = await migrator.rollback(migrations);
      if (rolledBack.length === 0) {
        this.info('Nothing to rollback.');
      } else {
        for (const name of rolledBack) {
          this.success(`Rolled back: ${name}`);
        }
      }
      return;
    }

    if (flags.reset) {
      this.warnDestructive('reset');
      this.info('Resetting all migrations...');
      const reset = await migrator.reset(migrations);
      if (reset.length === 0) {
        this.info('Nothing to reset.');
      } else {
        for (const name of reset) {
          this.success(`Rolled back: ${name}`);
        }
      }
      return;
    }

    if (flags.refresh) {
      this.warnDestructive('refresh');
      this.info('Refreshing migrations...');
      const result = await migrator.refresh(migrations);
      for (const name of result.reset) {
        this.success(`Rolled back: ${name}`);
      }
      for (const name of result.migrated) {
        this.success(`Migrated: ${name}`);
      }
      await this.runSeedersIfRequested(flags);
      return;
    }

    if (flags.fresh) {
      this.warnDestructive('fresh');
      this.info('Dropping all tables...');
      const result = await migrator.fresh(migrations);
      if (result.dropped.length > 0) {
        for (const name of result.dropped) {
          this.success(`Dropped table: ${name}`);
        }
      }
      this.newLine();
      this.info('Re-running all migrations...');
      for (const name of result.migrated) {
        this.success(`Migrated: ${name}`);
      }
      await this.runSeedersIfRequested(flags);
      return;
    }

    // Default: run pending migrations
    this.info('Running migrations...');
    const migrated = await migrator.run(migrations);

    if (migrated.length === 0) {
      this.info('Nothing to migrate.');
    } else {
      for (const name of migrated) {
        this.success(`Migrated: ${name}`);
      }
    }

    await this.runSeedersIfRequested(flags);
  }

  /**
   * Check if the current environment is production.
   * Checks NODE_ENV and APP_ENV (Laravel convention).
   */
  private isProduction(): boolean {
    const env = process.env.NODE_ENV || process.env.APP_ENV || 'development';
    return env === 'production';
  }

  /**
   * Print a warning when running a destructive command (even outside production).
   */
  private warnDestructive(flag: string): void {
    if (this.isProduction()) {
      this.warn(`Running --${flag} in PRODUCTION with --force.`);
    }
  }

  protected loadMigrationConfig(): MigrationConfig {
    const defaults = {
      table: 'migrations',
      path: 'src/lib/database/migrations',
    };
    const configPath = join(process.cwd(), 'svelar.database.json');

    // A dangling link or unreadable config must not silently switch the catalog.
    if (!lstatSync(configPath, { throwIfNoEntry: false })) return defaults;
    let config;
    try {
      config = JSON.parse(readFileSync(configPath, 'utf-8'));
    } catch (cause) {
      throw new Error('Failed to read or parse svelar.database.json.', { cause });
    }
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw new TypeError('Expected an object in svelar.database.json.');
    }
    const { migrations = {} } = config;
    if (!migrations || typeof migrations !== 'object' || Array.isArray(migrations)) {
      throw new TypeError('Expected a migrations object in svelar.database.json.');
    }
    for (const key of ['table', 'path'] as const) {
      const value = migrations[key];
      if (value === undefined) continue;
      if (typeof value !== 'string' || !value.trim()) {
        throw new TypeError('Expected a non-empty string for migrations.' + key + ' in svelar.database.json.');
      }
      defaults[key] = value;
    }
    return defaults;
  }

  private async loadMigrations(dir: string, reverse: boolean): Promise<MigrationFile[]> {
    let files: string[];
    try {
      files = readdirSync(dir)
        .filter((f) => !f.endsWith('.d.ts') && (f.endsWith('.ts') || f.endsWith('.js')))
        .sort();
    } catch (cause) {
      throw new Error('Cannot read migrations directory: ' + dir, { cause });
    }

    const migrations: MigrationFile[] = [];
    const names = new Set<string>();
    for (const file of files) {
      const filePath = join(dir, file);
      const name = file.replace(/\.(ts|js)$/, '');
      if (!name || names.has(name)) throw new Error('Invalid or duplicate migration name: ' + file);
      names.add(name);
      try {
        if (!statSync(filePath).isFile()) throw new Error('Expected a migration file.');
        const module = await this.importUserModule(filePath);
        const classes = [...new Set(Object.values(module))].filter(
          (value): value is new () => MigrationFile['migration'] =>
            typeof value === 'function' && typeof value.prototype?.up === 'function'
        );
        if (classes.length !== 1) throw new Error('Expected exactly one migration class with up().');
        const migration = new classes[0]();
        if (typeof migration.up !== 'function' || (reverse && typeof migration.down !== 'function')) {
          throw new Error(reverse ? 'Expected callable up() and down().' : 'Expected callable up().');
        }
        migrations.push({ name, timestamp: file.split('_')[0], path: filePath, migration });
      } catch (cause) {
        const reason = cause instanceof Error ? ': ' + cause.message : '';
        throw new Error('Failed to load migration ' + file + reason, { cause });
      }
    }

    return migrations;
  }

  private async runSeedersIfRequested(flags: Record<string, any>): Promise<void> {
    if (!flags.seed) return;

    const { SeedCommand } = await import('./SeedCommand.js');
    await new SeedCommand().handle([], {});
  }
}
