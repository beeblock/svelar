# Database

Learn how to work with databases in Svelar, including migrations, seeders, schema building, and raw queries.

## Configuration

Database configuration happens in `src/app.ts`:

```typescript
import { Connection } from '@beeblock/svelar/database';

Connection.configure({
  default: process.env.DB_DRIVER ?? 'sqlite',
  connections: {
    sqlite: {
      driver: 'sqlite',
      filename: process.env.DB_PATH ?? 'database.db',
    },
    postgres: {
      driver: 'postgres',
      url: process.env.DATABASE_URL,
      host: process.env.DB_HOST ?? 'localhost',
      port: Number(process.env.DB_PORT ?? 5432),
      database: process.env.DB_NAME ?? 'svelar_db',
      user: process.env.DB_USER ?? 'postgres',
      password: process.env.DB_PASSWORD ?? '',
    },
    mysql: {
      driver: 'mysql',
      url: process.env.DATABASE_URL,
      host: process.env.DB_HOST ?? 'localhost',
      port: Number(process.env.DB_PORT ?? 3306),
      database: process.env.DB_NAME ?? 'svelar_db',
      user: process.env.DB_USER ?? 'root',
      password: process.env.DB_PASSWORD ?? '',
    },
  },
});

export { Connection };
```

## PostgreSQL Prepared Statements

Set `prepare: true` on the selected connection to prepare ORM and `Connection.raw()` queries. The option also applies inside transactions and nested savepoints; named connections retain independent policies. Omitted or false means unprepared framework queries, preserving existing pooling behavior.

```typescript
postgres: {
  driver: 'postgres',
  url: process.env.DATABASE_URL,
  prepare: process.env.DB_PREPARE === 'true',
},
```

PgBouncer transaction pooling can use protocol-level prepared statements with PgBouncer 1.21 or newer and `max_prepared_statements` greater than zero. Older deployments or pools with that setting disabled must keep `prepare: false`. Check the actual pool configuration before opting in; Svelar does not enable or reconfigure PgBouncer automatically. SQL-level `PREPARE` is not the same feature. See [PgBouncer configuration](https://www.pgbouncer.org/config.html#max_prepared_statements).

PostgreSQL `whereIn` uses one array parameter for nonempty lists. The driver leaves array element type inference to PostgreSQL, including UUID, boolean, bigint and timestamp columns; other database drivers keep their native `IN` placeholders.

The maintainer's [prepared PgBouncer certification](./47-release-certification.md#prepared-statements-through-pgbouncer) tests `prepare: true` through a real transaction pool, including forced backend reassignment on the same client, ORM array queries, concurrent connections and rollback/savepoints. This is separate from the existing `prepare: false` pool smoke test. Prepared statements allow reuse; PostgreSQL still decides whether an execution needs a custom or generic plan, so preparation does not promise zero planning or a fixed application-wide speedup.

## Migrations

Migrations are version-controlled database schema changes. Each migration is a file that defines `up()` and `down()` methods.

`new Migrator('analytics')` runs both migration tracking and implicit schema/query calls inside the selected connection. This also applies to rollback, refresh and fresh. Explicit connection names still take precedence. For infrastructure callbacks, use `Connection.usingConnection('analytics', callback)` to scope implicit calls without mutating the process default; concurrent callbacks remain isolated. This selects a database, not a tenant authorization scope.

### Creating a Migration

```bash
npx svelar make:migration create_users_table
```

This creates `src/lib/database/migrations/[timestamp]_create_users_table.ts`:

```typescript
import { Migration } from '@beeblock/svelar/database';

export default class CreateUsersTable extends Migration {
  async up() {
    await this.schema.createTable('users', (table) => {
      table.increments('id');
      table.string('name');
      table.string('email').unique();
      table.string('password');
      table.timestamps();
    });
  }

  async down() {
    await this.schema.dropTable('users');
  }
}
```

### Running Migrations

Run all pending migrations:

```bash
npx svelar migrate
```

This runs migrations in chronological order and logs completed ones to the `migrations` table.

`migrate --status` creates the migration tracking table when it does not exist yet. Once the table exists, migration tracking reads are strict: database or schema errors throw instead of being treated as "no migrations have run."

### Migration Commands

All migration operations use the `migrate` command with flags:

```bash
npx svelar migrate                # Run pending migrations
npx svelar migrate --rollback     # Rollback the last batch
npx svelar migrate --reset        # Rollback ALL migrations (runs every down())
npx svelar migrate --refresh      # Reset + re-run all migrations
npx svelar migrate --fresh        # Drop ALL tables + re-run migrations (ignores down())
npx svelar migrate --status       # Show which migrations have run
npx svelar migrate --seed         # Run seeders after migrating
```

> **Production safety**: `--reset`, `--refresh`, and `--fresh` are blocked in production unless you also pass `--force`. Svelar checks `NODE_ENV` and `APP_ENV` to detect production.

```bash
# This fails in production:
npx svelar migrate --fresh

# This works in production:
npx svelar migrate --fresh --force
```

**fresh vs refresh**: `--refresh` calls every migration's `down()` method in reverse order, then runs all `up()` methods again. `--fresh` ignores migration files entirely — it drops every table in the database, then runs all `up()` methods. Use `--fresh` when your `down()` methods are broken or incomplete.

## Schema Builder

The Schema Builder provides a fluent API for defining tables and columns.

### Creating Tables

```typescript
await this.schema.createTable('posts', (table) => {
  table.increments('id');                    // Auto-incrementing primary key
  table.string('title', 255);                // VARCHAR(255)
  table.text('body');                        // TEXT
  table.string('slug');                      // VARCHAR, unique index below
  table.boolean('published').default(false); // BOOLEAN with default
  table.timestamps();                        // created_at, updated_at timestamps
  table.softDeletes();                       // deleted_at timestamp for soft deletes

  // Indexes
  table.index('user_id', 'posts_user_id_index');
  table.uniqueIndex('slug', 'posts_slug_unique');

  // Foreign keys
  table.integer('user_id').references('id', 'users');
  table.integer('category_id').references('id', 'categories').onDelete('CASCADE');
});
```

### Altering Indexes

Declare index changes inside a focused migration, not application runtime code:

```typescript
await this.schema.table('posts', (table) => {
  table.dropUnique('posts_slug_unique');
  table.uniqueIndex(['user_id', 'slug'], 'posts_user_slug_unique');
});
```

`index()` and `uniqueIndex()` work when creating or altering tables. `dropIndex(name)` and `dropUnique(name)` require the explicit existing index name. Svelar validates all identifiers before issuing the alteration statements and uses driver-specific index-removal SQL for SQLite, PostgreSQL and MySQL. Indexes are dropped before column changes and created afterward. Validation preflight is not a transaction guarantee: data/schema failures and MySQL's implicit DDL commits still require migration review and backups.

### PostgreSQL Production Schema

```typescript
await this.schema.table('customers', (table) => {
  table.uniqueIndex(
    [Schema.expression('lower(email)')],
    'customers_active_email_unique',
    { where: Schema.expression('deleted_at IS NULL'), include: ['id'], concurrently: true },
  );
  table.check('customers_credit_nonnegative', Schema.expression('credit >= 0'));
  table.decimal('credit', 16, 2).nullable().default(0).change();
  table.alterColumn('nickname').notNullable().dropDefault();
});
```

`Schema.expression(sql)` is an opaque, explicitly trusted migration expression, not a way to pass request values or DDL placeholders. Expression keys require an explicit index name. Ordinary `index`/`uniqueIndex` support `where`, `include` and `concurrently`; `dropIndex(name, { concurrently: true })` is also available. PostgreSQL concurrent indexes reject active transactions before any preceding schema statement is issued. Use a dedicated nontransactional migration when required.

Named `check(name, expression)`/`dropCheck(name)` are supported on PostgreSQL and MySQL (enforced CHECK requires MySQL 8.0.16+). PostgreSQL column `change({ using: Schema.expression(...) })` supports explicit type conversion; omitted nullability/default modifiers are preserved. `alterColumn(name)` changes only explicit modifiers. Related PostgreSQL column changes use one ALTER so a failed combined change is not partially applied.

MySQL type/nullability replacement must explicitly opt into `replaceDefinition: true` and provide nullability plus default/dropDefault: omitted definition attributes are replaced, not preserved. Default-only alterations are safe without this opt-in. SQLite column/check alterations and unsupported driver-specific index features reject before issuing DDL; they are never silently ignored. Definition callbacks are synchronous.

### Adding Columns

```typescript
await this.schema.table('users', (table) => {
  table.string('phone');
  table.string('avatar_url').nullable();
});
```

### Dropping Columns

```typescript
await this.schema.table('users', (table) => {
  table.dropColumn('nickname');
});
```

### Dropping Tables

```typescript
await this.schema.dropTable('users');
await this.schema.dropTableIfExists('users'); // Safe drop
```

### Column Types

```typescript
// Numeric
table.increments('id');           // Auto-incrementing INTEGER primary key
table.bigIncrements('id');        // Auto-incrementing BIGINT primary key
table.integer('count');           // INTEGER
table.bigInteger('votes');        // BIGINT
table.decimal('price', 8, 2);    // DECIMAL(8, 2)
table.float('rating');            // FLOAT

// String
table.string('name', 100);       // VARCHAR(100), default 255
table.text('bio');                // TEXT
table.json('meta');               // JSON (→ JSONB on PostgreSQL automatically)
table.jsonb('settings');          // Explicit JSONB (PostgreSQL), JSON on MySQL, TEXT on SQLite

// Boolean
table.boolean('active');          // BOOLEAN

// Dates & Times
table.date('birthday');           // DATE
table.datetime('created_at');     // DATETIME
table.timestamp('logged_at');     // TIMESTAMP
table.timestamps();               // created_at + updated_at
table.softDeletes();              // deleted_at

// Identifiers
table.uuid('id');                 // UUID — UUID on Postgres, CHAR(36) on MySQL, TEXT on SQLite
table.ulid('id');                 // ULID — VARCHAR(26) on Postgres, CHAR(26) on MySQL, TEXT on SQLite

// Other
table.blob('data');               // BLOB / binary data
table.enum('status', ['active', 'inactive']); // ENUM
```

`uuid()` and `ulid()` define columns only. Use `HasUuids`, `HasUlids`, or `static uniqueIds` on the model when Svelar should generate values before insert. See [Models & ORM](./03-models-orm.md#primary-key).

### Column Modifiers

```typescript
table.string('email')
  .unique()                       // UNIQUE constraint
  .nullable()                     // Allow NULL
  .notNullable()                  // NOT NULL (default)
  .default('none')                // DEFAULT value
  .primary()                      // PRIMARY KEY
  .unsigned();                    // UNSIGNED (numeric columns)
```

### Indexes

```typescript
table.index('slug');                        // Simple index on one column
table.index(['slug', 'status']);            // Composite index
table.uniqueIndex('email');                // Unique index
table.uniqueIndex(['email', 'account_id']); // Composite unique index
table.primary(['id']);                      // Composite primary key
```

### Foreign Keys

```typescript
table.integer('user_id').references('id', 'users');
table.integer('category_id')
  .references('id', 'categories')
  .onDelete('CASCADE')    // CASCADE, SET NULL, RESTRICT, NO ACTION
  .onUpdate('CASCADE');   // CASCADE, SET NULL, RESTRICT, NO ACTION
```

## Seeders

Seeders populate your database with demo or test data.

### Creating a Seeder

```bash
npx svelar make:seeder DatabaseSeeder
```

This creates `src/lib/database/seeders/DatabaseSeeder.ts`:

```typescript
import { Seeder } from '@beeblock/svelar/database';
import { User } from '../../models/User.js';
import { Post } from '../../models/Post.js';

export class DatabaseSeeder extends Seeder {
  async run(): Promise<void> {
    // Create 5 users
    for (let i = 1; i <= 5; i++) {
      await User.create({
        name: `User ${i}`,
        email: `user${i}@example.com`,
        password: await Hash.make('password'),
      });
    }

    // Create posts for each user
    const users = await User.all();
    for (const user of users) {
      for (let i = 1; i <= 3; i++) {
        await Post.create({
          title: `Post ${i} by ${user.name}`,
          slug: `post-${i}-${user.id}`,
          body: 'Lorem ipsum dolor sit amet...',
          user_id: user.id,
          published: true,
        });
      }
    }
  }
}
```

### Running Seeders

```bash
npx svelar seed:run
```

This runs the `run()` method of the seeder, populating your database.

## Raw Queries

For complex queries or when you need direct database access, use raw SQL:

```typescript
import { Connection } from '@beeblock/svelar/database';

// Simple query
const users = await Connection.raw('SELECT * FROM users WHERE age > ?', [18]);

// Insert
await Connection.raw(
  'INSERT INTO users (name, email) VALUES (?, ?)',
  ['John Doe', 'john@example.com']
);

// Update
await Connection.raw(
  'UPDATE users SET email = ? WHERE id = ?',
  ['newemail@example.com', 1]
);

// Delete
await Connection.raw('DELETE FROM users WHERE id = ?', [1]);

// Use a specific named connection
const rows = await Connection.raw('SELECT * FROM logs', [], 'analytics');
```

## Practical Example: Blog Database

Here's a complete example of setting up a blog database with users, posts, and comments.

### Migrations

```typescript
// 20260325000001_create_users_table.ts
import { Migration } from '@beeblock/svelar/database';

export default class CreateUsersTable extends Migration {
  async up() {
    await this.schema.createTable('users', (table) => {
      table.increments('id');
      table.string('name');
      table.string('email').unique();
      table.string('password');
      table.timestamps();
    });
  }

  async down() {
    await this.schema.dropTable('users');
  }
}
```

```typescript
// 20260325000002_create_posts_table.ts
import { Migration } from '@beeblock/svelar/database';

export default class CreatePostsTable extends Migration {
  async up() {
    await this.schema.createTable('posts', (table) => {
      table.increments('id');
      table.string('title');
      table.string('slug').unique();
      table.text('body');
      table.boolean('published').default(false);
      table.integer('user_id').references('id', 'users').onDelete('cascade');
      table.timestamps();
    });
  }

  async down() {
    await this.schema.dropTable('posts');
  }
}
```

```typescript
// 20260325000003_create_comments_table.ts
import { Migration } from '@beeblock/svelar/database';

export default class CreateCommentsTable extends Migration {
  async up() {
    await this.schema.createTable('comments', (table) => {
      table.increments('id');
      table.text('body');
      table.integer('user_id').references('id', 'users').onDelete('cascade');
      table.integer('post_id').references('id', 'posts').onDelete('cascade');
      table.timestamps();
    });
  }

  async down() {
    await this.schema.dropTable('comments');
  }
}
```

### Run Migrations

```bash
npx svelar migrate
```

This creates the users, posts, and comments tables in your database.

### Seed Data

```typescript
// src/lib/database/seeders/DatabaseSeeder.ts
import { Seeder } from '@beeblock/svelar/database';
import { User } from '../../models/User.js';
import { Post } from '../../models/Post.js';
import { Hash } from '@beeblock/svelar/hashing';

export class DatabaseSeeder extends Seeder {
  async run(): Promise<void> {
    // Create users
    const user1 = await User.create({
      name: 'Jane Doe',
      email: 'jane@example.com',
      password: await Hash.make('password'),
    });

    const user2 = await User.create({
      name: 'John Smith',
      email: 'john@example.com',
      password: await Hash.make('password'),
    });

    // Create posts
    await Post.create({
      title: 'Getting Started with Svelar',
      slug: 'getting-started-with-svelar',
      body: 'Svelar is a Laravel-inspired framework for SvelteKit...',
      user_id: user1.id,
      published: true,
    });

    await Post.create({
      title: 'Building APIs with Svelar',
      slug: 'building-apis-with-svelar',
      body: 'Learn how to build RESTful APIs with Svelar...',
      user_id: user2.id,
      published: true,
    });
  }
}
```

```bash
npx svelar seed:run
```

## Working with the Connection

The `Connection` class manages database drivers and provides raw SQL access:

```typescript
import { Connection } from '@beeblock/svelar/database';

// Run raw queries with parameterized bindings (safe from SQL injection)
const results = await Connection.raw('SELECT * FROM users WHERE active = ?', [true]);

// Use a named connection
const logs = await Connection.raw('SELECT * FROM logs', [], 'analytics');

// Check the current driver
const driver = Connection.getDriver();         // 'sqlite' | 'postgres' | 'mysql'
const config = Connection.getConfig();          // full connection config object
const connected = Connection.isConnected();     // boolean

// Get the raw driver client (for advanced usage)
const client = await Connection.rawClient();

// Close connections when shutting down
await Connection.disconnect();                  // close default
await Connection.disconnect('analytics');       // close named connection
```

## Multiple Connections

Svelar supports multiple database connections simultaneously. Configure them all in `src/app.ts`, then tell each model which connection to use.

### Configuring Multiple Connections

```typescript
// src/app.ts
import { Connection } from '@beeblock/svelar/database';

Connection.configure({
  default: 'sqlite',
  connections: {
    sqlite: {
      driver: 'sqlite',
      filename: process.env.DB_PATH ?? 'database.db',
    },
    analytics: {
      driver: 'postgres',
      host: process.env.ANALYTICS_DB_HOST ?? 'localhost',
      port: parseInt(process.env.ANALYTICS_DB_PORT ?? '5432'),
      database: process.env.ANALYTICS_DB_NAME ?? 'analytics',
      user: process.env.ANALYTICS_DB_USER ?? 'postgres',
      password: process.env.ANALYTICS_DB_PASSWORD ?? '',
    },
    legacy: {
      driver: 'mysql',
      host: process.env.LEGACY_DB_HOST ?? 'localhost',
      port: parseInt(process.env.LEGACY_DB_PORT ?? '3306'),
      database: process.env.LEGACY_DB_NAME ?? 'legacy_app',
      user: process.env.LEGACY_DB_USER ?? 'root',
      password: process.env.LEGACY_DB_PASSWORD ?? '',
    },
  },
});
```

Connections are lazily initialized — Svelar only connects to a database when it's first used, and caches the connection for subsequent queries.

### Per-Model Connections

Set `static connection` on any model to route its queries to a specific database:

```typescript
import { Model } from '@beeblock/svelar/orm';

// Uses the default connection (sqlite)
export class User extends Model {
  static table = 'users';
}

// Uses the 'analytics' connection (postgres)
export class AnalyticsEvent extends Model {
  static table = 'events';
  static connection = 'analytics';
}

// Uses the 'legacy' connection (mysql)
export class LegacyOrder extends Model {
  static table = 'orders';
  static connection = 'legacy';
}
```

Queries automatically route to the correct database:

```typescript
const users = await User.all();                 // → sqlite
const events = await AnalyticsEvent.all();      // → postgres
const orders = await LegacyOrder.where('status', 'pending').get(); // → mysql
```

### Raw Queries on a Specific Connection

Pass the connection name as the third argument to `Connection.raw()`:

```typescript
const rows = await Connection.raw('SELECT * FROM logs', [], 'analytics');
```

### Migrations for Other Connections

By default, migrations run on the default connection. To run a migration against a specific connection, create a `Schema` with the connection name:

```typescript
import { Migration, Schema } from '@beeblock/svelar/database';

export default class CreateEventsTable extends Migration {
  private analyticsSchema = new Schema('analytics');

  async up() {
    await this.analyticsSchema.createTable('events', (table) => {
      table.increments('id');
      table.string('event_type');
      table.json('payload');
      table.timestamps();
    });
  }

  async down() {
    await this.analyticsSchema.dropTable('events');
  }
}
```

Each connection maintains its own `migrations` table by default, so migration history is tracked independently per database. You can override the table name in `svelar.database.json` with `migrations.table`.

## Best Practices

1. **Always use migrations** - Never modify the database schema manually. Use migrations to version control your schema.

2. **One change per migration** - Keep migrations small and focused. Don't create multiple tables in one migration.

3. **Use meaningful names** - Migration names should describe what they do: `CreateUsersTable`, `AddEmailToUsers`, `create_posts_comments_relationship`.

4. **Test seeders** - Seeders should be idempotent and work on a fresh database. Test them regularly.

5. **Use foreign keys** - Enforce referential integrity with foreign keys and cascade deletes when appropriate.

6. **Document schema** - Add comments to complex columns and tables to help team members understand your schema.

7. **Use transactions for complex operations** - When you need multiple operations to succeed or fail together, use database transactions.

## Next Steps

- Learn [Models & ORM](./03-models-orm.md) to query your data
- Explore [Validation](./05-validation-dtos.md) to validate data before storing
- Check [Controllers & Routing](./04-controllers-routing.md) to handle HTTP requests

---

**Svelar Database Guide** © 2026

## Transactions And After Commit

```typescript
import { Connection, AfterCommitError } from '@beeblock/svelar/database';

await Connection.transaction(async () => {
  const invoice = await Invoice.create(validatedData);
  await Connection.afterCommit(async () => {
    await Queue.dispatch(new InvoiceNotificationJob(invoice.id));
  });
});
```

Nested transactions use savepoints on SQLite, PostgreSQL and MySQL. After-commit callbacks wait for the outermost commit on their connection; callbacks registered in a rolled-back savepoint are discarded. Their application tenant/actor/correlation context is captured when registered. Outside a transaction, `afterCommit` executes immediately. Explicit named connections keep independent transaction boundaries.

Callbacks run after the write is committed. If a callback fails, the remaining callbacks still run and `AfterCommitError` reports `committed: true`: never blindly retry the original write. For reliable external work, persist an outbox in the same transaction and use callbacks only to signal its processor. Search uses this pattern by default.

SQLite serializes independent asynchronous transactions and normal statements on each shared client. Await nested transactions before starting another nested transaction or issuing parent-context statements: interleaved savepoint lifetimes fail closed instead of silently rolling back another branch's work. Detached async work must not continue using an ended transaction; await every database operation within the callback. Rolled-back database state does not rewind already-mutated Model instances in memory; discard or refresh them before reuse.
