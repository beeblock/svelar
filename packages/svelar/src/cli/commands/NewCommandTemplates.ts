/**
 * NewCommandTemplates — All scaffold file templates for `npx svelar new`.
 *
 * Each static method returns the full file content as a string.
 * Used by NewCommand.ts to write project files.
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { UI_INSTALL_PREFIX } from '../UiInstall.js';
import { featureDependencies } from './InstallFeatureCommand.js';

// Resolve relative to this installed CLI, never the consuming app's working directory.
const scaffoldRoot = dirname(createRequire(import.meta.url).resolve('@beeblock/svelar/package.json'));
function stub(path: string): string {
	return readFileSync(join(scaffoldRoot, 'stubs', path), 'utf8');
}

export type ValidationProvider = 'zod' | 'valibot';

export class NewCommandTemplates {
	static reviewedAccess(path: string, content: string): string {
		const personal = new Set([
			'src/routes/login/+page.server.ts', 'src/routes/register/+page.server.ts', 'src/routes/logout/+page.server.ts',
			'src/routes/forgot-password/+page.server.ts', 'src/routes/reset-password/+page.server.ts', 'src/routes/otp-login/+page.server.ts',
			'src/routes/dashboard/api-keys/+page.server.ts', 'src/routes/dashboard/team/+page.server.ts',
			'src/routes/api/auth/register/+server.ts', 'src/routes/api/auth/login/+server.ts', 'src/routes/api/auth/logout/+server.ts',
			'src/routes/api/auth/me/+server.ts', 'src/routes/api/auth/forgot-password/+server.ts', 'src/routes/api/auth/reset-password/+server.ts',
			'src/routes/api/auth/otp/send/+server.ts', 'src/routes/api/auth/otp/verify/+server.ts', 'src/routes/api/auth/verify-email/+server.ts',
			'src/routes/api/auth/session/+server.ts', 'src/routes/api/posts/+server.ts', 'src/routes/api/posts/[id]/+server.ts',
			'src/routes/api/posts/mine/+server.ts', 'src/routes/api/broadcasting/[channel]/+server.ts',
			'src/routes/api/internal/broadcast/+server.ts', 'src/routes/api/webhooks/incoming/[source]/+server.ts', 'src/routes/api/health/+server.ts',
		]);
		return personal.has(path) && !content.startsWith('// svelar:public')
			? '// svelar:public - reviewed non-functional-RBAC surface; authentication, policies, validation, CSRF or provider signature checks remain.\n' + content : content;
	}
	// ─── Config ─────────────────────────────────────────────────

	static applicationWorkflowFiles(): Array<{ path: string; content: string }> {
		const auth: Array<[string, () => string]> = [
			['RegisterUserDto', () => this.registerUserDto()], ['LoginDto', () => this.loginDto()],
			['ForgotPasswordDto', () => this.forgotPasswordDto()], ['ResetPasswordDto', () => this.resetPasswordDto()],
			['OtpSendDto', () => this.otpSendDto()], ['OtpVerifyDto', () => this.otpVerifyDto()],
			['LogoutDto', () => this.logoutDto()], ['VerifyEmailDto', () => this.verifyEmailDto()],
			['LoginAction', () => this.loginAction()], ['LogoutAction', () => this.logoutAction()],
			['ForgotPasswordAction', () => this.forgotPasswordAction()], ['ResetPasswordAction', () => this.resetPasswordAction()],
			['SendOtpAction', () => this.sendOtpAction()], ['VerifyOtpAction', () => this.verifyOtpAction()],
			['VerifyEmailAction', () => this.verifyEmailAction()], ['LogoutRequest', () => this.logoutRequest()],
			['VerifyEmailRequest', () => this.verifyEmailRequest()],
		];
		const posts: Array<[string, () => string]> = [
			['CreatePostDto', () => this.createPostDto()], ['UpdatePostDto', () => this.updatePostDto()],
			['DeletePostDto', () => this.deletePostDto()], ['UpdatePostAction', () => this.updatePostAction()],
			['DeletePostAction', () => this.deletePostAction()], ['DeletePostRequest', () => this.deletePostRequest()],
		];
		return [...auth.map(([name, render]) => ({ path: `src/lib/modules/auth/${name}.ts`, content: render() })),
			...posts.map(([name, render]) => ({ path: `src/lib/modules/posts/${name}.ts`, content: render() }))];
	}

	static packageJson(name: string, svelarVersion: string, validation: ValidationProvider = 'zod',
		selected?: readonly (keyof typeof featureDependencies)[]): string {
		const drivers = selected === undefined ? Object.values(featureDependencies) : selected.map(key => featureDependencies[key]);
		const validationDependencies = validation === 'valibot'
			? { valibot: "^1.6.0" }
			: { zod: "^4.6.7", valibot: "^1.6.0" };
		const uiDependencies = {
			"@internationalized/date": "^3.12.4",
			"bits-ui": "^2.19.5",
			"embla-carousel-svelte": "^8.6.0",
			formsnap: "^2.1.0",
			layerchart: "^2.8.0",
			"mode-watcher": "^1.1.0",
			paneforge: "^1.0.2",
			"svelte-sonner": "^1.2.1",
			"sveltekit-superforms": "^3.1.0",
			"tailwind-variants": "^3.3.1",
			typebox: "^1.3.37",
			// The Svelte 5 drawer integration still requires the upstream next line.
			"vaul-svelte": "^1.0.0-next.7",
			"zod-v3-to-json-schema": "^4.0.0",
		};

		return (
			JSON.stringify(
				{
					name,
					version: "0.0.1",
					private: true,
					type: "module",
					engines: { node: "^22.17.0 || ^24.0.0 || >=26.0.0" },
					imports: { "#lib/*": "./src/lib/*" },
					scripts: {
						prepare: "svelte-kit sync",
						dev: "vite dev",
						prebuild: "svelar lint:architecture",
						build: "vite build",
						"lint:architecture": "svelar lint:architecture",
						preview: "vite preview",
						migrate: "npx svelar migrate",
						"migrate:rollback": "npx svelar migrate --rollback",
						"migrate:refresh": "npx svelar migrate --refresh",
						seed: "npx svelar seed:run",
						"dev:worker": "node scripts/svelar-dev-runtime.mjs queue:work --queue=default",
						"dev:scheduler": "node scripts/svelar-dev-runtime.mjs schedule:run",
						test: "svelte-kit sync && vitest run",
						"test:watch": "svelte-kit sync && vitest",
						"test:e2e": "playwright test",
						"test:coverage": "svelte-kit sync && vitest run --coverage",
						"ui:install":
							UI_INSTALL_PREFIX
							+ Object.entries(uiDependencies).map(([dependency, version]) => `${dependency}@${version}`).join(' ')
							+ " && svelte-kit sync",
					},
					devDependencies: {
						"@sveltejs/adapter-node": "^6.0.5",
						"@sveltejs/kit": "^3.5.3",
						"@sveltejs/vite-plugin-svelte": "^7.3.1",
						"@tailwindcss/vite": "^4.3.3",
						"@lucide/svelte": "^1.56.0",
						svelte: "^5.62.0",
						"svelte-check": "^4.7.6",
						tailwindcss: "^4.3.3",
						typescript: "^6.0.3",
						"@types/node": "^22.20.8",
						vite: "^8.4.4",
						vitest: "^5.1.2",
						"@vitest/coverage-v8": "^5.1.2",
						"@playwright/test": "^1.64.0",
					},
					dependencies: {
						...uiDependencies,
						...Object.assign({}, ...drivers),
						"better-sqlite3": "^13.2.0",
						"drizzle-orm": "^0.45.4",
						mysql2: "^3.27.0",
						postgres: "^3.4.9",
						"@beeblock/svelar": `^${svelarVersion}`,
						clsx: "^2.1.1",
						"tailwind-merge": "^3.7.0",
						"tw-animate-css": "^1.4.0",
						...validationDependencies,
					},
					overrides: {
						"runed@>=0.35.1 <0.38.0": "^0.38.0",
						exceljs: { unzipper: "^0.12.5", uuid: "^11.1.1" },
						"esbuild@>=0.27.3 <0.28.1": "^0.28.2",
					},
				},
				null,
				2,
			) + "\n"
		);
	}

	static validationConfig(validation: ValidationProvider = 'zod'): string {
		return JSON.stringify({ validation }, null, 2) + "\n";
	}

	static applyValidationProvider(content: string, validation: ValidationProvider = 'zod', producerPath?: string): string {
		// This controlled producer consumes the same framework Zod 4 contracts as its backend FormRequests.
		if (validation === 'zod' || producerPath === 'src/routes/admin/dashboard/+page.svelte') return content;

		return content
			.replace(/(import \{)([^}]+)(\} from 'sveltekit-superforms\/adapters';)/g, (_match, start: string, imports: string, end: string) =>
				start + imports.replace(/\bzod4?Client\b/g, 'valibotClient').replace(/\bzod4?\b/g, 'valibot') + end)
			.replace(/\bzod4?Client\(/g, 'valibotClient(')
			.replace(/\bzod4?\(/g, 'valibot(');
	}

	static svelteConfig(): string { return stub('app/svelteConfig.js.stub'); }

	static svelarDevRuntimeScript(): string { return stub('app/svelarDevRuntimeScript.mjs.stub'); }

	static viteConfig(): string { return stub('app/viteConfig.ts.stub'); }

	static tsConfig(): string {
		return (
			JSON.stringify(
				{
					extends: "$app/tsconfig",
					include: ["src", "tests", "*.ts", "*.js"],
					exclude: ["src/service-worker"],
					compilerOptions: {
						allowJs: true,
						checkJs: true,
						esModuleInterop: true,
						forceConsistentCasingInFileNames: true,
						resolveJsonModule: true,
						skipLibCheck: true,
						sourceMap: true,
						strict: true,
						moduleResolution: "bundler",
						types: ["$app/types", "node", "vite/client"],
					},
				},
				null,
				2,
			) + "\n"
		);
	}

	static appHtml(): string { return stub('app/appHtml.html.stub'); }

	static faviconSvg(): string { return stub('app/faviconSvg.svg.stub'); }

	static appCss(): string { return stub('app/appCss.css.stub'); }

	static componentsJson(): string {
		return (
			JSON.stringify(
				{
					$schema: "https://shadcn-svelte.com/schema.json",
					tailwind: {
						css: "src/app.css",
						baseColor: "slate",
					},
					aliases: {
						lib: "$lib",
						utils: "$lib/utils",
						components: "$lib/components",
						ui: "$lib/components/ui",
						hooks: "$lib/hooks",
					},
					typescript: true,
					registry: "https://shadcn-svelte.com/registry",
				},
				null,
				2,
			) + "\n"
		);
	}

	static utilsCn(): string { return stub('app/utilsCn.ts.stub'); }

	static appDts(): string { return stub('app/appDts.ts.stub'); }

	static appTs(): string { return stub('app/appTs.ts.stub'); }

	static readinessRepository(): string { return stub('modules/readinessRepository.ts.stub'); }

	static hooksServerTs(): string { return stub('app/hooksServerTs.ts.stub'); }

	static envExample(): string { return stub('app/envExample.env.stub'); }

	static gitignore(): string { return stub('app/gitignore.txt.stub'); }

	static runtimeGuidance(): string { return stub('app/runtimeGuidance.md.stub'); }

	static agentsMd(): string {
		return `# Svelar App — Agent Guidelines

## Required Flow

- This app targets SvelteKit 3: configure it in the Vite plugin, use Superforms 3 and keep explicit \`$lib\` aliases (native \`#lib/*\` imports may coexist). Do not regenerate legacy \`svelte.config.js\`, removed \`$app/stores\` or old navigation options. Keep TypeScript 6 and Node 22 ambient types unless compatibility is explicitly verified.
- Existing-app major migrations require \`npx svelar update --migrate-sveltekit3 --dry-run\`, reviewed backups and the generated \`SVELTEKIT3-MIGRATION.md\`. Do not overwrite custom config, change the validation provider, install dependencies or run destructive migrations without owner approval. Manual items mean the upgrade is not complete.

- Follow the Svelar architecture: route -> controller/page action -> FormRequest/shared schema validation -> DTO -> action/service -> repository -> model/resource -> response.
- Use Svelar CLI generators before hand-writing artifacts when a generator exists.
- For CRUD/API features, start with \`npx svelar make:entity ... --crud\` or the focused \`make:controller\`, \`make:request\`, \`make:schema\`, \`make:dto\`, \`make:action\`, \`make:resource\`, \`make:repository\`, and \`make:model\` commands. If you skip a generator, explain the reason before editing files.
- Use Svelar ORM and migrations. Avoid raw SQL unless it is a low-level driver/infrastructure exception.
- Keep one migration per table or focused schema change.
- Use shared schemas for backend validation and frontend forms. Use Superforms where app forms need shared validation.
- Keep validation consistent with \`svelar.validation.json\`. Use Zod schemas in Zod apps and Valibot schemas in Valibot apps.
- Use policies, permissions, teams, middleware, rate limits, sessions, jobs, events, listeners, observers, cache, storage, search, PDF, and broadcasting through Svelar APIs instead of ad hoc implementations.

${this.runtimeGuidance()}

## ORM Helper Lifecycle

### Scope And Cast Contracts

- Register named scopes through \`Model.addGlobalScope\`; scopes inherit safely and use a synchronous, frozen, condition-only adapter. They cannot execute/raw-rewrite a query. Group application OR predicates inside protected boundaries.
- Scope-aware inserts require explicit equality/IN/null-compatible attributes. Never infer defaults from arbitrary predicates; range/pattern/negative scope inserts fail closed. Authorize \`withoutGlobalScope\` explicitly; scoped bulk upsert/FROM/union bypasses are rejected.
- Use exact \`decimal\`/\`decimal:<scale>\` string casts for monetary decimals instead of Number. Custom \`AttributeCast\` defines synchronous get/set/optional equals. Mutable JSON/Date edits are tracked against deep originals and persisted change snapshots.
- Keyset iteration respects custom primary keys and OR grouping. Bulk QueryBuilder writes remain eventless; individual Model persistence provides observers/audit/search outbox effects.

### Find-Or-Create Contracts

- Model-aware \`firstOrCreate\` and \`updateOrCreate\` return full Model instances, even after \`select(...)\`. Clone builders to preserve caller filters, connection, tenant scope, and soft-delete scope; do not append lookup criteria to the caller.
- Keep automatic tenant and soft-delete guards outside grouped user predicates, including OR/raw OR. Helpers also group caller predicates before adding search criteria and the row primary key, so OR cannot widen a lookup or single-record update beyond those guards.
- Delegate model writes to the full \`Model.create\` / \`fill\` / \`save\` lifecycle: respect \`fillable\`, generated IDs, timestamps, JSON casts, observers, audit, and configured Searchable synchronization. An existing \`firstOrCreate\` match is read-only.
- Seed new records only from the passed search plus create/update attributes, not inferred \`where\` defaults. Use SQL \`IS NULL\` for null search attributes and reject undefined search attributes.
- \`Model.forTenant(teamId)\` and a plain builder's \`.forTenant(teamId)\` establish real explicit tenant scopes, preserved by clone. They guard reads/writes, auto-assign the selected tenant during helper creation, and guard upsert without ambient context; conflicting tenant values are rejected. Arbitrary \`where('team_id', teamId)\` is not a creation default. Authorize \`withoutTenantScope()\` as an administrative bypass; unscoped tenant-model creation still requires an explicit tenant attribute.
- Require matching database unique constraints in migrations. Recover only a recognized unique violation from the INSERT, then re-read the winner using the same visible, filtered, scoped search. In an active PostgreSQL transaction, isolate the INSERT with a savepoint before recovery.
- Propagate unrelated storage and observer errors; do not treat lifecycle failures as duplicate-insert success or retry the whole lifecycle. If a scoped update target is missing, throw before updated/saved post-hooks, including no-dirty updates.
- These helpers are not atomic; concurrent updates to an existing record are last-writer-wins. Use database \`upsert\` or transaction/locking when atomicity is needed; \`upsert\` is eventless and does not run the full Model lifecycle.
- Tenant-scoped \`upsert\` requires the tenant column in \`conflictColumns\` and a matching composite unique constraint; ambient or explicit \`forTenant()\` scope assigns tenant values and rejects conflicts. Upsert rejects all row predicates and soft-delete scopes: consciously use \`withTrashed().upsert(...)\` for table identity, or eventful helpers for scoped row writes. PostgreSQL/SQLite guard target/excluded tenant equality; MySQL guards each assignment against any unique/PK collision. A foreign collision can throw on PostgreSQL/SQLite or no-op on MySQL; metadata is not Model success. Upsert stays eventless: supply IDs/timestamps and authorize the tenant-only \`withoutTenantScope()\` admin bypass. MySQL's empty-update self-assignment is not \`INSERT IGNORE\`; unrelated validation/storage errors propagate.
- A raw \`QueryBuilder\` without a model class is eventless and returns plain rows. Its helpers require stable unique row identity through an \`id\` column, not a custom model primary key. Both model and raw helpers require a single-table write target and reject joined, grouped/HAVING, CTE, and union queries.

## Hard Stops

- Do not implement CRUD directly inside \`src/routes/**/+server.ts\`. Route files should bind or call controllers and stay thin.
- Do not put validation, authorization, persistence, and response shaping all in a SvelteKit action or API route.
- Do not create a write path without a shared schema, FormRequest, DTO, action/service, repository/model, and resource/consistent response envelope.
- Do not create database tables from runtime code. Use migrations.
- Do not use raw SQL for normal CRUD/query work. Use models, repositories, and the Svelar ORM/query builder.
- If existing code violates these rules, stop adding more of the same pattern and first refactor the touched flow toward Svelar conventions.

## Data, Config, And Seeders

- Never hardcode app data in routes, controllers, actions, services, repositories, or Svelte components.
- Schema changes go in migrations. Do not create or alter tables from runtime code, route handlers, services, stores, jobs, or app bootstrap.
- Demo/default/reference data goes in seeders. Use \`npx svelar make:seeder\` or the existing seeder structure, then run \`npx svelar seed:run\`.
- Test data goes in factories or test setup, not production seeders or route handlers.
- Runtime settings go through \`.env\`, \`.env.example\`, \`src/app.ts\`, and Svelar config helpers. Do not hardcode secrets, URLs, ports, bucket names, provider keys, feature flags, user IDs, team IDs, role IDs, or permission IDs.
- Permission and role names may be named constants/contracts, but assignment of initial roles/permissions belongs in seeders.
- File paths, public URLs, mail provider names, queue names, disk names, and search index names should come from config or central constants, not scattered string literals.
- If a feature needs initial admin/demo records, create or update a seeder and document the login/test data.

## Feature Checklist

- HTTP/API: route file -> controller -> FormRequest -> DTO -> action/service -> repository/model -> resource/response.
- Page form: shared schema -> Superforms -> page action -> FormRequest/DTO/action -> resource-like \`{ data, meta }\` result.
- Database: migration per table/focused change, model, repository, seeder/factory where needed.
- Authorization: FormRequest \`authorize\`, policies for model decisions, roles/permissions/teams where feature access is user-configurable.
- Side effects: events/listeners/observers; queue jobs for slow or retryable work.
- Runtime services: use Svelar cache, queue, scheduler, storage/uploads, PDF, mail, search, broadcasting, audit/logging, and webhooks APIs instead of one-off integrations.
- UI: loading states, inline validation, no duplicate validation toasts, success/error feedback, empty states, and realtime updates where expected.
- Tests: add focused unit/feature/browser tests for the behavior touched, including permissions and failure cases.

## Imports

- Prefer app aliases such as \`$lib/modules/...\`, \`$lib/shared/...\`, \`$lib/database/...\`, and \`$lib/factories/...\`.
- Prefer Svelar subpath imports such as \`@beeblock/svelar/orm\`, \`@beeblock/svelar/routing\`, \`@beeblock/svelar/forms\`, \`@beeblock/svelar/validation\`, \`@beeblock/svelar/auth\`, \`@beeblock/svelar/queue\`, and \`@beeblock/svelar/storage\`.

## Frontend

- Use Svelte 5 runes in \`.svelte\` files: \`$props\`, \`$state\`, \`$derived\`, \`$effect\`, and \`{@render children()}\`.
- Do not use Svelte runes in plain \`.ts\` files.
- Use generated shadcn-svelte components for app UI.
- Mutating browser \`fetch\` calls must include Svelar's CSRF header. Enhanced forms can use the regular form flow.

## Verification

- Before shipping meaningful changes, run focused tests and \`npm run build\` when feasible.
- Ambient \`App.Locals\` declarations belong in \`src/svelar.d.ts\`; \`src/app.ts\` shadows a same-name \`app.d.ts\`. Keep anonymous users nullable and narrow authentication before reading user IDs.
- For queue or scheduler behavior, run \`npm run dev:worker\` and \`npm run dev:scheduler\` locally with Redis available.
- Do not revert unrelated user changes in the working tree.
`;
	}

	static claudeMd(): string {
		return this.agentsMd();
	}

	static codexSvelarSkill(): string {
		return `---
name: svelar-specialist
description: Use when working in this Svelar app, including scaffolding, routes, controllers, FormRequests, DTOs, schemas, ORM models, migrations, repositories, services, actions, resources, auth, policies, permissions, teams, queues, cache, scheduler, events, listeners, observers, mail, notifications, storage/uploads, PDF, search, SSE/Soketi broadcasting, webhooks, audit/logging, Docker, browser testing, production hardening, or any @beeblock/svelar import.
---

# Svelar Specialist

Use this skill for Svelar app work. This app targets SvelteKit 3 with Vite plugin configuration, explicit \`$lib\` aliases and Superforms 3. Follow Svelar conventions first; do not replace them with ad hoc SvelteKit-only code for real features.

## Non-Negotiable Rules

- For existing-app Kit 3 upgrades, preview \`npx svelar update --migrate-sveltekit3 --dry-run\` and review the app-specific \`SVELTEKIT3-MIGRATION.md\`. Preserve secrets/data/schema history and the validation provider; ambiguous custom config is manual work, not permission for a force overwrite. Keep the tested TypeScript 6 compiler API and Node 22 types. Record actual type/test/build/browser outcomes.

- Use Svelar CLI generators before hand-writing artifacts whenever a generator exists.
- For CRUD/API features, start with \`npx svelar make:entity ... --crud\` or the focused \`make:controller\`, \`make:request\`, \`make:schema\`, \`make:dto\`, \`make:action\`, \`make:resource\`, \`make:repository\`, and \`make:model\` commands. If you skip a generator, explain the reason before editing files.
- Use controllers for HTTP/API resources. SvelteKit page server actions may orchestrate page forms, but business workflows still go through FormRequest -> DTO -> action/service.
- Default flow: route -> controller/page action -> FormRequest/shared schema validation -> DTO -> action -> service -> repository -> model/resource -> response.
- Use both FormRequest classes and DTOs for write paths. FormRequest validates and authorizes; DTO carries validated data into actions/services.
- Use shared contract schemas for frontend and backend validation. Do not duplicate one schema for Superforms and another schema for FormRequest.
- Keep validation consistent with \`svelar.validation.json\`: Zod apps use \`@beeblock/svelar/validation\`; Valibot apps use \`@beeblock/svelar/validation/valibot\`.
- Use Svelar ORM, models, repositories, and migrations. Avoid raw SQL except explicit infrastructure-level driver behavior that the ORM cannot represent.
- Create one migration per table or focused schema change.
- Prefer integer primary keys internally plus UUID v7 or ULID public identifiers for API/UI exposure when useful.
- Use policies, permissions, roles, teams, middleware, rate limits, sessions, jobs, events, listeners, observers, cache, storage, search, PDF, mail, notifications, audit, logs, and broadcasting through Svelar APIs instead of custom one-off implementations.
- Mutating browser \`fetch\` calls must include the Svelar CSRF token header. Enhanced forms can rely on the form flow.
- Use \`$lib/...\` aliases for app-owned imports. Keep relative imports only for local SvelteKit conventions like \`./$types\`.
- Use generated shadcn-svelte components for app UI. Reserve Svelar UI components for framework surfaces.
- Use Svelte 5 runes in \`.svelte\` files only: \`$props\`, \`$state\`, \`$derived\`, \`$effect\`, and \`{@render children()}\`.
- Do not use Svelte runes in plain \`.ts\` files.

## Hard Stops

- Do not implement CRUD directly inside \`src/routes/**/+server.ts\`. Route files should bind or call controllers and stay thin.
- Do not put validation, authorization, persistence, and response shaping all in a SvelteKit action or API route.
- Do not create a write path without a shared schema, FormRequest, DTO, action/service, repository/model, and resource/consistent response envelope.
- Do not create database tables from runtime code. Use migrations.
- Do not use raw SQL for normal CRUD/query work. Use models, repositories, and the Svelar ORM/query builder.
- If existing code violates these rules, stop adding more of the same pattern and first refactor the touched flow toward Svelar conventions.

## Data, Config, And Seeders

- Never hardcode app data in routes, controllers, actions, services, repositories, or Svelte components.
- Schema changes go in migrations. Do not create or alter tables from runtime code, route handlers, services, stores, jobs, or app bootstrap.
- Demo/default/reference data goes in seeders. Use \`npx svelar make:seeder\` or the existing seeder structure, then run \`npx svelar seed:run\`.
- Test data goes in factories or test setup, not production seeders or route handlers.
- Runtime settings go through \`.env\`, \`.env.example\`, \`src/app.ts\`, and Svelar config helpers. Do not hardcode secrets, URLs, ports, bucket names, provider keys, feature flags, user IDs, team IDs, role IDs, or permission IDs.
- Permission and role names may be named constants/contracts, but assignment of initial roles/permissions belongs in seeders.
- File paths, public URLs, mail provider names, queue names, disk names, and search index names should come from config or central constants, not scattered string literals.
- If a feature needs initial admin/demo records, create or update a seeder and document the login/test data.

## Feature Checklist

- HTTP/API: route file -> controller -> FormRequest -> DTO -> action/service -> repository/model -> resource/response.
- Page form: shared schema -> Superforms -> page action -> FormRequest/DTO/action -> resource-like \`{ data, meta }\` result.
- Database: migration per table/focused change, model, repository, seeder/factory where needed.
- Authorization: FormRequest \`authorize\`, policies for model decisions, roles/permissions/teams where feature access is user-configurable.
- Side effects: events/listeners/observers; queue jobs for slow or retryable work.
- Runtime services: use Svelar cache, queue, scheduler, storage/uploads, PDF, mail, search, broadcasting, audit/logging, and webhooks APIs instead of one-off integrations.
- UI: loading states, inline validation, no duplicate validation toasts, success/error feedback, empty states, and realtime updates where expected.
- Tests: add focused unit/feature/browser tests for the behavior touched, including permissions and failure cases.

## CLI-First Workflow

For a full Laravel-style resource, start with \`make:entity\`:

- \`npx svelar make:entity Invoice --module=billing --fields "title:string,total:number,status:enum(draft,paid)" --crud --capability=invoices --scope=team --screen-route=/invoices\`

Use focused generators for individual artifacts:

- \`npx svelar make:model Invoice --module=billing\`
- \`npx svelar make:migration create_invoices_table\`
- \`npx svelar make:schema invoice --module=billing\`
- \`npx svelar make:dto CreateInvoice --module=billing --input=CreateInvoiceInput --schema=invoice\`
- \`npx svelar make:request CreateInvoiceRequest --module=billing\`
- \`npx svelar make:action CreateInvoiceAction --module=billing\`
- \`npx svelar make:service InvoiceService --module=billing\`
- \`npx svelar make:repository InvoiceRepository --module=billing\`
- \`npx svelar make:controller InvoiceController --module=billing --capability=invoices --scope=team --screen-route=/invoices\`
- \`npx svelar make:resource InvoiceResource --module=billing\`
- \`npx svelar make:event InvoicePaid --module=billing\`
- \`npx svelar make:listener SendInvoiceReceipt --module=billing\`
- \`npx svelar make:observer InvoiceObserver --module=billing\`
- \`npx svelar make:job SyncInvoiceJob\`
- \`npx svelar make:task PruneOldInvoices\`
- \`npx svelar make:command ReconcileInvoices\`
- \`npx svelar make:channel TeamChannel\`
- \`npx svelar make:broadcasting\`
- \`npx svelar make:dashboard --capability=operations --scope=platform\`
- \`npx svelar make:docker\`
- \`npx svelar make:test InvoiceService --unit\`

Runtime commands include \`migrate\`, \`seed:run\`, \`routes:list\`, \`queue:work\`, \`queue:failed\`, \`queue:retry\`, \`queue:flush\`, \`schedule:run\`, \`search:setup\`, and \`tinker\`.

## DDD Module Layout

In generated DDD apps, module artifacts belong here:

- \`contracts/schemas/<name>.schema.ts\`
- \`domain/models/<Model>.ts\`
- \`domain/events/<Event>.ts\`
- \`domain/observers/<Observer>.ts\`
- \`domain/policies/<Policy>.ts\`
- \`application/actions/<Action>.ts\`
- \`application/dto/<Dto>.ts\`
- \`application/listeners/<Listener>.ts\`
- \`application/notifications/<Notification>.ts\`
- \`application/services/<Service>.ts\`
- \`infrastructure/repositories/<Repository>.ts\`
- \`interface/http/controllers/<Controller>.ts\`
- \`interface/http/requests/<Request>.ts\`
- \`interface/http/resources/<Resource>.ts\`

Cross-cutting files belong under \`src/lib/shared/channels\`, \`commands\`, \`jobs\`, \`middleware\`, \`providers\`, and \`scheduler\`. Migrations and seeders belong under \`src/lib/database\`.

Do not put a pile of unrelated files directly under the module root. Keep routes thin and delegate to controllers/actions.

## Required Write Flow

For create/update/delete workflows:

1. Shared schema in \`contracts/schemas\`.
2. FormRequest in \`interface/http/requests\` imports the schema, authorizes, and returns a DTO from \`passedValidation\`.
3. DTO in \`application/dto\` is a plain typed payload.
4. Action in \`application/actions\` executes the use case.
5. Service in \`application/services\` orchestrates reusable business behavior.
6. Repository in \`infrastructure/repositories\` owns persistence queries.
7. Model in \`domain/models\` owns table mapping, casts, relationships, fillable/hidden, soft deletes, observers.
8. Resource in \`interface/http/resources\` shapes API responses.
9. Controller in \`interface/http/controllers\` accepts the request and returns Svelar responses/resources.

For page forms, the page action may call the FormRequest/action directly, but it must not become the business layer.

## Validation And Superforms

Zod schemas import from \`@beeblock/svelar/validation\`:

- \`import { z, rules } from '@beeblock/svelar/validation';\`
- \`export type CreatePostInput = z.infer<typeof createPostSchema>;\`

Valibot schemas import from \`@beeblock/svelar/validation/valibot\`:

- \`import { rules, v } from '@beeblock/svelar/validation/valibot';\`
- \`export type CreatePostInput = v.InferOutput<typeof createPostSchema>;\`

Superforms rules:

- Use the same shared schema as FormRequest.
- Render validation failures inline under every input.
- Use \`aria-invalid\` for invalid controls.
- Do not show duplicate validation toasts for ordinary field errors.
- Disable controls during pending/delayed submissions.
- Reset create forms after successful create when expected.
- Return a Svelar resource-like envelope: \`{ data, meta }\`.
- Include \`meta.form\` on success, validation failure, and service failure so enhanced forms update immediately.
- Update response/result panels from the action result, not stale cached load data.

## API Response Shape

Prefer Svelar resources:

- \`return this.ok(new PostResource(post));\`
- \`return this.created(new PostResource(post));\`
- \`return this.forbidden('You do not have permission to perform this action.');\`

Use consistent envelopes with \`data\` and optional \`meta\`. Do not invent unrelated \`{ ok, status, payload }\` shapes per feature.

## Controllers And Routes

API route files should be thin and bind controllers:

- Import \`resource\` from \`@beeblock/svelar/routing\`.
- Import the controller from \`$lib/modules/<module>/interface/http/controllers/<Controller>.js\`.
- Export the HTTP handlers returned by \`resource(Controller)\`.

Controllers validate through FormRequests, call actions/services, and return resources. Do not put persistence logic directly in route files.

## Migrations, Models, Repositories, ORM

- Use \`Migration\` and the Svelar schema builder.
- Use \`.default(value)\`, not \`.defaultTo(value)\`.
- Use \`addColumn\` and \`dropColumn\`; do not invent \`alterTable\`.
- Models extend \`Model\`.
- Use \`fillable\`, \`hidden\`, casts, relationships, timestamps, soft deletes, observers, and public ID helpers as needed.
- Repositories wrap query use cases and hide query details from services/controllers.
- Prefer \`Model.query()\` and repository methods over raw connection queries.
- Cross-driver behavior matters: SQLite, PostgreSQL, and MySQL are supported out of the box.

### Find-Or-Create Contracts

- Model-aware \`firstOrCreate\` and \`updateOrCreate\` return full Model instances, even after \`select(...)\`. Clone builders to preserve caller filters, connection, tenant scope, and soft-delete scope; do not append lookup criteria to the caller.
- Keep automatic tenant and soft-delete guards outside grouped user predicates, including OR/raw OR. Helpers also group caller predicates before adding search criteria and the row primary key, so OR cannot widen a lookup or single-record update beyond those guards.
- Delegate model writes to the full \`Model.create\` / \`fill\` / \`save\` lifecycle: respect \`fillable\`, generated IDs, timestamps, JSON casts, observers, audit, and configured Searchable synchronization. An existing \`firstOrCreate\` match is read-only.
- Seed new records only from the passed search plus create/update attributes, not inferred \`where\` defaults. Use SQL \`IS NULL\` for null search attributes and reject undefined search attributes.
- \`Model.forTenant(teamId)\` and a plain builder's \`.forTenant(teamId)\` establish real explicit tenant scopes, preserved by clone. They guard reads/writes, auto-assign the selected tenant during helper creation, and guard upsert without ambient context; conflicting tenant values are rejected. Arbitrary \`where('team_id', teamId)\` is not a creation default. Authorize \`withoutTenantScope()\` as an administrative bypass; unscoped tenant-model creation still requires an explicit tenant attribute.
- Require matching database unique constraints in migrations. Recover only a recognized unique violation from the INSERT, then re-read the winner using the same visible, filtered, scoped search. In an active PostgreSQL transaction, isolate the INSERT with a savepoint before recovery.
- Propagate unrelated storage and observer errors; do not treat lifecycle failures as duplicate-insert success or retry the whole lifecycle. If a scoped update target is missing, throw before updated/saved post-hooks, including no-dirty updates.
- These helpers are not atomic; concurrent updates to an existing record are last-writer-wins. Use database \`upsert\` or transaction/locking when atomicity is needed; \`upsert\` is eventless and does not run the full Model lifecycle.
- Tenant-scoped \`upsert\` requires the tenant column in \`conflictColumns\` and a matching composite unique constraint; ambient or explicit \`forTenant()\` scope assigns tenant values and rejects conflicts. Upsert rejects all row predicates and soft-delete scopes: consciously use \`withTrashed().upsert(...)\` for table identity, or eventful helpers for scoped row writes. PostgreSQL/SQLite guard target/excluded tenant equality; MySQL guards each assignment against any unique/PK collision. A foreign collision can throw on PostgreSQL/SQLite or no-op on MySQL; metadata is not Model success. Upsert stays eventless: supply IDs/timestamps and authorize the tenant-only \`withoutTenantScope()\` admin bypass. MySQL's empty-update self-assignment is not \`INSERT IGNORE\`; unrelated validation/storage errors propagate.
- A raw \`QueryBuilder\` without a model class is eventless and returns plain rows. Its helpers require stable unique row identity through an \`id\` column, not a custom model primary key. Both model and raw helpers require a single-table write target and reject joined, grouped/HAVING, CTE, and union queries.

${this.runtimeGuidance()}

## Auth, Policies, Permissions, Teams

- Use Svelar auth/session/API-token helpers instead of custom auth code.
- Use FormRequest \`authorize\` for request-level authorization.
- Use policies for model/resource decisions.
- Use \`Permissions\` and roles for RBAC.
- Use \`Teams\` for team-scoped membership, invitations, and resource access.
- Team RBAC uses an explicit immutable \`Permissions.forTeam(team.id)\` facade after membership authorization. Global \`Permissions\`/\`HasRoles\` checks do not inherit team grants. Use \`Permissions.global()\` for platform gates.
- Register application capabilities in code and sync them in a seeder with \`Permissions.syncCapabilities()\`; UI-created permission names alone do not create backend gates.
- Unauthorized page actions should surface a toast/alert/modal or inline message where the user can continue, not crash into a generic 500.
- API routes should return 401/403 resource responses, not unhandled exceptions.

## Events, Listeners, Observers, Cross-Module Reads

Events are for side effects. Listeners react immediately or dispatch queue jobs for slow/retryable work. Observers handle model lifecycle work. Register observers and listeners in a provider, usually \`EventServiceProvider\`.

For request/response reads across modules, do not import another module's model/repository/controller. Use a narrow public application service/query/facade from the owning module and return plain DTO/contract data. Events are not for data queries.

## Queues, Scheduler, Cache

- Use \`Queue\` and \`Job\` for background work.
- Use Redis/BullMQ for async production queues where configured.
- Use finite \`--once\` workers in tests.
- Use \`ScheduledTask\` and register tasks explicitly.
- Use fixed five-field cron and explicit \`.timezone(...)\` when host-local time is not intended. Day-of-month/day-of-week restrictions use OR; \`TaskInfo.nextRun\` can be null when unavailable.
- Use database-backed scheduler locks for no-overlap tasks.
- Run \`npm run dev:worker\` and \`npm run dev:scheduler\` when testing local runtime behavior.
- Expose queue/scheduler status through the Svelar dashboard when relevant.
- Pass the queue name to \`JobMonitor.getJob/retryJob/deleteJob\` so job IDs cannot resolve in another queue. Runtime metrics can be unknown; do not replace null with a false healthy value.
- Inspect \`ScheduleMonitor.runTask()\` results: \`skipped\` means overlap prevented execution and \`success: false\` means execution failed. An awaited promise alone is not success.
- Use callback-scoped \`fakeQueue\`, \`fakeEvents\`, \`fakeNotifications\`, \`fakeHttp\`, and \`fakeMail\` from \`@beeblock/svelar/testing\`; await all work inside the callback so interception is restored reliably.

## Shared Logs And Durable Search

- Configure the database LogViewer in the common app bootstrap and run migrations. Memory viewing is explicitly process-local; never create log tables at runtime.
- Await all viewer reads/writes. Use \`LogViewer.page({ cursor, limit, tenantId, correlationId })\` and its \`{ data, meta }\` envelope. A tenant filter is not authorization. Schedule \`LogViewer.prune()\` for retention.
- Database tails follow persisted entries across processes. Close subscriptions on disconnect, support entry-ID/Last-Event-ID replay, and report failures through a different sink.
- Search defaults to a durable outbox on the model database. Model writes and indexing intent share a transaction; queue signals occur only after commit. Existing apps register \`SearchOutboxSweep\` to recover failed dispatches and retries.
- Meilisearch outages must not make committed writes look failed. Outbox persistence failure rolls back the write. Inspect outbox stats, dead letters and replay instead of swallowing lost synchronization.
- Inline delivery is explicit \`syncDriver: 'inline'\`. Index hidden-safe serialized fields or an explicit safe \`toSearchableObject()\`; never index secrets.
- Reindex with keyset \`chunkById\`. Bulk query writes are eventless; individual Model writes provide observers/audit/outbox effects.
- \`Connection.afterCommit\` captures application context and discards rolled-back callbacks. \`AfterCommitError.committed === true\` means never blindly repeat the original write. Await database work; detached work cannot reuse ended transactions.

## Storage, Uploads, PDF, Mail, Search

- Use \`Storage\` and \`Uploads\`; do not expose internal Docker URLs such as \`http://rustfs:9000/...\` to browser users.
- Use RustFS for local S3-compatible storage. Do not add MinIO.
- Browser-facing downloads/previews should go through authorized app routes or temporary public URLs.
- PDFKit is the local default; Gotenberg tests must set \`PDF_DRIVER=gotenberg\`.
- Gotenberg webhook workflows should show visible queued/ready state in the UI and notify users when ready.
- Mail drivers include SMTP, Postmark, Resend, Mailtrap, log, and null.
- Use \`Search\` and \`Searchable\` for Meilisearch indexing and fallback search.

## Broadcasting And Realtime

- SSE and Soketi/Pusher are separate paths; test both when claiming realtime coverage.
- Soketi health pings are not enough. Prove visible cross-browser updates.
- Use channel authorization for private/presence channels.
- Browser mutations that should update other users must broadcast an event after the successful action/service commit.

## Docker And Production

- Generated Docker should use adapter-node.
- Keep separate \`app\`, \`worker\`, and \`scheduler\` services.
- Keep optional runtime adapters externalized when needed: \`bcrypt\`, \`argon2\`, \`bullmq\`, \`ioredis\`, \`meilisearch\`, \`@aws-sdk/client-s3\`, \`@aws-sdk/s3-request-presigner\`.
- For PostgreSQL production checks, use PgBouncer with prepared statements disabled and \`pg_stat_statements\` enabled.
- Generated local service ports should be non-default/randomizable because other local projects may already use common ports.

## Imports

Use \`@beeblock/svelar/<module>\` subpaths:

- \`@beeblock/svelar/orm\` for \`Model\`, \`SoftDeletes\`
- \`@beeblock/svelar/database\` for \`Migration\`
- \`@beeblock/svelar/routing\` for \`Controller\`, \`Resource\`, \`FormRequest\`
- \`@beeblock/svelar/validation\` or \`@beeblock/svelar/validation/valibot\`
- \`@beeblock/svelar/auth\`, \`hashing\`, \`cache\`, \`queue\`, \`scheduler\`, \`storage\`, \`uploads\`, \`search\`, \`pdf\`, \`broadcasting\`, \`audit\`, \`webhooks\`, \`teams\`, \`permissions\`, \`api-keys\`, \`hooks\`, \`config\`

Use \`$lib/modules/...\`, \`$lib/shared/...\`, \`$lib/database/...\`, and \`$lib/factories/...\` for app imports.

## Dogfood App Standard

A dogfood app must expose user workflows that prove Svelar features, not only service health pings.

- Start with Svelar CLI scaffolding.
- Keep a step-by-step timeline in the app docs for material work and verification.
- Use the feature being tested in a visible workflow.
- Upload tests should show browser-safe previews/downloads.
- Soketi tests should update a second browser without refresh.
- Gotenberg webhook tests should update a queue/listing screen.
- Test with real Docker services where possible: Postgres/PgBouncer, Redis/BullMQ/cache, RustFS, Gotenberg, Meilisearch, Soketi, and mail provider adapters.
- Validate browser UX: loading states, empty states, inline validation errors without duplicate toasts, toast/alert feedback, realtime updates, and no stale form state.

## Verification

- Run focused tests after changes.
- Review \`update --migrate-zod4 --dry-run\` and the separate \`update --migrate-core --dry-run\` for recognized historical scaffolds before approving edits. Exact-original backups do not replace schema review, authorization tests, browser login or a production build; never blanket-overwrite customized source to silence compiler errors.
- Verify desktop/mobile labels, inline validation without duplicate toasts, bounded page width and keyboard scrolling in both admin views. Test browser startup cleanup on failure.
- Keep ambient \`App.Locals\` declarations in \`src/svelar.d.ts\`, not a file shadowed by the \`src/app.ts\` bootstrap. Never hide missing auth checks with non-null assertions or an \`any\` index signature.
- Run \`npm run build\` before release-impacting work.
- For generated app or dogfood verification, use sibling apps under \`/Users/rzeradev/projects/beeblock/svelar-testing-area/\`.
- Test browser-visible behavior with Postgres/PgBouncer, Redis/BullMQ/cache, RustFS, Gotenberg, Meilisearch, auth/session/API tokens, policies/permissions, teams, webhooks, uploads, PDF, SSE, Soketi/Pusher realtime, logs, audit, exception handling, scheduler, CLI commands, and tinker when those features are in scope.
`;
	}

	static claudeSvelarSkill(): string {
		return this.codexSvelarSkill();
	}

	static svelarDatabaseJson(): string {
		return (
			JSON.stringify(
				{
					default: "sqlite",
					connections: {
						sqlite: {
							driver: "sqlite",
							filename: "database.db",
						},
						postgres: {
							driver: "postgres",
							host: "localhost",
							port: 5432,
							database: "svelar_db",
							user: "postgres",
							password: "secret",
						},
						mysql: {
							driver: "mysql",
							host: "localhost",
							port: 3306,
							database: "svelar_db",
							user: "root",
							password: "secret",
						},
					},
					migrations: {
						table: "migrations",
						path: "src/lib/database/migrations",
					},
				},
				null,
				2,
			) + "\n"
		);
	}

	// ─── Domain Layer ──────────────────────────────────────────

	static userModel(): string { return stub('modules/userModel.ts.stub'); }

	static postModel(): string { return stub('modules/postModel.ts.stub'); }

	static userRepository(): string { return stub('modules/userRepository.ts.stub'); }

	static permissionManifest(actions: readonly string[]): string {
		const definition = {
			screens: [{ resource: 'operations', label: 'Operations', group: 'Platform', route: '/admin/dashboard', scope: 'platform' }],
			actions: actions.map((action) => ({ screen: 'operations', action, label: action.split('.').join(' ') })),
			aliases: [],
			systemProfiles: [{ name: 'platform-operator', label: 'Platform operator', scope: 'platform', defaults: 'all' }],
		};
		return `import { PermissionManifest, type PermissionManifestDefinition } from '@beeblock/svelar/permissions';

export const permissionDefinition: PermissionManifestDefinition = ${JSON.stringify(definition, null, 2)};
export const permissionManifest = new PermissionManifest(permissionDefinition);
`;
	}

	static platformIdentityService(): string { return stub('modules/platformIdentityService.ts.stub'); }

	static roleRepository(): string { return stub('modules/roleRepository.ts.stub'); }

	static dashboardProvidersService(): string { return stub('modules/dashboardProvidersService.ts.stub'); }

	static postRepository(): string { return stub('modules/postRepository.ts.stub'); }

	static authService(): string { return stub('modules/authService.ts.stub'); }

	static postService(): string { return stub('modules/postService.ts.stub'); }

	static authController(): string { return stub('modules/authController.ts.stub'); }

	static postController(): string { return stub('modules/postController.ts.stub'); }

	static adminController(): string { return stub('modules/adminController.ts.stub'); }

	static registerRequest(): string { return stub('modules/registerRequest.ts.stub'); }

	static loginRequest(): string { return stub('modules/loginRequest.ts.stub'); }

	static forgotPasswordRequest(): string { return stub('modules/forgotPasswordRequest.ts.stub'); }

	static resetPasswordRequest(): string { return stub('modules/resetPasswordRequest.ts.stub'); }

	static otpSendRequest(): string { return stub('modules/otpSendRequest.ts.stub'); }

	static otpVerifyRequest(): string { return stub('modules/otpVerifyRequest.ts.stub'); }

	static createPostRequest(): string { return stub('modules/createPostRequest.ts.stub'); }

	static updatePostRequest(): string { return stub('modules/updatePostRequest.ts.stub'); }

	static logoutRequest(): string { return stub('modules/logoutRequest.ts.stub'); }

	static verifyEmailRequest(): string { return stub('modules/verifyEmailRequest.ts.stub'); }

	static deletePostRequest(): string { return stub('modules/deletePostRequest.ts.stub'); }

	private static contractDto(name: string, input: string, fields: readonly string[], module: 'auth' | 'posts' = 'auth'): string {
		const shape = fields.length ? `Pick<${input}, ${fields.map((field) => `'${field}'`).join(' | ')}>` : input;
		return `import type { ${input} } from '$lib/modules/${module}/schemas.js';

export class ${name} {
${fields.map((field) => `  readonly ${field}: ${input}['${field}'];`).join('\n')}

  constructor(${fields.length ? 'input' : '_input'}: ${shape}) {
${fields.map((field) => `    this.${field} = input.${field};`).join('\n')}
  }
}
`;
	}

	static registerUserDto(): string { return NewCommandTemplates.contractDto('RegisterUserDto', 'RegisterInput', ['name', 'email', 'password']); }
	static loginDto(): string { return NewCommandTemplates.contractDto('LoginDto', 'LoginInput', ['email', 'password', 'remember']); }
	static forgotPasswordDto(): string { return NewCommandTemplates.contractDto('ForgotPasswordDto', 'ForgotPasswordInput', ['email']); }
	static resetPasswordDto(): string { return NewCommandTemplates.contractDto('ResetPasswordDto', 'ResetPasswordInput', ['token', 'email', 'password']); }
	static otpSendDto(): string { return NewCommandTemplates.contractDto('OtpSendDto', 'OtpRequestInput', ['email']); }
	static otpVerifyDto(): string { return NewCommandTemplates.contractDto('OtpVerifyDto', 'OtpVerifyInput', ['email', 'code']); }
	static logoutDto(): string { return NewCommandTemplates.contractDto('LogoutDto', 'LogoutInput', []); }
	static verifyEmailDto(): string { return NewCommandTemplates.contractDto('VerifyEmailDto', 'VerifyEmailInput', ['token', 'id']); }
	static updatePostDto(): string { return NewCommandTemplates.contractDto('UpdatePostDto', 'UpdatePostInput', ['id', 'title', 'slug', 'body', 'published'], 'posts'); }
	static deletePostDto(): string { return NewCommandTemplates.contractDto('DeletePostDto', 'DeletePostInput', ['id'], 'posts'); }

	static createPostDto(): string { return stub('modules/createPostDto.ts.stub'); }

	private static authWriteAction(name: string, dto: string, method: string): string {
		return `import { Action } from '@beeblock/svelar/actions';
import { AuthService, type AuthRuntimeContext } from '$lib/modules/auth/AuthService.js';
import type { ${dto} } from '$lib/modules/auth/${dto}.js';

type Result = Awaited<ReturnType<AuthService['${method}']>>;

export class ${name} extends Action<${dto}, Result> {
  constructor(context: AuthRuntimeContext, private readonly service = new AuthService(context)) { super(); }
  async execute(input: ${dto}): Promise<Result> {
    return this.service.${method}(input);
  }
}
`;
	}

	static registerUserAction(): string { return NewCommandTemplates.authWriteAction('RegisterUserAction', 'RegisterUserDto', 'register'); }
	static loginAction(): string { return NewCommandTemplates.authWriteAction('LoginAction', 'LoginDto', 'login'); }
	static logoutAction(): string { return NewCommandTemplates.authWriteAction('LogoutAction', 'LogoutDto', 'logout'); }
	static forgotPasswordAction(): string { return NewCommandTemplates.authWriteAction('ForgotPasswordAction', 'ForgotPasswordDto', 'forgotPassword'); }
	static resetPasswordAction(): string { return NewCommandTemplates.authWriteAction('ResetPasswordAction', 'ResetPasswordDto', 'resetPassword'); }
	static sendOtpAction(): string { return NewCommandTemplates.authWriteAction('SendOtpAction', 'OtpSendDto', 'sendOtp'); }
	static verifyOtpAction(): string { return NewCommandTemplates.authWriteAction('VerifyOtpAction', 'OtpVerifyDto', 'verifyOtp'); }
	static verifyEmailAction(): string { return NewCommandTemplates.authWriteAction('VerifyEmailAction', 'VerifyEmailDto', 'verifyEmail'); }

	private static postWriteAction(name: string, dto: string, method: string): string {
		return `import { Action } from '@beeblock/svelar/actions';
import { PostService } from '$lib/modules/posts/PostService.js';
import type { User } from '$lib/modules/auth/User.js';
import type { ${dto} } from '$lib/modules/posts/${dto}.js';

type Result = Awaited<ReturnType<PostService['${method}']>>;

export class ${name} extends Action<${dto}, Result> {
  constructor(private readonly user: User, private readonly service = new PostService()) { super(); }
  async execute(input: ${dto}): Promise<Result> {
    return this.service.${method}(this.user, input);
  }
}
`;
	}

	static createPostAction(): string { return NewCommandTemplates.postWriteAction('CreatePostAction', 'CreatePostDto', 'createForUser'); }
	static updatePostAction(): string { return NewCommandTemplates.postWriteAction('UpdatePostAction', 'UpdatePostDto', 'updateForUser'); }
	static deletePostAction(): string { return NewCommandTemplates.postWriteAction('DeletePostAction', 'DeletePostDto', 'deleteForUser'); }

	static userResource(): string { return stub('modules/userResource.ts.stub'); }

	static postResource(): string { return stub('modules/postResource.ts.stub'); }

	static adminSchema(validation: ValidationProvider = 'zod'): string {
		if (validation === 'valibot') {
			return `import * as v from 'valibot';

const positiveInteger = () => v.pipe(
  v.unknown(),
  v.transform((input) => Number(input)),
  v.number(),
  v.integer(),
  v.minValue(1)
);

const optionalTrimmedString = (max?: number) =>
  max
    ? v.optional(v.pipe(v.string(), v.trim(), v.maxLength(max)), '')
    : v.optional(v.pipe(v.string(), v.trim()), '');

export const updateUserRoleSchema = v.object({
  userId: positiveInteger(),
  role: v.picklist(['user', 'admin']),
});

export const deleteUserSchema = v.object({
  userId: positiveInteger(),
});

export const createRoleSchema = v.object({
  name: v.pipe(v.string(), v.trim(), v.minLength(2, 'Role name must be at least 2 characters'), v.maxLength(50)),
  guard: optionalTrimmedString(),
  description: optionalTrimmedString(255),
});

export const deleteRoleSchema = v.object({
  name: v.pipe(v.string(), v.trim(), v.minLength(1)),
  guard: optionalTrimmedString(),
});

export const createPermissionSchema = v.object({
  name: v.pipe(v.string(), v.trim(), v.minLength(2, 'Permission name must be at least 2 characters'), v.maxLength(50)),
  guard: optionalTrimmedString(),
  description: optionalTrimmedString(255),
});

export const deletePermissionSchema = v.object({
  name: v.pipe(v.string(), v.trim(), v.minLength(1)),
  guard: optionalTrimmedString(),
});

export const rolePermissionSchema = v.object({
  roleId: positiveInteger(),
  permissionId: positiveInteger(),
});

export const userRoleSchema = v.object({
  userId: positiveInteger(),
  roleId: positiveInteger(),
});

export const userPermissionSchema = v.object({
  userId: positiveInteger(),
  permissionId: positiveInteger(),
});

export const exportDataSchema = v.object({
  format: v.optional(v.picklist(['csv', 'json']), 'csv'),
});

// ── Inferred Types ───────────────────────────────────────

export type UpdateUserRoleInput = v.InferOutput<typeof updateUserRoleSchema>;
export type DeleteUserInput = v.InferOutput<typeof deleteUserSchema>;
export type CreateRoleInput = v.InferOutput<typeof createRoleSchema>;
export type DeleteRoleInput = v.InferOutput<typeof deleteRoleSchema>;
export type CreatePermissionInput = v.InferOutput<typeof createPermissionSchema>;
export type DeletePermissionInput = v.InferOutput<typeof deletePermissionSchema>;
export type RolePermissionInput = v.InferOutput<typeof rolePermissionSchema>;
export type UserRoleInput = v.InferOutput<typeof userRoleSchema>;
export type UserPermissionInput = v.InferOutput<typeof userPermissionSchema>;
export type ExportDataInput = v.InferOutput<typeof exportDataSchema>;

// ── Response Schemas ─────────────────────────────────────

export const roleResponseSchema = v.object({
  id: v.number(),
  name: v.string(),
  guard: v.string(),
  description: v.nullable(v.string()),
});

export const permissionResponseSchema = v.object({
  id: v.number(),
  name: v.string(),
  guard: v.string(),
  description: v.nullable(v.string()),
});

export type RoleResponse = v.InferOutput<typeof roleResponseSchema>;
export type PermissionResponse = v.InferOutput<typeof permissionResponseSchema>;
`;
		}

		return "import { z } from '@beeblock/svelar/validation';\n\nexport const updateUserRoleSchema = z.object({\n  userId: z.coerce.number().int().positive(),\n  role: z.enum(['user', 'admin']),\n});\n\nexport const deleteUserSchema = z.object({\n  userId: z.coerce.number().int().positive(),\n});\n\nexport const createRoleSchema = z.object({\n  name: z.string().trim().min(2, 'Role name must be at least 2 characters').max(50),\n  guard: z.string().trim().optional().or(z.literal('')),\n  description: z.string().trim().max(255).optional().or(z.literal('')),\n});\n\nexport const deleteRoleSchema = z.object({\n  name: z.string().trim().min(1),\n  guard: z.string().trim().optional().or(z.literal('')),\n});\n\nexport const createPermissionSchema = z.object({\n  name: z.string().trim().min(2, 'Permission name must be at least 2 characters').max(50),\n  guard: z.string().trim().optional().or(z.literal('')),\n  description: z.string().trim().max(255).optional().or(z.literal('')),\n});\n\nexport const deletePermissionSchema = z.object({\n  name: z.string().trim().min(1),\n  guard: z.string().trim().optional().or(z.literal('')),\n});\n\nexport const rolePermissionSchema = z.object({\n  roleId: z.coerce.number().int().positive(),\n  permissionId: z.coerce.number().int().positive(),\n});\n\nexport const userRoleSchema = z.object({\n  userId: z.coerce.number().int().positive(),\n  roleId: z.coerce.number().int().positive(),\n});\n\nexport const userPermissionSchema = z.object({\n  userId: z.coerce.number().int().positive(),\n  permissionId: z.coerce.number().int().positive(),\n});\n\nexport const exportDataSchema = z.object({\n  format: z.enum(['csv', 'json']).default('csv'),\n});\n\n// ── Inferred Types ───────────────────────────────────────\n\nexport type UpdateUserRoleInput = z.infer<typeof updateUserRoleSchema>;\nexport type DeleteUserInput = z.infer<typeof deleteUserSchema>;\nexport type CreateRoleInput = z.infer<typeof createRoleSchema>;\nexport type DeleteRoleInput = z.infer<typeof deleteRoleSchema>;\nexport type CreatePermissionInput = z.infer<typeof createPermissionSchema>;\nexport type DeletePermissionInput = z.infer<typeof deletePermissionSchema>;\nexport type RolePermissionInput = z.infer<typeof rolePermissionSchema>;\nexport type UserRoleInput = z.infer<typeof userRoleSchema>;\nexport type UserPermissionInput = z.infer<typeof userPermissionSchema>;\nexport type ExportDataInput = z.infer<typeof exportDataSchema>;\n\n// ── Response Schemas ─────────────────────────────────────\n\nexport const roleResponseSchema = z.object({\n  id: z.number(),\n  name: z.string(),\n  guard: z.string(),\n  description: z.string().nullable(),\n});\n\nexport const permissionResponseSchema = z.object({\n  id: z.number(),\n  name: z.string(),\n  guard: z.string(),\n  description: z.string().nullable(),\n});\n\nexport type RoleResponse = z.infer<typeof roleResponseSchema>;\nexport type PermissionResponse = z.infer<typeof permissionResponseSchema>;\n";
	}


	// ─── Admin Actions ─────────────────────────────────────

	static adminActions(): string { return stub('modules/adminActions.ts.stub'); }


	// ─── Admin DTOs ─────────────────────────────────────────

	static adminDtos(): string { return stub('modules/adminDtos.ts.stub'); }


	// ─── Admin Requests ─────────────────────────────────────

	static updateUserRoleRequest(): string { return stub('modules/updateUserRoleRequest.ts.stub'); }


	static deleteUserRequest(): string { return stub('modules/deleteUserRequest.ts.stub'); }


	static createRoleRequest(): string { return stub('modules/createRoleRequest.ts.stub'); }


	static deleteRoleRequest(): string { return stub('modules/deleteRoleRequest.ts.stub'); }


	static createPermissionRequest(): string { return stub('modules/createPermissionRequest.ts.stub'); }


	static deletePermissionRequest(): string { return stub('modules/deletePermissionRequest.ts.stub'); }


	static rolePermissionRequest(): string { return stub('modules/rolePermissionRequest.ts.stub'); }


	static userRoleRequest(): string { return stub('modules/userRoleRequest.ts.stub'); }


	static userPermissionRequest(): string { return stub('modules/userPermissionRequest.ts.stub'); }


	static exportDataRequest(): string { return stub('modules/exportDataRequest.ts.stub'); }

	// ─── Admin Resources ─────────────────────────────────────

	static roleResource(): string { return stub('modules/roleResource.ts.stub'); }

	static permissionResource(): string { return stub('modules/permissionResource.ts.stub'); }

	// ─── Admin Service ───────────────────────────────────────

	static adminService(): string { return stub('modules/adminService.ts.stub'); }

	static gates(): string { return stub('modules/gates.ts.stub'); }

	static authSchema(validation: ValidationProvider = 'zod'): string {
		if (validation === 'valibot') {
			return `import { v } from '@beeblock/svelar/validation/valibot';

// ── Input Schemas (DTOs + UI validation) ─────────────────

export const loginSchema = v.object({
  email: v.pipe(v.string(), v.email('Please enter a valid email address')),
  password: v.pipe(v.string(), v.minLength(1, 'Password is required')),
  remember: v.optional(v.boolean(), false),
});

export const registerSchema = v.pipe(
  v.object({
    name: v.pipe(v.string(), v.minLength(2, 'Name must be at least 2 characters'), v.maxLength(100)),
    email: v.pipe(v.string(), v.email('Please enter a valid email address')),
    password: v.pipe(v.string(), v.minLength(8, 'Password must be at least 8 characters')),
    password_confirmation: v.string(),
  }),
  v.forward(
    v.check((data) => data.password === data.password_confirmation, 'Passwords do not match'),
    ['password_confirmation']
  )
);

export const forgotPasswordSchema = v.object({
  email: v.pipe(v.string(), v.email('Please enter a valid email address')),
});

export const resetPasswordSchema = v.pipe(
  v.object({
    token: v.pipe(v.string(), v.minLength(1, 'Reset token is required')),
    email: v.pipe(v.string(), v.email()),
    password: v.pipe(v.string(), v.minLength(8, 'Password must be at least 8 characters')),
    password_confirmation: v.string(),
  }),
  v.forward(
    v.check((data) => data.password === data.password_confirmation, 'Passwords do not match'),
    ['password_confirmation']
  )
);

export const otpRequestSchema = v.object({
  email: v.pipe(v.string(), v.email('Please enter a valid email address')),
});

export const otpVerifySchema = v.object({
  email: v.pipe(v.string(), v.email()),
  code: v.pipe(v.string(), v.regex(/^[0-9]{6}$/, 'Code must be 6 digits')),
});

export const logoutSchema = v.object({});
export const verifyEmailSchema = v.object({
  token: v.pipe(v.string(), v.minLength(1, 'Verification token is required'), v.maxLength(1024)),
  id: v.pipe(v.string(), v.regex(/^[1-9][0-9]*$/, 'A valid user ID is required'), v.maxLength(255)),
});

// ── Inferred Types ───────────────────────────────────────

export type LoginInput = v.InferOutput<typeof loginSchema>;
export type RegisterInput = v.InferOutput<typeof registerSchema>;
export type ForgotPasswordInput = v.InferOutput<typeof forgotPasswordSchema>;
export type ResetPasswordInput = v.InferOutput<typeof resetPasswordSchema>;
export type OtpRequestInput = v.InferOutput<typeof otpRequestSchema>;
export type OtpVerifyInput = v.InferOutput<typeof otpVerifySchema>;
export type LogoutInput = v.InferOutput<typeof logoutSchema>;
export type VerifyEmailInput = v.InferOutput<typeof verifyEmailSchema>;

// ── Response Schemas (Resources + API contracts) ─────────

export const userResponseSchema = v.object({
  id: v.number(),
  name: v.string(),
  email: v.pipe(v.string(), v.email()),
  role: v.string(),
  created_at: v.nullable(v.string()),
});

export type UserResponse = v.InferOutput<typeof userResponseSchema>;
`;
		}

		return `import { z } from '@beeblock/svelar/validation';

// ── Input Schemas (DTOs + UI validation) ─────────────────

export const loginSchema = z.object({
  email: z.string().email('Please enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
  remember: z.boolean().default(false),
});

export const registerSchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters').max(100),
  email: z.string().email('Please enter a valid email address'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  password_confirmation: z.string(),
}).refine((data) => data.password === data.password_confirmation, {
  message: 'Passwords do not match',
  path: ['password_confirmation'],
});

export const forgotPasswordSchema = z.object({
  email: z.string().email('Please enter a valid email address'),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(1, 'Reset token is required'),
  email: z.string().email(),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  password_confirmation: z.string(),
}).refine((data) => data.password === data.password_confirmation, {
  message: 'Passwords do not match',
  path: ['password_confirmation'],
});

export const otpRequestSchema = z.object({
  email: z.string().email('Please enter a valid email address'),
});

export const otpVerifySchema = z.object({
  email: z.string().email(),
  code: z.string().regex(/^[0-9]{6}$/, 'Code must be 6 digits'),
});

export const logoutSchema = z.object({});
export const verifyEmailSchema = z.object({
  token: z.string().min(1, 'Verification token is required').max(1024),
  id: z.string().regex(/^[1-9][0-9]*$/, 'A valid user ID is required').max(255),
});

// ── Inferred Types ───────────────────────────────────────

export type LoginInput = z.infer<typeof loginSchema>;
export type RegisterInput = z.infer<typeof registerSchema>;
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type OtpRequestInput = z.infer<typeof otpRequestSchema>;
export type OtpVerifyInput = z.infer<typeof otpVerifySchema>;
export type LogoutInput = z.infer<typeof logoutSchema>;
export type VerifyEmailInput = z.infer<typeof verifyEmailSchema>;

// ── Response Schemas (Resources + API contracts) ─────────

export const userResponseSchema = z.object({
  id: z.number(),
  name: z.string(),
  email: z.string().email(),
  role: z.string(),
  created_at: z.string().nullable(),
});

export type UserResponse = z.infer<typeof userResponseSchema>;
`;
	}

	static postSchema(validation: ValidationProvider = 'zod'): string {
		if (validation === 'valibot') {
			return `import * as v from 'valibot';

// ── Input Schemas ────────────────────────────────────────

export const createPostSchema = v.object({
  title: v.pipe(v.string(), v.minLength(3, 'Title must be at least 3 characters'), v.maxLength(255)),
  slug: v.optional(v.pipe(v.string(), v.regex(/^[a-z0-9-]+$/, 'Slug must be lowercase alphanumeric with dashes'))),
  body: v.pipe(v.string(), v.minLength(10, 'Body must be at least 10 characters')),
  published: v.optional(v.boolean(), false),
});

export const updatePostSchema = v.object({
  id: v.pipe(v.string(), v.regex(/^[1-9][0-9]*$/, 'A valid post ID is required'), v.maxLength(255)),
  title: v.optional(v.pipe(v.string(), v.minLength(3), v.maxLength(255))),
  slug: v.optional(v.pipe(v.string(), v.regex(/^[a-z0-9-]+$/))),
  body: v.optional(v.pipe(v.string(), v.minLength(10))),
  published: v.optional(v.boolean()),
});

export const deletePostSchema = v.object({
  id: v.pipe(v.string(), v.regex(/^[1-9][0-9]*$/, 'A valid post ID is required'), v.maxLength(255)),
});

// ── Inferred Types ───────────────────────────────────────

export type CreatePostInput = v.InferOutput<typeof createPostSchema>;
export type UpdatePostInput = v.InferOutput<typeof updatePostSchema>;
export type DeletePostInput = v.InferOutput<typeof deletePostSchema>;

// ── Response Schema (Resources + API contracts) ──────────

export const postResponseSchema = v.object({
  id: v.number(),
  title: v.string(),
  slug: v.string(),
  body: v.string(),
  published: v.boolean(),
  user_id: v.number(),
  created_at: v.nullable(v.string()),
  updated_at: v.nullable(v.string()),
});

export type PostResponse = v.InferOutput<typeof postResponseSchema>;
`;
		}

		return `import { z } from '@beeblock/svelar/validation';

// ── Input Schemas ────────────────────────────────────────

export const createPostSchema = z.object({
  title: z.string().min(3, 'Title must be at least 3 characters').max(255),
  slug: z.string().regex(/^[a-z0-9-]+$/, 'Slug must be lowercase alphanumeric with dashes').optional(),
  body: z.string().min(10, 'Body must be at least 10 characters'),
  published: z.boolean().default(false),
});

export const updatePostSchema = z.object({
  id: z.string().regex(/^[1-9][0-9]*$/, 'A valid post ID is required').max(255),
  title: z.string().min(3).max(255).optional(),
  slug: z.string().regex(/^[a-z0-9-]+$/).optional(),
  body: z.string().min(10).optional(),
  published: z.boolean().optional(),
});

export const deletePostSchema = z.object({
  id: z.string().regex(/^[1-9][0-9]*$/, 'A valid post ID is required').max(255),
});

// ── Inferred Types ───────────────────────────────────────

export type CreatePostInput = z.infer<typeof createPostSchema>;
export type UpdatePostInput = z.infer<typeof updatePostSchema>;
export type DeletePostInput = z.infer<typeof deletePostSchema>;

// ── Response Schema (Resources + API contracts) ──────────

export const postResponseSchema = z.object({
  id: z.number(),
  title: z.string(),
  slug: z.string(),
  body: z.string(),
  published: z.boolean(),
  user_id: z.number(),
  created_at: z.string().nullable(),
  updated_at: z.string().nullable(),
});

export type PostResponse = z.infer<typeof postResponseSchema>;
`;
	}

	// ─── Migrations ────────────────────────────────────────────

	static svelarCoreMigrations(): Array<{ path: string; className: string; label: string; content: string }> {
		const migrations = [
			['00000000_000001_create_sessions_table.ts', 'CreateSessionsTable', 'Sessions table'],
			['00000000_000003_create_refresh_tokens_table.ts', 'CreateRefreshTokensTable', 'Refresh tokens table'],
			['00000000_000004_create_password_resets_table.ts', 'CreatePasswordResetsTable', 'Password resets table'],
			['00000000_000005_create_email_verifications_table.ts', 'CreateEmailVerificationsTable', 'Email verifications table'],
			['00000000_000006_create_otp_codes_table.ts', 'CreateOtpCodesTable', 'OTP codes table'],
			['00000000_000007_create_api_keys_table.ts', 'CreateApiKeysTable', 'API keys table'],
			['00000000_000008_create_audit_logs_table.ts', 'CreateAuditLogsTable', 'Audit logs table'],
			['00000000_000009_create_webhooks_table.ts', 'CreateWebhooksTable', 'Webhooks table'],
			['00000000_000010_create_webhook_deliveries_table.ts', 'CreateWebhookDeliveriesTable', 'Webhook deliveries table'],
			['00000000_000011_create_svelar_uploads_table.ts', 'CreateSvelarUploadsTable', 'Uploads table'],
			['00000000_000012_create_email_templates_table.ts', 'CreateEmailTemplatesTable', 'Email templates table'],
			['00000000_000013_create_notifications_table.ts', 'CreateNotificationsTable', 'Notifications table'],
			['00000000_000014_create_teams_table.ts', 'CreateTeamsTable', 'Teams table'],
			['00000000_000015_create_team_members_table.ts', 'CreateTeamMembersTable', 'Team members table'],
			['00000000_000016_create_team_invitations_table.ts', 'CreateTeamInvitationsTable', 'Team invitations table'],
			['00000000_000017_create_feature_flags_table.ts', 'CreateFeatureFlagsTable', 'Feature flags table'],
			['00000000_000018_create_feature_flag_overrides_table.ts', 'CreateFeatureFlagOverridesTable', 'Feature flag overrides table'],
			['00000000_000019_create_permissions_table.ts', 'CreatePermissionsTable', 'Permissions table'],
			['00000000_000020_create_roles_table.ts', 'CreateRolesTable', 'Roles table'],
			['00000000_000021_create_role_has_permissions_table.ts', 'CreateRoleHasPermissionsTable', 'Role permissions table'],
			['00000000_000022_create_model_has_roles_table.ts', 'CreateModelHasRolesTable', 'Model roles table'],
			['00000000_000023_create_model_has_permissions_table.ts', 'CreateModelHasPermissionsTable', 'Model permissions table'],
			['00000000_000024_create_scheduler_locks_table.ts', 'CreateSchedulerLocksTable', 'Scheduler locks table'],
			['00000000_000025_create_scheduled_task_runs_table.ts', 'CreateScheduledTaskRunsTable', 'Scheduled task runs table'],
			['00000000_000026_create_svelar_jobs_table.ts', 'CreateSvelarJobsTable', 'Queue jobs table'],
			['00000000_000027_create_svelar_failed_jobs_table.ts', 'CreateSvelarFailedJobsTable', 'Failed jobs table'],
			['00000000_000028_create_scheduled_task_settings_table.ts', 'CreateScheduledTaskSettingsTable', 'Scheduled task settings table'],
			['00000000_000029_create_webhook_inbox_entries_table.ts', 'CreateWebhookInboxEntriesTable', 'Webhook inbox entries table'],
			['00000000_000030_add_service_account_fields_to_api_keys_table.ts', 'AddServiceAccountFieldsToApiKeysTable', 'API key service account fields'],
			['00000000_000031_create_team_role_has_permissions_table.ts', 'CreateTeamRoleHasPermissionsTable', 'Team role permissions table'],
			['00000000_000032_create_team_model_has_roles_table.ts', 'CreateTeamModelHasRolesTable', 'Team model roles table'],
			['00000000_000033_create_team_model_has_permissions_table.ts', 'CreateTeamModelHasPermissionsTable', 'Team model permissions table'],
			['00000000_000034_scope_webhook_inbox_idempotency.ts', 'ScopeWebhookInboxIdempotency', 'Tenant-scoped incoming webhook idempotency'],
			['00000000_000035_create_svelar_logs_table.ts', 'CreateSvelarLogsTable', 'Shared logs for web, workers and scheduler'],
			['00000000_000036_create_search_outbox_table.ts', 'CreateSearchOutboxTable', 'Durable search synchronization outbox'],
			['00000000_000037_add_webhook_inbox_processing.ts', 'AddWebhookInboxProcessing', 'Webhook inbox processing leases and version ordering'],
			['00000000_000038_add_queue_job_leases.ts', 'AddQueueJobLeases', 'Durable queue job leases and metadata'],
			['00000000_000039_add_failed_queue_replay.ts', 'AddFailedQueueReplay', 'Failed queue replay ownership and receipts'],
			['00000000_000040_create_role_capability_profiles_table.ts', 'CreateRoleCapabilityProfilesTable', 'Platform capability profiles'],
			['00000000_000041_create_team_role_capability_profiles_table.ts', 'CreateTeamRoleCapabilityProfilesTable', 'Team capability profiles'],
			['00000000_000043_create_queue_events_table.ts', 'CreateQueueEventsTable', 'Shared queue event timelines'],
			['00000000_000044_add_scheduler_settings_policy.ts', 'AddSchedulerSettingsPolicy', 'Persistent scheduler settings and missed-run policy'],
			['00000000_000045_add_api_key_rotation_state.ts', 'AddApiKeyRotationState', 'Atomic credential rotation overlap'],
			['00000000_000046_create_background_operations_table.ts', 'CreateBackgroundOperationsTable', 'Durable background operation progress'],
			['00000000_000047_create_scheduler_runtime_table.ts', 'CreateSchedulerRuntimeTable', 'Shared scheduler leases and health'],
			['00000000_000048_create_scheduler_requests_table.ts', 'CreateSchedulerRequestsTable', 'Durable scheduler run-now requests'],
			['00000000_000049_create_deployment_locks_table.ts', 'CreateDeploymentLocksTable', 'Exclusive deployment migration ownership'],
			['00000000_000050_add_log_idempotency.ts', 'AddLogIdempotency', 'Optional cross-process log idempotency'],
		] as const;

		return migrations.map(([file, className, label]) => ({
			path: `src/lib/database/migrations/${file}`,
			className,
			label,
			content: `import { ${className} as Svelar${className} } from '@beeblock/svelar/database';

export default class ${className} extends Svelar${className} {}
`,
		}));
	}

	static createUsersTable(): string { return stub('database/createUsersTable.ts.stub'); }

	static createPostsTable(): string { return stub('database/createPostsTable.ts.stub'); }

	static addRoleToUsers(): string { return stub('app/addRoleToUsers.ts.stub'); }

	// ─── Seeders ───────────────────────────────────────────────

	static databaseSeeder({ demo = false } = {}): string {
		// Updates can add a missing DatabaseSeeder without the new app's companion files.
		if (!demo) return this.catalogSeeder('DatabaseSeeder');
		return `import { Seeder } from '@beeblock/svelar/database';
import { CatalogSeeder } from '$lib/database/seeders/CatalogSeeder.js';
import { DemoSeeder } from '$lib/database/seeders/DemoSeeder.js';

export class DatabaseSeeder extends Seeder {
  async run(): Promise<void> {
    await this.call(DemoSeeder.enabled() ? DemoSeeder : CatalogSeeder);
  }
}
`;
	}

	static catalogSeeder(name: 'CatalogSeeder' | 'DatabaseSeeder' = 'CatalogSeeder'): string {
		return `import { Seeder } from '@beeblock/svelar/database';
import { Permissions } from '@beeblock/svelar/permissions';
import { CapabilitySeeder } from '$lib/database/seeders/CapabilitySeeder.js';

export class ${name} extends Seeder {
  async run(): Promise<void> {
    await this.call(CapabilitySeeder);

    for (const permission of [
      { name: 'manage-users', description: 'Create, edit, delete users' },
      { name: 'manage-roles', description: 'Assign and manage roles' },
      { name: 'manage-posts', description: 'Edit or delete any post' },
      { name: 'create-posts', description: 'Create new posts' },
      { name: 'view-dashboard', description: 'Access the dashboard' },
      { name: 'view-admin', description: 'Access admin panel' },
    ]) {
      if (!await Permissions.findPermission(permission.name)) await Permissions.createPermission(permission);
    }

    // Catalog only: existing grants and provisioning decisions belong to the operator.
    for (const role of [
      { name: 'admin', description: 'Full access to everything' },
      { name: 'editor', description: 'Can manage posts' },
      { name: 'user', description: 'Regular user' },
    ]) {
      if (!await Permissions.findRole(role.name)) await Permissions.createRole(role);
    }
  }
}
`;
	}

	static demoSeeder(): string { return stub('database/demoSeeder.ts.stub'); }

	// ─── Auth Pages ────────────────────────────────────────────

	static loginPageServer(): string { return stub('routes/loginPageServer.ts.stub'); }

	static loginPageSvelte(): string { return stub('components/loginPageSvelte.svelte.stub'); }

static registerPageServer(): string { return stub('routes/registerPageServer.ts.stub'); }

	static registerPageSvelte(): string { return stub('components/registerPageSvelte.svelte.stub'); }

	static logoutPageServer(): string { return stub('routes/logoutPageServer.ts.stub'); }

	// ─── Forgot Password ────────────────────────────────────────

	static forgotPasswordPageServer(): string { return stub('routes/forgotPasswordPageServer.ts.stub'); }

	static forgotPasswordPageSvelte(): string { return stub('components/forgotPasswordPageSvelte.svelte.stub'); }

	// ─── Reset Password ────────────────────────────────────────

static resetPasswordPageServer(): string { return stub('routes/resetPasswordPageServer.ts.stub'); }

	static resetPasswordPageSvelte(): string { return stub('components/resetPasswordPageSvelte.svelte.stub'); }

	// ─── OTP Login ─────────────────────────────────────────────

static otpLoginPageServer(): string { return stub('routes/otpLoginPageServer.ts.stub'); }

	static otpLoginPageSvelte(): string { return stub('components/otpLoginPageSvelte.svelte.stub'); }

	// ─── Verify Email ──────────────────────────────────────────

	static verifyEmailPageServer(): string { return stub('routes/verifyEmailPageServer.ts.stub'); }

	static verifyEmailPageSvelte(): string { return stub('components/verifyEmailPageSvelte.svelte.stub'); }
	static apiKeySchema(validation: ValidationProvider = 'zod'): string {
		if (validation === 'valibot') {
			return "import * as v from 'valibot';\n\nexport const createApiKeySchema = v.object({\n  name: v.pipe(v.string(), v.trim(), v.minLength(2, 'Key name must be at least 2 characters'), v.maxLength(120)),\n  permissions: v.pipe(v.string(), v.trim(), v.minLength(1, 'At least one permission is required')),\n});\n\nexport const revokeApiKeySchema = v.object({\n  keyId: v.pipe(v.string(), v.trim(), v.minLength(1, 'Key is required')),\n});\n\nexport type CreateApiKeyInput = v.InferOutput<typeof createApiKeySchema>;\nexport type RevokeApiKeyInput = v.InferOutput<typeof revokeApiKeySchema>;\n";
		}

		return "import { z } from '@beeblock/svelar/validation';\n\nexport const createApiKeySchema = z.object({\n  name: z.string().trim().min(2, 'Key name must be at least 2 characters').max(120),\n  permissions: z.string().trim().min(1, 'At least one permission is required'),\n});\n\nexport const revokeApiKeySchema = z.object({\n  keyId: z.string().trim().min(1, 'Key is required'),\n});\n\nexport type CreateApiKeyInput = z.infer<typeof createApiKeySchema>;\nexport type RevokeApiKeyInput = z.infer<typeof revokeApiKeySchema>;\n";
	}

	static apiKeyDtos(): string { return stub('routes/apiKeyDtos.ts.stub'); }

	static apiKeyRequests(): string { return stub('routes/apiKeyRequests.ts.stub'); }

	static apiKeyActions(): string { return stub('routes/apiKeyActions.ts.stub'); }

	static teamSchema(validation: ValidationProvider = 'zod'): string {
		if (validation === 'valibot') {
			return "import * as v from 'valibot';\n\nexport const inviteTeamMemberSchema = v.object({\n  teamId: v.pipe(v.string(), v.trim(), v.minLength(1, 'Team is required')),\n  email: v.pipe(v.string(), v.trim(), v.email('Enter a valid email address')),\n  role: v.optional(v.picklist(['member', 'admin']), 'member'),\n});\n\nexport const updateTeamSchema = v.object({\n  teamId: v.pipe(v.string(), v.trim(), v.minLength(1, 'Team is required')),\n  name: v.pipe(v.string(), v.trim(), v.minLength(2, 'Team name must be at least 2 characters'), v.maxLength(120)),\n});\n\nexport const updateTeamMemberRoleSchema = v.object({\n  teamId: v.pipe(v.string(), v.trim(), v.minLength(1, 'Team is required')),\n  userId: v.pipe(v.string(), v.trim(), v.minLength(1, 'User is required')),\n  role: v.picklist(['member', 'admin']),\n});\n\nexport const removeTeamMemberSchema = v.object({\n  teamId: v.pipe(v.string(), v.trim(), v.minLength(1, 'Team is required')),\n  userId: v.pipe(v.string(), v.trim(), v.minLength(1, 'User is required')),\n});\n\nexport const cancelTeamInvitationSchema = v.object({\n  invitationId: v.pipe(v.string(), v.trim(), v.minLength(1, 'Invitation is required')),\n});\n\nexport type InviteTeamMemberInput = v.InferOutput<typeof inviteTeamMemberSchema>;\nexport type UpdateTeamInput = v.InferOutput<typeof updateTeamSchema>;\nexport type UpdateTeamMemberRoleInput = v.InferOutput<typeof updateTeamMemberRoleSchema>;\nexport type RemoveTeamMemberInput = v.InferOutput<typeof removeTeamMemberSchema>;\nexport type CancelTeamInvitationInput = v.InferOutput<typeof cancelTeamInvitationSchema>;\n";
		}

		return "import { z } from '@beeblock/svelar/validation';\n\nexport const inviteTeamMemberSchema = z.object({\n  teamId: z.string().trim().min(1, 'Team is required'),\n  email: z.string().trim().email('Enter a valid email address'),\n  role: z.enum(['member', 'admin']).default('member'),\n});\n\nexport const updateTeamSchema = z.object({\n  teamId: z.string().trim().min(1, 'Team is required'),\n  name: z.string().trim().min(2, 'Team name must be at least 2 characters').max(120),\n});\n\nexport const updateTeamMemberRoleSchema = z.object({\n  teamId: z.string().trim().min(1, 'Team is required'),\n  userId: z.string().trim().min(1, 'User is required'),\n  role: z.enum(['member', 'admin']),\n});\n\nexport const removeTeamMemberSchema = z.object({\n  teamId: z.string().trim().min(1, 'Team is required'),\n  userId: z.string().trim().min(1, 'User is required'),\n});\n\nexport const cancelTeamInvitationSchema = z.object({\n  invitationId: z.string().trim().min(1, 'Invitation is required'),\n});\n\nexport type InviteTeamMemberInput = z.infer<typeof inviteTeamMemberSchema>;\nexport type UpdateTeamInput = z.infer<typeof updateTeamSchema>;\nexport type UpdateTeamMemberRoleInput = z.infer<typeof updateTeamMemberRoleSchema>;\nexport type RemoveTeamMemberInput = z.infer<typeof removeTeamMemberSchema>;\nexport type CancelTeamInvitationInput = z.infer<typeof cancelTeamInvitationSchema>;\n";
	}

	static teamDtos(): string { return stub('modules/teamDtos.ts.stub'); }

	static teamRequests(): string { return stub('modules/teamRequests.ts.stub'); }

	static teamActions(): string { return stub('modules/teamActions.ts.stub'); }


	// ─── Dashboard Pages ──────────────────────────────────────

	static dashboardLayoutServer(): string { return stub('routes/dashboardLayoutServer.ts.stub'); }

	static dashboardLayoutSvelte(): string { return stub('components/dashboardLayoutSvelte.svelte.stub'); }

	static dashboardPageServer(): string { return stub('routes/dashboardPageServer.ts.stub'); }

	static dashboardPageSvelte(): string { return stub('components/dashboardPageSvelte.svelte.stub'); }

	static apiKeysPageServer(): string { return stub('routes/apiKeysPageServer.ts.stub'); }


	static apiKeysPageSvelte(): string { return stub('components/apiKeysPageSvelte.svelte.stub'); }


	static teamPageServer(): string { return stub('routes/teamPageServer.ts.stub'); }


	static teamPageSvelte(): string { return stub('components/teamPageSvelte.svelte.stub'); }


	// ─── Admin Pages ──────────────────────────────────────────

	static adminLayoutServer(): string { return stub('routes/adminLayoutServer.ts.stub'); }

	static adminLayoutSvelte(): string { return stub('components/adminLayoutSvelte.svelte.stub'); }

	static adminPageServer(): string { return stub('routes/adminPageServer.ts.stub'); }


	static adminPageSvelte(): string { return stub('components/adminPageSvelte.svelte.stub'); }


	// ─── API Routes ───────────────────────────────────────────

	static apiHealth(): string { return stub('routes/apiHealth.ts.stub'); }

	static apiReadiness(): string { return stub('routes/apiReadiness.ts.stub'); }

	static apiTraffic(): string { return stub('routes/apiTraffic.ts.stub'); }

	static apiOperations(single = false): string {
		return `// svelar:public - personal operations retain authentication, actor/tenant ownership and CSRF.
import { OperationsController } from '@beeblock/svelar/operations';
const controller = new OperationsController();
export const GET = controller.handle('${single ? 'show' : 'index'}');
`;
	}

	static apiOperationCancel(): string { return stub('routes/apiOperationCancel.ts.stub'); }

	static authFrame(): string { return stub('components/authFrame.svelte.stub'); }

	static operationsWidget(): string { return stub('components/operationsWidget.svelte.stub'); }

	static apiAuthRegister(): string { return stub('routes/apiAuthRegister.ts.stub'); }

	static apiAuthLogin(): string { return stub('routes/apiAuthLogin.ts.stub'); }

	static apiAuthLogout(): string { return stub('routes/apiAuthLogout.ts.stub'); }

	static apiAuthMe(): string { return stub('routes/apiAuthMe.ts.stub'); }

	static apiAuthForgotPassword(): string { return stub('routes/apiAuthForgotPassword.ts.stub'); }

	static apiAuthResetPassword(): string { return stub('routes/apiAuthResetPassword.ts.stub'); }

	static apiAuthOtpSend(): string { return stub('routes/apiAuthOtpSend.ts.stub'); }

	static apiAuthOtpVerify(): string { return stub('routes/apiAuthOtpVerify.ts.stub'); }

	static apiAuthVerifyEmail(): string { return stub('routes/apiAuthVerifyEmail.ts.stub'); }

	static apiPosts(): string { return stub('routes/apiPosts.ts.stub'); }

	static apiPostsSingle(): string { return stub('routes/apiPostsSingle.ts.stub'); }

	static apiPostsMine(): string { return stub('routes/apiPostsMine.ts.stub'); }

	static apiBroadcasting(): string { return stub('routes/apiBroadcasting.ts.stub'); }

	static apiIncomingWebhooks(): string { return stub('routes/apiIncomingWebhooks.ts.stub'); }

	static apiPusherAuth(): string { return stub('routes/apiPusherAuth.ts.stub'); }

	static apiSessionActivity(): string { return stub('routes/apiSessionActivity.ts.stub'); }

	static apiInternalBroadcast(): string { return stub('routes/apiInternalBroadcast.ts.stub'); }

	static apiAdminUsers(): string { return stub('routes/apiAdminUsers.ts.stub'); }

	static apiAdminRoles(): string { return stub('routes/apiAdminRoles.ts.stub'); }

	static apiAdminPermissions(): string { return stub('routes/apiAdminPermissions.ts.stub'); }

	static apiAdminRolePermissions(): string { return stub('routes/apiAdminRolePermissions.ts.stub'); }

	static apiAdminUserRoles(): string { return stub('routes/apiAdminUserRoles.ts.stub'); }

	static apiAdminUserPermissions(): string { return stub('routes/apiAdminUserPermissions.ts.stub'); }

	static apiAdminExport(): string { return stub('routes/apiAdminExport.ts.stub'); }

	// ─── Admin Dashboard API Routes ──────────────────────────










	// ─── Jobs ─────────────────────────────────────────────────

	static backgroundWorkRepository(): string { return stub('modules/backgroundWorkRepository.ts.stub'); }

	static sendWelcomeEmail(): string { return stub('app/sendWelcomeEmail.ts.stub'); }

	static dailyDigestJob(): string { return stub('background/dailyDigestJob.ts.stub'); }

	static exportDataJob(): string { return stub('background/exportDataJob.ts.stub'); }

	// ─── Scheduled Tasks ──────────────────────────────────────

static cleanupExpiredTokens(): string { return stub('background/cleanupExpiredTokens.ts.stub'); }

	static schedulerIndex(): string { return stub('background/schedulerIndex.ts.stub'); }

static cleanExpiredSessions(): string { return stub('app/cleanExpiredSessions.ts.stub'); }

	static dailyDigestEmail(): string { return stub('background/dailyDigestEmail.ts.stub'); }

	static pruneAuditLogs(): string { return stub('background/pruneAuditLogs.ts.stub'); }

	static pruneLogs(): string { return stub('background/pruneLogs.ts.stub'); }

	static queueHealthCheck(): string { return stub('background/queueHealthCheck.ts.stub'); }

	// ─── Layout & Other ───────────────────────────────────────

	static rootLayoutSvelte(name: string): string {
		return `<script lang="ts">
  import '../app.css';
  import { Button, Toaster, toast, Seo, SessionWarning } from '@beeblock/svelar/ui';
  import { getCsrfToken, registerToast } from '@beeblock/svelar/http';
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import OperationsWidget from '$lib/shared/components/OperationsWidget.svelte';
  import AuthFrame from '$lib/shared/components/AuthFrame.svelte';
  import { authPageHref } from '$lib/shared/components/auth-links.js';

  // Wire apiFetch error handling to the toast UI
  registerToast((variant: string, title: string, opts?: any) => {
    const fn = (toast as any)[variant] ?? toast;
    fn(title, opts);
  });

  let { data, children } = $props();
  const operational = $derived(page.url.pathname === '/admin' || page.url.pathname.startsWith('/admin/dashboard'));
  const authentication = $derived(['/login', '/register', '/forgot-password', '/reset-password', '/otp-login', '/verify-email'].includes(page.url.pathname) || page.url.pathname.startsWith('/invitations/'));
  const signInUrl = $derived(authPageHref('/login', authentication ? data.redirectTo : page.url.pathname + page.url.search, { reason: 'session-expired' }));
  const year = new Date().getFullYear();

  onMount(() => {
    const syncCsrfToken = (event: SubmitEvent) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;
      if ((form.method || 'GET').toUpperCase() !== 'POST') return;

      const token = getCsrfToken();
      if (!token) return;

      let field = form.querySelector<HTMLInputElement>('input[name="_csrf"]');
      if (!field) {
        field = document.createElement('input');
        field.type = 'hidden';
        field.name = '_csrf';
        form.prepend(field);
      }
      field.value = token;
    };

    document.addEventListener('submit', syncCsrfToken, true);
    return () => document.removeEventListener('submit', syncCsrfToken, true);
  });
</script>

<!-- Site-wide SEO defaults — override per page with another <Seo> -->
<Seo
  title="${name}"
  description="${name} — built with Svelar, the Laravel of SvelteKit."
  ogSiteName="${name}"
  ogType="website"
/>

<svelte:head>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="anonymous" />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet" />
</svelte:head>

{#if operational}
  {@render children()}
{:else if authentication}
  <AuthFrame presentation={data.authPresentation} showProviders={page.url.pathname === '/login'}>{@render children()}</AuthFrame>
{:else}
<div class="flex flex-col min-h-screen bg-background text-foreground">
  <nav class="border-b border-border bg-card shadow-sm sticky top-0 z-50">
    <div class="px-4 sm:px-6 lg:px-8 py-4 flex flex-wrap gap-3 justify-between items-center">
      <div class="flex flex-wrap items-center gap-x-6 gap-y-2 min-w-0 max-w-full">
        <a href="/" class="flex items-center gap-2 min-w-0 max-w-full">
          <div class="w-8 h-8 shrink-0 bg-brand rounded-md flex items-center justify-center">
            <span class="text-white font-bold text-sm">&lt;/&gt;</span>
          </div>
          <span class="min-w-0 font-bold text-lg [overflow-wrap:anywhere]">${name}</span>
        </a>
        {#if data.user}
          <a href="/dashboard" class="text-muted-foreground hover:text-foreground text-sm font-medium">Dashboard</a>
          {#if data.canOperate}
            <a href="/admin" class="text-muted-foreground hover:text-foreground text-sm font-medium">Admin</a>
          {/if}
        {/if}
      </div>

      <div class="flex flex-wrap items-center gap-3 min-w-0 max-w-full">
        {#if data.user}
          <OperationsWidget />
          <span class="text-sm text-muted-foreground hidden sm:inline max-w-48 truncate">{data.user.name}</span>
          <form method="POST" action="/logout">
            <Button type="submit" variant="ghost" size="sm">Logout</Button>
          </form>
        {:else}
          <a href="/login"><Button variant="outline" size="sm">Login</Button></a>
          <a href="/register" class="hidden sm:inline"><Button size="sm">Register</Button></a>
        {/if}
      </div>
    </div>
  </nav>

  <main class="flex-1 px-4 sm:px-6 lg:px-8 py-8">
    {@render children()}
  </main>

  <footer class="border-t border-border bg-card py-8 text-center text-sm text-muted-foreground">
    <p>&copy; {year} ${name}. All rights reserved.</p>
  </footer>
</div>
{/if}

<Toaster position="bottom-right" />
{#if data.user && data.sessionActivity}
  <SessionWarning statusUrl="/api/auth/session" renewUrl="/api/auth/session" initial={data.sessionActivity} {signInUrl} />
{/if}

<style>
  :global(body) {
    margin: 0;
    padding: 0;
    font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  }
</style>
`;
	}

	static rootLayoutServer(): string { return stub('routes/rootLayoutServer.ts.stub'); }

	static authLinkHelper(): string { return stub('modules/authLinkHelper.ts.stub'); }

	static errorSvelte(): string { return stub('components/errorSvelte.svelte.stub'); }

	static userRegisteredEvent(): string { return stub('modules/userRegisteredEvent.ts.stub'); }

	static sendWelcomeEmailListener(): string { return stub('background/sendWelcomeEmailListener.ts.stub'); }

	static welcomeNotification(): string { return stub('background/welcomeNotification.ts.stub'); }

	static eventServiceProvider(): string { return stub('modules/eventServiceProvider.ts.stub'); }

	static homePage(name: string): string {
		return `<script lang="ts">
  import { Button, Card, Badge, Separator, Seo } from '@beeblock/svelar/ui';
</script>

<Seo
  title="${name} — Powered by Svelar"
  description="Welcome to ${name}. A modern SaaS application built with Svelar and SvelteKit."
/>

<div class="min-h-screen flex flex-col items-center justify-center px-4">
  <div class="text-center max-w-lg">
    <div class="w-16 h-16 bg-brand rounded-2xl flex items-center justify-center mx-auto mb-6">
      <span class="text-white font-bold text-2xl">&lt;/&gt;</span>
    </div>

    <Badge variant="outline" class="mb-4">Svelar + SvelteKit</Badge>

    <h1 class="text-4xl font-extrabold mb-4">
      Welcome to <span class="text-brand">${name}</span>
    </h1>

    <p class="text-muted-foreground mb-8 leading-relaxed">
      Your new Svelar project is ready. Edit
      <code class="bg-muted px-1.5 py-0.5 rounded text-sm text-brand">src/routes/+page.svelte</code>
      to get started.
    </p>

    <div class="flex items-center justify-center gap-3">
      <a href="/register"><Button>Get Started</Button></a>
      <a href="/login"><Button variant="outline">Sign In</Button></a>
    </div>
  </div>

  <Separator class="my-12 max-w-sm w-full" />

  <div class="grid grid-cols-1 sm:grid-cols-3 gap-4 max-w-2xl w-full">
    <Card class="p-5 text-center">
      <h3 class="font-semibold mb-1">ORM</h3>
      <p class="text-sm text-muted-foreground">Eloquent-style models with Drizzle</p>
    </Card>
    <Card class="p-5 text-center">
      <h3 class="font-semibold mb-1">Auth</h3>
      <p class="text-sm text-muted-foreground">Sessions, JWT, API tokens</p>
    </Card>
    <Card class="p-5 text-center">
      <h3 class="font-semibold mb-1">Middleware</h3>
      <p class="text-sm text-muted-foreground">CORS, CSRF, rate limiting</p>
    </Card>
  </div>
</div>
`;
	}

	// ─── Testing ──────────────────────────────────────────────────

	static vitestConfig(): string { return stub('app/vitestConfig.ts.stub'); }

	static playwrightConfig(): string { return stub('app/playwrightConfig.ts.stub'); }

	static exampleUnitTest(): string { return stub('tests/exampleUnitTest.ts.stub'); }

	static exampleFeatureTest(): string { return stub('tests/exampleFeatureTest.ts.stub'); }

	static scaffoldUserFactory(): string { return stub('database/scaffoldUserFactory.ts.stub'); }

	static exampleE2ETest(): string { return stub('tests/exampleE2ETest.ts.stub'); }

	static invitationWorkflowFiles(provider: ValidationProvider = 'zod'): Array<{ path: string; content: string }> {
		const t = NewCommandTemplates;
		const artifacts: Array<[string, string]> = [
			['Invitation', t.invitationModel()], ['InvitationRepository', t.invitationRepository()],
			['InvitationDto', t.invitationDto()], ['InvitationRequest', t.invitationRequest()],
			['InvitationResource', t.invitationResource()], ['InvitationService', t.invitationService()],
			['AcceptInvitationAction', t.invitationAction('accept')], ['DeclineInvitationAction', t.invitationAction('decline')],
			['InvitationController', t.invitationController()], ['invitation.schema', t.invitationSchema(provider)],
		];
		return [
			...artifacts.map(([name, content]) => ({ path: `src/lib/modules/team/${name}.ts`, content })),
			{ path: 'src/routes/invitations/[token]/+page.server.ts', content: t.invitationPageServer() },
			{ path: 'src/routes/invitations/[token]/+page.svelte', content: t.invitationPageSvelte() },
			{ path: 'src/routes/api/invitations/[token]/+server.ts', content: t.invitationApiRoute('preview') },
			{ path: 'src/routes/api/invitations/[token]/accept/+server.ts', content: t.invitationApiRoute('accept') },
			{ path: 'src/routes/api/invitations/[token]/decline/+server.ts', content: t.invitationApiRoute('decline') },
		];
	}

	static invitationSchema(provider: ValidationProvider = 'zod'): string {
		return provider === 'valibot' ? `import * as v from 'valibot';
export const invitationSchema = v.object({ token: v.pipe(v.string(), v.uuid('Invalid invitation link')) });
export type InvitationInput = v.InferOutput<typeof invitationSchema>;
` : `import { z } from '@beeblock/svelar/validation';
export const invitationSchema = z.object({ token: z.string().uuid('Invalid invitation link') });
export type InvitationInput = z.output<typeof invitationSchema>;
`;
	}

	static invitationModel(): string { return stub('modules/invitationModel.ts.stub'); }

	static invitationRepository(): string { return stub('modules/invitationRepository.ts.stub'); }

	static invitationDto(): string { return stub('modules/invitationDto.ts.stub'); }

	static invitationRequest(): string { return stub('modules/invitationRequest.ts.stub'); }

	static invitationResource(): string { return stub('modules/invitationResource.ts.stub'); }

	static invitationService(): string { return stub('modules/invitationService.ts.stub'); }

	static invitationAction(decision: 'accept' | 'decline'): string {
		const name = decision === 'accept' ? 'AcceptInvitationAction' : 'DeclineInvitationAction';
		return `import { Action } from '@beeblock/svelar/actions';
import { InvitationService } from '$lib/modules/team/InvitationService.js';
import type { InvitationActor } from '$lib/modules/team/InvitationRepository.js';
import type { InvitationDto } from '$lib/modules/team/InvitationDto.js';

export class ${name} extends Action<InvitationDto, Awaited<ReturnType<InvitationService['${decision}']>>> {
  constructor(actor: InvitationActor, private readonly service = new InvitationService(actor)) { super(); }
  async execute(dto: InvitationDto) { return this.service.${decision}(dto); }
}
`;
	}

	static acceptInvitationAction(): string { return NewCommandTemplates.invitationAction('accept'); }
	static declineInvitationAction(): string { return NewCommandTemplates.invitationAction('decline'); }

	static invitationController(): string { return stub('modules/invitationController.ts.stub'); }

	static invitationPageServer(): string { return stub('routes/invitationPageServer.ts.stub'); }

	static invitationApiRoute(operation: 'preview' | 'accept' | 'decline' = 'preview'): string {
		return `// svelar:public - recipient-bound invitation flow retains authentication, validation and CSRF.
import { InvitationController } from '$lib/modules/team/InvitationController.js';
const controller = new InvitationController();
export const ${operation === 'preview' ? 'GET' : 'POST'} = controller.handle('${operation}');
`;
	}

	static invitationPageSvelte(): string { return stub('components/invitationPageSvelte.svelte.stub'); }
}
