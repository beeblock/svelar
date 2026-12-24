# Installation

Get a new Svelar project up and running in minutes.

## System Requirements

- **Existing Kit 2 runtime**: Core's installed-package engine remains Node.js `>=22.12.0`; keep compatible Kit 2 adapter and form dependencies until an explicit major upgrade.
- **New Kit 3 apps**: Node.js `^22.17.0 || ^24.0.0 || >=26.0.0`.
- **Svelar source builds**: Node.js `^22.18.0 || ^24.11.0 || >=26.0.0` for tsup 9. This excludes Node 23/25 and Node 24.0-24.10, and does not raise the installed Kit 2 runtime floor.
- **TypeScript**: Retain the TypeScript 6.0.3 (`^6.0.3`) compiler API and Node 22 ambient types. Do not substitute TypeScript 7 or newer Node type majors without compatibility verification.
- **npm**: 10.0.0 or higher (or pnpm, yarn)
- **Docker**: Recommended for production (optional for development)

## Creating a New Project

```bash
npx @beeblock/svelar new my-app
cd my-app
npm run dev
```

That's it. The CLI scaffolds a complete SvelteKit + Svelar project, installs dependencies, and you're ready to go. Use `npx @beeblock/svelar new` when npm needs to fetch the package for a new app. Inside a generated app, `@beeblock/svelar` installs the `svelar` binary, so project-local commands can use `npx svelar ...`.

The installer stops at the first failed step and prints the remaining commands. Run them from the created directory after correcting the error. `npm run ui:install` pins the shadcn-svelte CLI to `1.8.2`; the remote component catalog can still change.

### Starter Modules

```bash
npx @beeblock/svelar new public-site --modules=none --features=none
npx @beeblock/svelar new journal --modules=auth
npx @beeblock/svelar new workspace --modules=auth,teams
npx @beeblock/svelar new console --modules=auth,permissions
```

Omitting `--modules` is equivalent to `all`. Interactive setup also asks for these modules. This choice is separate from driver dependencies.

- `none`: public home, health, readiness and traffic endpoints, with no user accounts, demo credentials or authenticated routes. Session and CSRF protection remain in place.
- `auth`: authentication, personal dashboard and posts with owner-only edit/delete gates. Register an account; the starter does not seed demo accounts without permissions.
- Add `teams` for team management and invitations, or `permissions` for RBAC, API keys, operations and the admin dashboard. Both require explicit `auth`. Without teams, the admin dashboard accepts platform assignments only.

Commit `svelar.modules.json` with your app. Scaffold updates respect the selected layout and modules. Projects without this file keep the historical full template. This is a generation choice, not an access-control switch: editing the file does not remove installed code or data or migrate an existing app.

### Optional Drivers

```bash
npx @beeblock/svelar new my-app --interactive
npx @beeblock/svelar new reports --flat --validation=valibot --db=postgres --features=queue,search --docker
npx @beeblock/svelar new lean-app --validation=zod --features=none
```

The default remains DDD, SQLite and all optional drivers. `--features` selects driver dependencies, not authorization: the generated authentication, teams and permission checks stay intact. Choose `all`, `none` or a comma-separated list of `queue` (Redis/BullMQ), `search` (Meilisearch), `pdf` (PDFKit), and `storage` (S3). This does not connect to remote services. `--docker` writes deployment files using the same selection (including Gotenberg and RustFS for PDF/storage). For `--db=postgres` or `--db=mysql`, verify your connection before running `npx svelar migrate` and `npx svelar seed:run` manually.

Inside an existing app:

```bash
npx svelar install:search --dry-run
npx svelar install:search
npx svelar install:queue
npx svelar install:pdf
npx svelar install:storage --no-install
npm install
```

These commands add missing dependencies and commented examples to `.env.example`. They preserve existing version ranges, `.env`, bootstrap code and Docker files. Configure credentials and enable the chosen drivers yourself. Use `--no-install` to defer npm, and `--dry-run` for a read-only preview.

### What's Scaffolded

- **SvelteKit 3** with Vite 8, TypeScript 6 and Superforms 3
- **Tailwind CSS 4** with theme variables (`--color-brand`, etc.)
- **Svelar Framework** — ORM, Auth, Sessions, Middleware, Queue, Scheduler, and 35+ modules
- **SQLite Database** — Pre-configured, zero setup
- **Icons** — `@lucide/svelte` included; install `@tabler/icons-svelte` separately when needed
- **Environment Config** — `.env.example` with sensible defaults
- **Vite Config** — All `@beeblock/svelar/*` aliases, SSR config, and `fs.allow` pre-wired
- **EventServiceProvider** — Pre-wired for event listeners, subscribers, and model observers
- **Application Bootstrap** — `app.ts` bootstraps the service provider lifecycle
- **Agent Guidance** — `AGENTS.md`, `CLAUDE.md`, and local Codex/Claude Svelar skills are generated so AI agents follow the same framework conventions

The skills include shared-schema FormRequest/DTO/Superforms flow, CLI-first generation, migrations/seeders, reviewed historical upgrade modes and desktop/mobile verification. Keep app-owned guidance customized; ordinary `svelar update --force` does not replace it. Refresh existing guidance only through an explicitly reviewed user-file update.

### Project Structure (DDD Modular Monolith)

```
my-app/
├── src/
│   ├── app.ts                    # Bootstrap (database, hashing, providers)
│   ├── app.css                   # Tailwind CSS + theme
│   ├── app.html                  # SvelteKit shell
│   ├── hooks.server.ts           # Middleware pipeline
│   ├── lib/
│   │   ├── modules/              # Domain modules (DDD)
│   │   │   ├── auth/
│   │   │   │   ├── contracts/schemas/
│   │   │   │   ├── domain/models/
│   │   │   │   ├── domain/events/
│   │   │   │   ├── domain/observers/
│   │   │   │   ├── domain/policies/
│   │   │   │   ├── application/actions/
│   │   │   │   ├── application/dto/
│   │   │   │   ├── application/listeners/
│   │   │   │   ├── application/services/
│   │   │   │   ├── infrastructure/repositories/
│   │   │   │   └── interface/http/
│   │   │   │       ├── controllers/
│   │   │   │       ├── requests/
│   │   │   │       └── resources/
│   │   │   ├── billing/
│   │   │   └── posts/
│   │   ├── shared/               # Cross-cutting concerns
│   │   │   ├── middleware/       #   Custom middleware
│   │   │   ├── components/       #   Shared Svelte components
│   │   │   ├── stores/           #   Svelte stores
│   │   │   ├── jobs/             #   Queue jobs
│   │   │   ├── plugins/          #   Custom plugins
│   │   │   ├── channels/         #   Broadcast channels
│   │   │   ├── commands/         #   Custom CLI commands
│   │   │   ├── providers/        #   Service providers (EventServiceProvider, etc.)
│   │   │   └── scheduler/        #   Scheduled tasks
│   │   └── database/
│   │       ├── migrations/
│   │       └── seeders/
│   └── routes/
│       ├── +layout.svelte
│       ├── +page.svelte
│       └── api/
├── storage/
│   ├── logs/                     # Application logs
│   ├── cache/                    # File-based cache
│   ├── uploads/                  # User uploads
│   └── sessions/                 # File-based sessions
├── static/
├── AGENTS.md
├── CLAUDE.md
├── .codex/skills/svelar-specialist/SKILL.md
├── .claude/skills/svelar-specialist/SKILL.md
├── vite.config.ts
├── svelar.database.json
├── .env.example
└── package.json
```

Each **module** is a self-contained domain. Domain concerns (`models`, `events`, `observers`, `policies`), application concerns (`actions`, `dto`, `listeners`, `services`), infrastructure concerns (`repositories`), interface concerns (`controllers`, `requests`, `resources`), and contracts (`schemas`) stay grouped inside that module. The `shared/` folder holds cross-cutting infrastructure.

Kit 3 configuration lives in the `sveltekit({...})` Vite plugin, not a generated `svelte.config.js`. Svelar explicitly configures `$lib` aliases for existing conventions and adds native `#lib/*` package imports. TypeScript extends `$app/tsconfig` and retains `$app/types` alongside Node/Vite ambient types. See the [existing-app upgrade guide](./50-upgrading-sveltekit3.md) before changing an installed project's Kit major.

## Step 1: Environment Variables

If you used `npx @beeblock/svelar new`, `.env` is already generated with secure random secrets. For manual setup:

```bash
cp .env.example .env
npx svelar key:generate
```

Edit `.env`:

```bash
# App Security — generated by key:generate or npx @beeblock/svelar new
APP_KEY=<auto-generated>

# Database (SQLite by default, no extra config needed)
DB_DRIVER=sqlite
DB_PATH=database.db
# Optional PostgreSQL URL. For MySQL, see the configuration note below.
# DATABASE_URL=postgres://postgres:secret@localhost:5432/svelar_db

# PostgreSQL (uncomment to switch)
# DB_DRIVER=postgres
# DB_HOST=localhost
# DB_PORT=5432
# DB_NAME=svelar_db
# DB_USER=postgres
# DB_PASSWORD=secret

# MySQL (uncomment to switch)
# DB_DRIVER=mysql
# DB_HOST=localhost
# DB_PORT=3306
# DB_NAME=svelar_db
# DB_USER=root
# DB_PASSWORD=secret

# JWT (if using JWT auth)
# JWT_SECRET=your-jwt-secret-key

# Mail (optional)
# MAIL_DRIVER=log
# MAIL_FROM=hello@example.com

# Redis (optional — needed for BullMQ queue and Redis cache/session)
# QUEUE_DRIVER=sync
# REDIS_URL=redis://localhost:6379

# Broadcasting (optional — Pusher/Soketi WebSocket)
# PUSHER_KEY=app-key
# PUSHER_SECRET=app-secret
# PUSHER_APP_ID=app-id
# PUSHER_HOST=localhost
# PUSHER_PORT=6001
```

**MySQL authentication:** With Svelar 0.8.2 and `mysql2` 3.27, if a connection reports `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`, supply the server's trusted public key in PEM format through `DB_MYSQL_SERVER_PUBLIC_KEY`. Obtain it from the database administrator, not from the failing connection. In existing apps, add `serverPublicKey: process.env.DB_MYSQL_SERVER_PUBLIC_KEY` to the MySQL connection configuration after upgrading core. This authenticates the password exchange; it does not encrypt the entire connection. The URL cannot provide the key or enable automatic key retrieval.

**Before migrating an existing database:** New apps use `databaseConfig(config.get('database'))`. A configured URL, or `DATABASE_URL` for the driver selected by `DB_DRIVER`, supplies the entire address and credentials. `DB_PREPARE` defaults to `false`, even for URL-only PostgreSQL connections. Enable it only for direct PostgreSQL or a verified compatible pool. Upgrading core does not rewrite `src/app.ts`. In older apps, review existing defaults that can override a MySQL URL and replace the generated connection block with the shared helper only after confirming your target database and named connections.

## Step 2: Create Your First Model & Migration

```bash
npx svelar make:model User
npx svelar make:migration CreateUsersTable
```

Edit the generated migration in `src/lib/database/migrations/`:

```typescript
import { Migration } from '@beeblock/svelar/database';

export default class CreateUsersTable extends Migration {
  async up() {
    await this.schema.createTable('users', (table) => {
      table.id();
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

## Step 3: Run Migrations

```bash
npx svelar migrate
```

Check migration status:

```bash
npx svelar migrate --status
```

## Step 4: Start Building

```bash
npm run dev
```

Visit `http://localhost:5173`. Your app is running.

Generated `App.Locals` types live in `src/svelar.d.ts`. Keep them separate from the `src/app.ts` bootstrap: TypeScript ignores a same-name `src/app.d.ts` when discovering source files. Anonymous users remain nullable, so protected loaders and actions must narrow authentication before reading user fields.

## Docker Deployment

When you're ready for production, scaffold Docker files:

```bash
npx svelar make:docker
```

This generates:

| File | Description |
|------|-------------|
| `Dockerfile` | Multi-stage Node 22 Alpine adapter-node build that runs `node build/index.js` and includes app source/config for CLI runtime tasks |
| `docker-compose.yml` | Web app + queue worker + scheduler + PgBouncer/PostgreSQL + Redis + Soketi + Gotenberg + RustFS |
| `scripts/svelar-dev-runtime.mjs` | Runs local worker/scheduler commands against Docker services with safe host ports |
| `.dockerignore` | Excludes node_modules, .env, build artifacts |
| `.svelar-local/.gitkeep` | Keeps optional local package archive directory available for Docker builds |

### Docker Flags

```bash
npx svelar make:docker --db=mysql       # MySQL instead of PostgreSQL
npx svelar make:docker --db=sqlite      # SQLite (no external DB)
npx svelar make:docker --no-redis       # Skip Redis
npx svelar make:docker --no-soketi      # Skip WebSocket server
npx svelar make:docker --no-gotenberg   # Skip PDF service
npx svelar make:docker --no-rustfs      # Skip object storage
npx svelar make:docker --no-meilisearch # Skip full-text search
npx svelar make:docker --force          # Overwrite existing files
```

### Quick Start

```bash
# Generate Docker files
npx svelar make:docker

# Build and start everything
docker compose up -d --build

# Run migrations inside the container
docker compose exec app npx svelar migrate

# Seed data
docker compose exec app npx svelar seed:run

# View logs
docker compose logs -f app

# Stop
docker compose down
```

### Runtime Processes

| Process | Description | Instances |
|---------|-------------|-----------|
| app | SvelteKit production server | 1 container by default |
| worker | Queue job processor for the `default` queue | 1 container by default |
| scheduler | Scheduled task runner | 1 container |

For local development, keep infrastructure in Docker and run the daemons from source:

```bash
npm run dev:worker
npm run dev:scheduler
```

## Updating An Existing App

Updating the npm package replaces its installed files, not your application source. Commit or back up your app and database first, inspect the target package's peer dependencies, and update incompatible runtime SDKs in the same install. Do not use `--force` or `--legacy-peer-deps` to hide a conflict.

Svelar 0.8.2 adds Meilisearch `^0.64.2` alongside `^0.62.0 || ^0.63.0`, and BullMQ `^6.9.0` alongside `^5.77.4`. New apps use the newer lines. Core 0.8.1 does not accept those newer peers. Check your target release before installing and review the [Redis queue migration](./11-queue-jobs.md) before changing BullMQ major versions:

```bash
npm view @beeblock/svelar@latest peerDependencies --json
npm install @beeblock/svelar@latest 'meilisearch@^0.63.0'
# Restore generated Kit bindings before bootstrapping the CLI or running migrations.
npx svelte-kit sync
npx svelar update --dry-run
```

Only include Meilisearch if your app uses it. `svelar update` manages reviewed scaffold files; it does not install npm dependencies. Existing customized source remains app-owned. For recognized historical scaffolds, separately inspect `update --migrate-core --dry-run` and, in Zod apps, `update --migrate-zod4 --dry-run` before approving the respective `--force` migration. These modes retain exact-original backups; customized patterns may require manual changes. Run migrations, type checks, application tests and a production build before deploying, and review worker/scheduler registrations as well as web routes.

A core package update does not require an existing app to leave Kit 2. For an explicitly requested Kit 3 migration, first review `npx svelar update --migrate-sveltekit3 --dry-run` and the [upgrade guide](./50-upgrading-sveltekit3.md). Apply only reviewed changes, retain exact backups and use the generated `SVELTEKIT3-MIGRATION.md` checklist for the remaining manual decisions. This mode does not install dependencies or replace app-owned configuration wholesale.

## Manual Setup

If you prefer adding Svelar to an existing SvelteKit project:

```bash
npm install @beeblock/svelar
```

Then create `src/app.ts`:

```typescript
import { Connection, databaseConfig } from '@beeblock/svelar/database';
import { Hash } from '@beeblock/svelar/hashing';

Connection.configure(databaseConfig());

Hash.configure({ driver: 'scrypt' });
```

And `src/hooks.server.ts`:

```typescript
import { createSvelarApp } from '@beeblock/svelar/hooks';
import { DatabaseSessionStore } from '@beeblock/svelar/session';
import './app.js';

export const { handle, handleError } = createSvelarApp({
  secret: process.env.APP_KEY!,
  sessionStore: new DatabaseSessionStore(),  // requires the sessions migration
});
```

> **Note:** Manual setup requires configuring Vite aliases for `@beeblock/svelar/*` submodules. Use `npx @beeblock/svelar new` to see the full vite.config.ts as reference.

## CLI Commands

All commands available after installation:

```bash
# Project
npx @beeblock/svelar new <name>              # Scaffold new project (DDD modular structure)
npx @beeblock/svelar new <name> --flat       # Scaffold with flat folder structure
npm run ui:install                 # Install shadcn-svelte components after --no-install
npx svelar key:generate            # Generate a new APP_KEY
npx svelar key:generate --show     # Display key without writing
npx svelar key:generate --force    # Overwrite existing key

# Migrations
npx svelar migrate                 # Run pending migrations
npx svelar migrate --rollback      # Rollback last batch
npx svelar migrate --reset         # Rollback ALL
npx svelar migrate --refresh       # Reset + re-run all
npx svelar migrate --fresh         # Drop all tables + re-run
npx svelar migrate --status        # Show migration status
npx svelar migrate --seed          # Run seeders after migrating

# Seeding
npx svelar seed:run                # Run database seeders

# Code Generation — Full resource scaffold
npx svelar make:entity Invoice --module=billing --fields "title:string,total:number,status:enum(draft,paid)" --crud --capability=invoices --scope=team --screen-route=/invoices

# Code Generation — Domain modules (goes into layered src/lib/modules/<module>/ folders)
npx svelar make:model User --module=auth        # domain/models
npx svelar make:controller User --module=auth --capability=users --scope=platform --screen-route=/admin/users
npx svelar make:service Billing --module=billing --crud # CRUD Service
npx svelar make:repository User --module=auth   # infrastructure/repositories
npx svelar make:action CreateUser --module=auth --dto --request --schema  # action + boundaries
npx svelar make:dto CreateUser --module=auth --input=CreateUserInput --schema=user  # application/dto
npx svelar make:request StoreUser --module=auth  # interface/http/requests
npx svelar make:resource User --module=auth     # interface/http/resources
npx svelar make:schema User --module=auth       # contracts/schemas
npx svelar make:observer UserObserver --model=User --module=auth  # domain/observers

# Code Generation — Routes
npx svelar make:route posts --api --resource -c PostController    # CRUD routes
npx svelar make:route admin/settings --api -m GET,PUT             # Custom methods
npx svelar routes:list                           # Show all routes
npx svelar routes:list --api                     # API routes only
npx svelar routes:list --method POST             # Filter by method
npx svelar lint:architecture                     # Detect route, validation, persistence, DDL, and CSRF convention drift

# Code Generation — Events
npx svelar make:event UserRegistered --module=auth               # domain/events
npx svelar make:listener SendWelcomeEmail --event=UserRegistered --module=auth  # application/listeners

# Code Generation — Shared (goes into src/lib/shared/<type>/)
npx svelar make:middleware RateLimit  # Middleware
npx svelar make:job SendWelcomeEmail  # Queue job
npx svelar make:task CleanupExpired   # Scheduled task
npx svelar make:command SyncUsers     # Custom CLI command
npx svelar make:plugin Stripe         # Plugin class
npx svelar make:provider App          # Service provider
npx svelar make:channel Order         # Broadcast channel (-p for presence)

# Code Generation — Database (goes into src/lib/database/)
npx svelar make:migration <Name>   # Migration file
npx svelar make:seeder <Name>      # Seeder class
npx svelar make:config <Name>      # Config file

# Scaffolding
npx svelar make:docker             # Docker deployment files
npx svelar make:broadcasting       # Broadcasting routes + client
npx svelar make:dashboard --capability=operations --scope=platform

# Plugins
npx svelar plugin:list             # List plugins
npx svelar plugin:publish <name>   # Publish plugin config/migrations
npx svelar plugin:install <pkg>    # Install plugin from npm

# Runtime
npx svelar schedule:run            # Run scheduler
npx svelar queue:work              # Process queued jobs
npx svelar queue:failed            # List failed jobs
npx svelar queue:retry <id>        # Retry a failed job
npx svelar queue:retry --all       # Retry all failed jobs
npx svelar queue:flush             # Delete all failed job records
npx svelar tinker                  # Interactive REPL
```

> **Production safety**: Destructive migration commands (`--reset`, `--refresh`, `--fresh`) are blocked in production unless you pass `--force`.

Runtime commands such as `migrate`, `seed:run`, `queue:work`, `schedule:run`, and `tinker` boot `src/app.ts` before running. Put framework configuration, queue registration, scheduler registration, and service setup in `src/app.ts` so CLI processes use the same application state as the web server.

## Troubleshooting

### "Cannot find module '@beeblock/svelar'"

```bash
npm install @beeblock/svelar
```

### Database file not found

Check `DB_PATH` in your `.env`. Default is `database.db` in project root.

### Migrations not running

Make sure `src/app.ts` is imported in `src/hooks.server.ts`:

```typescript
import './app.js'; // Triggers database configuration
```

### TypeScript errors with models

Add `skipLibCheck: true` to `tsconfig.json`:

```json
{
  "compilerOptions": {
    "skipLibCheck": true
  }
}
```

## Next Steps

- [Database](./02-database.md) — Migrations, seeders, multiple drivers
- [Models & ORM](./03-models-orm.md) — Eloquent-style queries, relationships
- [Controllers & Routing](./04-controllers-routing.md) — Request handling
- [Authentication](./06-authentication.md) — Sessions, JWT, API tokens
- [Middleware](./07-middleware.md) — CORS, CSRF, rate limiting, custom middleware
