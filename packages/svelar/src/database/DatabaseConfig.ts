import type { ConnectionsConfig, DatabaseConfig } from './Connection.js';

type DatabaseSettings = {
  default?: string;
  connections?: Record<string, Partial<DatabaseConfig>>;
};

function prepareOption(value: unknown): boolean {
  if (value === undefined || value === '' || value === false || value === 'false' || value === '0') return false;
  if (value === true || value === 'true' || value === '1') return true;
  throw new TypeError('DB_PREPARE must be true or false.');
}

/** Resolve the generated app and CLI defaults without overriding URL credentials. */
export function databaseConfig(settings: DatabaseSettings = {}, env: NodeJS.ProcessEnv = process.env): ConnectionsConfig {
  const config = settings.connections ?? {};
  const selected = settings.default ?? env.DB_DRIVER ?? 'sqlite';
  const selectedDriver = selected === 'postgresql' ? 'postgres' : selected === 'mysql2' ? 'mysql' : selected;
  const connections: Record<string, DatabaseConfig> = {
    sqlite: { ...config.sqlite, driver: 'sqlite', filename: config.sqlite?.filename ?? env.DB_PATH ?? 'database.db' },
  };
  for (const driver of ['postgres', 'mysql'] as const) {
    const options = config[driver] ?? {};
    const url = options.url || (selectedDriver === driver ? env.DATABASE_URL : undefined);
    if (url && !(driver === 'postgres' ? /^postgres(?:ql)?:\/\//i : /^mysql:\/\//i).test(url)) {
      throw new TypeError(`Expected a ${driver} database URL.`);
    }
    const { host, port, database, user, password, url: _url, ...rest } = options;
    // mysql2 intentionally allows explicit fields to override a URL in the low-level API.
    // The generated configuration instead chooses one source for the entire address.
    connections[driver] = {
      ...rest, driver,
      ...(url ? { url } : {
        host: host ?? env.DB_HOST ?? 'localhost',
        port: port ?? Number(env.DB_PORT ?? (driver === 'postgres' ? 5432 : 3306)),
        database: database ?? env.DB_NAME ?? 'svelar_db',
        user: user ?? env.DB_USER ?? (driver === 'postgres' ? 'postgres' : 'root'),
        password: password ?? env.DB_PASSWORD ?? '',
      }),
      ...(driver === 'postgres'
        ? { prepare: prepareOption(options.prepare ?? env.DB_PREPARE) }
        : { serverPublicKey: options.serverPublicKey ?? env.DB_MYSQL_SERVER_PUBLIC_KEY }),
    };
  }
  for (const [name, options] of Object.entries(config)) {
    if (Object.hasOwn(connections, name)) continue;
    if (!options.driver || name in Object.prototype) throw new TypeError('Invalid named database connection or missing driver.');
    connections[name] = { ...options, driver: options.driver };
  }
  return { default: selected, connections };
}
