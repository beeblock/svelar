/**
 * Svelar CLI — `new` command
 *
 * Scaffolds a complete SvelteKit + Svelar SaaS project with auth,
 * dashboard, admin panel, jobs, tasks, and 90+ API endpoints.
 * Usage: npx svelar new my-app
 *        npx svelar new my-app --flat
 */

import { Command } from '../Command.js';
import { NewCommandTemplates as T, type ValidationProvider } from './NewCommandTemplates.js';
import { MakeDashboardCommand } from './MakeDashboardCommand.js';
import { UiPatternTemplates } from './UiPatternTemplates.js';
import { CapabilityScaffold } from '../CapabilityScaffold.js';
import { scaffoldOptions } from '../ScaffoldOptions.js';
import { includesStarterFile, renderStarter, starterFile, starterConfig } from '../StarterModules.js';
import { MakeDockerCommand } from './MakeDockerCommand.js';

async function chooseValidationProvider(raw: unknown): Promise<ValidationProvider> {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';

  if (value === 'zod' || value === 'valibot') {
    return value;
  }

  if (value) {
    throw new Error('Invalid validation library. Use --validation=zod or --validation=valibot.');
  }

  if (!process.stdin.isTTY || process.env.CI) {
    return 'zod';
  }

  const { createInterface } = await import('node:readline');
  const rl = createInterface({ input: process.stdin, output: process.stdout });

  const answer = await new Promise<string>((resolve) => {
    rl.question('  Validation library? [Zod/Valibot] (zod) ', (input) => {
      rl.close();
      resolve(input.trim().toLowerCase());
    });
  });

  if (answer === 'valibot' || answer === 'v') return 'valibot';
  if (!answer || answer === 'zod' || answer === 'z') return 'zod';

  throw new Error('Invalid validation library. Use "zod" or "valibot".');
}

export class NewCommand extends Command {
  name = 'new';
  description = 'Create a new SvelteKit project with Svelar pre-configured';
  arguments = ['name'];

  flags = [
    { name: 'no-install', alias: 'n', description: 'Skip npm install', type: 'boolean' as const, default: false },
    { name: 'flat', description: 'Use flat folder structure instead of DDD modules', type: 'boolean' as const },
    { name: 'db', description: 'Default database: sqlite, postgres or mysql', type: 'string' as const },
    { name: 'features', description: 'Optional drivers: all, none or search,storage,pdf,queue', type: 'string' as const },
    { name: 'modules', description: 'Starter: all, none or auth with optional teams,permissions', type: 'string' as const },
    { name: 'docker', description: 'Generate Docker files for the selected services', type: 'boolean' as const },
    { name: 'interactive', description: 'Prompt for project options', type: 'boolean' as const },
    { name: 'validation', alias: 'v', description: 'Validation library: zod or valibot', type: 'string' as const, default: '' },
  ];

  async handle(args: string[], flags: Record<string, any>): Promise<void> {
    const { basename, join, resolve } = await import('node:path');
    const { existsSync, mkdirSync, writeFileSync } = await import('node:fs');
    const { execSync } = await import('node:child_process');

    const projectName = args[0];
    if (!projectName) {
      throw new Error('Please provide a project name: npx svelar new my-app');
    }

    const projectDir = resolve(process.cwd(), projectName);
    const projectLabel = basename(projectDir);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(projectLabel)) throw new Error('The app folder name must contain only letters, digits, dots, underscores or hyphens.');

    if (existsSync(projectDir)) {
      throw new Error(`Directory "${projectName}" already exists.`);
    }

    const { flat, db, selected, docker, modules } = await scaffoldOptions(flags);
    const validationProvider = await chooseValidationProvider(flags.validation);
    const structureLabel = flat ? 'flat' : 'DDD modular';

    this.log('');
    this.log(`  \x1b[1m\x1b[38;5;208m</>  Svelar\x1b[0m  — Creating new project (${structureLabel}, ${validationProvider})\n`);

    // Helper to write a file, creating parent dirs as needed.
    // Templates always use DDD paths internally. When --flat is set,
    // both the file path and import paths are transformed automatically.
    const write = (dddPath: string, content: string) => {
      if (!includesStarterFile(dddPath, modules)) return;
      const source = renderStarter(dddPath, content, modules);
      const validationContent = T.applyValidationProvider(T.reviewedAccess(dddPath, source), validationProvider, dddPath);
      const { path: relativePath, content: transformedContent } = transformScaffoldFile(dddPath, validationContent, flat);
      const fullPath = join(projectDir, relativePath);
      mkdirSync(join(fullPath, '..'), { recursive: true });
      writeFileSync(fullPath, transformedContent);
    };

    // ── 1. Create directory structure ─────────────────────
    this.info('Creating project structure...');
    const dirs = flat ? [
      '', 'src', 'src/lib',
      'src/lib/models', 'src/lib/services', 'src/lib/controllers',
      'src/lib/repositories', 'src/lib/dtos', 'src/lib/actions',
      'src/lib/resources', 'src/lib/events', 'src/lib/listeners',
      'src/lib/notifications', 'src/lib/schemas',
      'src/lib/jobs', 'src/lib/scheduler', 'src/lib/middleware',
      'src/lib/components', 'src/lib/components/ui', 'src/lib/hooks',
      'src/lib/stores', 'src/lib/plugins',
      'src/lib/channels', 'src/lib/commands', 'src/lib/providers',
      'src/lib/database/migrations', 'src/lib/database/seeders',
      'src/routes', 'src/routes/api', 'scripts',
      'static', 'storage/logs', 'storage/cache', 'storage/uploads', 'storage/sessions',
      'tests/unit', 'tests/feature', 'tests/e2e', 'src/lib/factories',
    ] : [
      '', 'src', 'src/lib',
      ...['auth', 'posts', 'admin', 'api-keys', 'team'].filter(mod => includesStarterFile(`src/lib/modules/${mod}/`, modules)).flatMap((mod) => [
        `src/lib/modules/${mod}/contracts/schemas`,
        `src/lib/modules/${mod}/domain/events`,
        `src/lib/modules/${mod}/domain/models`,
        `src/lib/modules/${mod}/domain/observers`,
        `src/lib/modules/${mod}/domain/policies`,
        `src/lib/modules/${mod}/application/actions`,
        `src/lib/modules/${mod}/application/dto`,
        `src/lib/modules/${mod}/application/listeners`,
        `src/lib/modules/${mod}/application/notifications`,
        `src/lib/modules/${mod}/application/services`,
        `src/lib/modules/${mod}/infrastructure/repositories`,
        `src/lib/modules/${mod}/interface/http/controllers`,
        `src/lib/modules/${mod}/interface/http/requests`,
        `src/lib/modules/${mod}/interface/http/resources`,
      ]),
      'src/lib/shared/jobs', 'src/lib/shared/scheduler', 'src/lib/shared/middleware',
      'src/lib/shared/components', 'src/lib/components/ui', 'src/lib/hooks',
      'src/lib/shared/stores', 'src/lib/shared/plugins',
      'src/lib/shared/channels', 'src/lib/shared/commands', 'src/lib/shared/providers',
      'src/lib/database/migrations', 'src/lib/database/seeders',
      'src/routes', 'src/routes/api', 'scripts',
      'static', 'storage/logs', 'storage/cache', 'storage/uploads', 'storage/sessions',
      'tests/unit', 'tests/feature', 'tests/e2e', 'src/lib/factories',
    ];
    for (const dir of dirs) {
      mkdirSync(join(projectDir, dir), { recursive: true });
    }

    // ── 2. Config files ───────────────────────────────────
    this.info('Writing config files...');

    // Read our own version so scaffolded projects depend on the correct release
    const { createRequire } = await import('node:module');
    const ownPkgPath = createRequire(import.meta.url).resolve('@beeblock/svelar/package.json');
    const ownPkg = JSON.parse((await import('node:fs')).readFileSync(ownPkgPath, 'utf-8'));
    if (typeof ownPkg.version !== 'string' || !ownPkg.version.trim()) {
      throw new Error('Cannot scaffold an app without the installed Svelar package version.');
    }
    const svelarVersion = ownPkg.version;

    write('package.json', T.packageJson(projectLabel.toLowerCase(), svelarVersion, validationProvider, selected));
    write('vite.config.ts', T.viteConfig());
    write('tsconfig.json', T.tsConfig());
    write('src/app.html', T.appHtml());
    write('static/favicon.svg', T.faviconSvg());
    write('src/app.css', T.appCss());
    write('src/app.ts', T.appTs());
    write('src/svelar.d.ts', T.appDts());
    write('src/hooks.server.ts', T.hooksServerTs());
    const example = T.envExample().replace('DB_DRIVER=sqlite', 'DB_DRIVER=' + db);
    write('.env.example', example);
    write('scripts/svelar-dev-runtime.mjs', T.svelarDevRuntimeScript());

    // Generate .env with unique secrets so the app works immediately
    const { randomBytes } = await import('node:crypto');
    const appKey = randomBytes(32).toString('hex');
    const internalSecret = randomBytes(16).toString('hex');
    const envContent = example
      .replace('# APP_ENV=production', 'APP_ENV=local')
      .replace('APP_KEY=change-me-to-a-random-string', `APP_KEY=${appKey}`)
      .replace('INTERNAL_SECRET=change-me-to-a-random-string', `INTERNAL_SECRET=${internalSecret}`);
    write('.env', envContent);

    write('.gitignore', T.gitignore());
    write('AGENTS.md', T.agentsMd());
    write('CLAUDE.md', T.claudeMd());
    write('.codex/skills/svelar-specialist/SKILL.md', T.codexSvelarSkill());
    write('.claude/skills/svelar-specialist/SKILL.md', T.claudeSvelarSkill());
    write('svelar.database.json', JSON.stringify({ ...JSON.parse(T.svelarDatabaseJson()), default: db }, null, 2) + '\n');
    write('svelar.validation.json', T.validationConfig(validationProvider));
    write(starterFile, starterConfig(modules, flat));
    if (!modules.auth) {
      if (!flat) write('src/lib/modules/.gitkeep', '');
      write('src/lib/shared/repositories/ReadinessRepository.ts', T.readinessRepository());
    }
    write('components.json', T.componentsJson());
    write('src/lib/utils.ts', T.utilsCn());

    // .gitkeep files in storage directories
    for (const dir of ['storage/logs', 'storage/cache', 'storage/uploads', 'storage/sessions']) {
      write(`${dir}/.gitkeep`, '');
    }

    // ── 3. Domain layer ───────────────────────────────────
    this.info('Scaffolding domain layer...');

    // Auth module
    write('src/lib/modules/auth/User.ts', T.userModel());
    write('src/lib/modules/auth/UserRepository.ts', T.userRepository());
    write('src/lib/modules/auth/PlatformIdentityService.ts', T.platformIdentityService());
    write('src/lib/modules/auth/AuthService.ts', T.authService());
    write('src/lib/modules/auth/AuthController.ts', T.authController());
    write('src/lib/modules/auth/RegisterUserAction.ts', T.registerUserAction());
    write('src/lib/modules/auth/RegisterRequest.ts', T.registerRequest());
    write('src/lib/modules/auth/LoginRequest.ts', T.loginRequest());
    write('src/lib/modules/auth/ForgotPasswordRequest.ts', T.forgotPasswordRequest());
    write('src/lib/modules/auth/ResetPasswordRequest.ts', T.resetPasswordRequest());
    write('src/lib/modules/auth/OtpSendRequest.ts', T.otpSendRequest());
    write('src/lib/modules/auth/OtpVerifyRequest.ts', T.otpVerifyRequest());
    write('src/lib/modules/auth/UserResource.ts', T.userResource());
    write('src/lib/modules/auth/gates.ts', T.gates());
    write('src/lib/modules/auth/schemas.ts', T.authSchema(validationProvider));
    write('src/lib/modules/auth/UserRegistered.ts', T.userRegisteredEvent());
    write('src/lib/modules/auth/SendWelcomeEmailListener.ts', T.sendWelcomeEmailListener());
    write('src/lib/modules/auth/WelcomeNotification.ts', T.welcomeNotification());

    // Posts module
    write('src/lib/modules/posts/Post.ts', T.postModel());
    write('src/lib/modules/posts/PostRepository.ts', T.postRepository());
    write('src/lib/modules/posts/PostService.ts', T.postService());
    write('src/lib/modules/posts/PostController.ts', T.postController());
    write('src/lib/modules/posts/CreatePostAction.ts', T.createPostAction());
    write('src/lib/modules/posts/CreatePostRequest.ts', T.createPostRequest());
    write('src/lib/modules/posts/UpdatePostRequest.ts', T.updatePostRequest());
    write('src/lib/modules/posts/PostResource.ts', T.postResource());
    write('src/lib/modules/posts/schemas.ts', T.postSchema(validationProvider));
    for (const file of T.applicationWorkflowFiles()) write(file.path, file.content);

    // Admin module
    write('src/lib/modules/admin/DashboardProvidersService.ts', T.dashboardProvidersService());
    write('src/lib/modules/admin/RoleRepository.ts', T.roleRepository());
    write('src/lib/modules/admin/BackgroundWorkRepository.ts', T.backgroundWorkRepository());

    // API key and team modules
    write('src/lib/modules/api-keys/api-key.schema.ts', T.apiKeySchema(validationProvider));
    write('src/lib/modules/api-keys/ApiKeyDtos.ts', T.apiKeyDtos());
    write('src/lib/modules/api-keys/ApiKeyRequests.ts', T.apiKeyRequests());
    write('src/lib/modules/api-keys/ApiKeyActions.ts', T.apiKeyActions());
    write('src/lib/modules/team/team.schema.ts', T.teamSchema(validationProvider));
    write('src/lib/modules/team/TeamDtos.ts', T.teamDtos());
    write('src/lib/modules/team/TeamRequests.ts', T.teamRequests());
    write('src/lib/modules/team/TeamActions.ts', T.teamActions());
    for (const file of T.invitationWorkflowFiles(validationProvider)) write(file.path, file.content);

    // Shared providers
    write('src/lib/shared/providers/EventServiceProvider.ts', T.eventServiceProvider());

    // ── 4. Migrations ─────────────────────────────────────
    this.info('Creating migrations...');
    for (const migration of T.svelarCoreMigrations()) {
      write(migration.path, migration.content);
    }
    write('src/lib/database/migrations/00000001_create_users_table.ts', T.createUsersTable());
    write('src/lib/database/migrations/00000002_create_posts_table.ts', T.createPostsTable());
    write('src/lib/database/migrations/00000003_add_role_to_users.ts', T.addRoleToUsers());


    // ── 5. Seeder ─────────────────────────────────────────
    write('src/lib/database/seeders/CatalogSeeder.ts', T.catalogSeeder());
    write('src/lib/database/seeders/DemoSeeder.ts', T.demoSeeder());
    write('src/lib/database/seeders/DatabaseSeeder.ts', T.databaseSeeder({ demo: true }));

    // ── 6. Auth pages ─────────────────────────────────────
    this.info('Creating auth pages...');
    write('src/routes/login/+page.server.ts', T.loginPageServer());
    write('src/routes/login/+page.svelte', T.loginPageSvelte());
    write('src/routes/register/+page.server.ts', T.registerPageServer());
    write('src/routes/register/+page.svelte', T.registerPageSvelte());
    write('src/routes/logout/+page.server.ts', T.logoutPageServer());
    write('src/routes/forgot-password/+page.server.ts', T.forgotPasswordPageServer());
    write('src/routes/forgot-password/+page.svelte', T.forgotPasswordPageSvelte());
    write('src/routes/reset-password/+page.server.ts', T.resetPasswordPageServer());
    write('src/routes/reset-password/+page.svelte', T.resetPasswordPageSvelte());
    write('src/routes/otp-login/+page.server.ts', T.otpLoginPageServer());
    write('src/routes/otp-login/+page.svelte', T.otpLoginPageSvelte());
    write('src/routes/verify-email/+page.server.ts', T.verifyEmailPageServer());
    write('src/routes/verify-email/+page.svelte', T.verifyEmailPageSvelte());

    // ── 7. Dashboard pages ────────────────────────────────
    this.info('Creating dashboard...');
    write('src/routes/dashboard/+layout.server.ts', T.dashboardLayoutServer());
    write('src/routes/dashboard/+layout.svelte', T.dashboardLayoutSvelte());
    write('src/routes/dashboard/+page.server.ts', T.dashboardPageServer());
    write('src/routes/dashboard/+page.svelte', T.dashboardPageSvelte());
    write('src/routes/dashboard/api-keys/+page.server.ts', T.apiKeysPageServer());
    write('src/routes/dashboard/api-keys/+page.svelte', T.apiKeysPageSvelte());
    write('src/routes/dashboard/team/+page.server.ts', T.teamPageServer());
    write('src/routes/dashboard/team/+page.svelte', T.teamPageSvelte());

    // ── 8. Admin pages ────────────────────────────────────
    this.info('Creating admin panel...');
    write('src/routes/admin/+layout.server.ts', T.adminLayoutServer());
    write('src/routes/admin/+layout.svelte', T.adminLayoutSvelte());
    write('src/routes/admin/+page.server.ts', T.adminPageServer());
    write('src/routes/admin/+page.svelte', T.adminPageSvelte());

    // ── 9. API routes ─────────────────────────────────────
    this.info('Creating API routes...');
    write('src/routes/api/health/+server.ts', T.apiHealth());
    write('src/routes/api/ready/+server.ts', T.apiReadiness());
    write('src/routes/api/traffic/+server.ts', T.apiTraffic());
    write('src/routes/api/operations/+server.ts', T.apiOperations());
    write('src/routes/api/operations/[id]/+server.ts', T.apiOperations(true));
    write('src/routes/api/operations/[id]/cancel/+server.ts', T.apiOperationCancel());
    write('src/routes/api/broadcasting/auth/+server.ts', T.apiPusherAuth());
    write('src/lib/shared/components/OperationsWidget.svelte', T.operationsWidget());
    write('src/lib/shared/components/AuthFrame.svelte', T.authFrame());
    write('src/lib/shared/components/auth-links.ts', T.authLinkHelper());
    write('src/routes/api/auth/register/+server.ts', T.apiAuthRegister());
    write('src/routes/api/auth/login/+server.ts', T.apiAuthLogin());
    write('src/routes/api/auth/logout/+server.ts', T.apiAuthLogout());
    write('src/routes/api/auth/me/+server.ts', T.apiAuthMe());
    write('src/routes/api/auth/forgot-password/+server.ts', T.apiAuthForgotPassword());
    write('src/routes/api/auth/reset-password/+server.ts', T.apiAuthResetPassword());
    write('src/routes/api/auth/otp/send/+server.ts', T.apiAuthOtpSend());
    write('src/routes/api/auth/otp/verify/+server.ts', T.apiAuthOtpVerify());
    write('src/routes/api/auth/verify-email/+server.ts', T.apiAuthVerifyEmail());
    write('src/routes/api/auth/session/+server.ts', T.apiSessionActivity());
    write('src/routes/api/posts/+server.ts', T.apiPosts());
    write('src/routes/api/posts/[id]/+server.ts', T.apiPostsSingle());
    write('src/routes/api/posts/mine/+server.ts', T.apiPostsMine());
    write('src/routes/api/broadcasting/[channel]/+server.ts', T.apiBroadcasting());
    write('src/routes/api/webhooks/incoming/[source]/+server.ts', T.apiIncomingWebhooks());
    write('src/routes/api/internal/broadcast/+server.ts', T.apiInternalBroadcast());
    const dashboard = new MakeDashboardCommand();
    const permissionPath = flat ? 'permissions' : 'shared/permissions';
    write(`src/lib/${permissionPath}/manifest.ts`, T.permissionManifest(dashboard.capabilityActions()));
    for (const file of CapabilityScaffold.supportFiles(!flat, { platformOwner: {
      module: '$lib/modules/auth/PlatformIdentityService.js', exported: 'verifyPlatformOwner',
    } })) write(file.path, file.content);
    for (const file of dashboard.files({ public: false, resource: 'operations', scope: 'platform', route: '/admin/dashboard' },
      `$lib/${permissionPath}/access.server.js`)) write(file.path, file.content);
    for (const file of UiPatternTemplates.files(undefined, !flat)) write(file.path, file.content);


    // ── 10. Jobs ──────────────────────────────────────────
    this.info('Creating background jobs...');
    write('src/lib/shared/jobs/SendWelcomeEmail.ts', T.sendWelcomeEmail());
    write('src/lib/shared/jobs/DailyDigestJob.ts', T.dailyDigestJob());
    write('src/lib/shared/jobs/ExportDataJob.ts', T.exportDataJob());

    // ── 11. Scheduled tasks ───────────────────────────────
    this.info('Creating scheduled tasks...');
    write('src/lib/shared/scheduler/CleanupExpiredTokens.ts', T.cleanupExpiredTokens());
    write('src/lib/shared/scheduler/CleanExpiredSessions.ts', T.cleanExpiredSessions());
    write('src/lib/shared/scheduler/DailyDigestEmail.ts', T.dailyDigestEmail());
    write('src/lib/shared/scheduler/PruneAuditLogs.ts', T.pruneAuditLogs());
    write('src/lib/shared/scheduler/PruneLogs.ts', T.pruneLogs());
    write('src/lib/shared/scheduler/QueueHealthCheck.ts', T.queueHealthCheck());
    write('src/lib/shared/scheduler/index.ts', T.schedulerIndex());

    // ── 12. Layout & pages ────────────────────────────────
    this.info('Creating layouts...');
    write('src/routes/+layout.svelte', T.rootLayoutSvelte(projectLabel));
    write('src/routes/+layout.server.ts', T.rootLayoutServer());
    write('src/routes/+error.svelte', T.errorSvelte());
    write('src/routes/+page.svelte', T.homePage(projectLabel));

    // ── 13. Testing infrastructure ─────────────────────────
    this.info('Setting up testing...');
    write('vitest.config.ts', T.vitestConfig());
    write('playwright.config.ts', T.playwrightConfig());
    write('tests/unit/example.test.ts', T.exampleUnitTest());
    write('tests/feature/auth.test.ts', T.exampleFeatureTest());
    write('tests/e2e/auth.spec.ts', T.exampleE2ETest());
    write('src/lib/factories/UserFactory.ts', T.scaffoldUserFactory());

    if (docker) {
      new MakeDockerCommand().generate(projectDir, {
        db, redis: selected.includes('queue'), gotenberg: selected.includes('pdf'),
        rustfs: selected.includes('storage'), meilisearch: selected.includes('search'),
      });
    }
    this.success(`Project structure created (${structureLabel})`);

    if (!flags['no-install']) {
      const steps = ['npm install', 'npx svelte-kit sync', 'npm run ui:install'];
      if (db === 'sqlite') steps.push('npx svelar migrate', 'npx svelar seed:run');
      for (const [index, command] of steps.entries()) {
        this.info(`Running ${command}...`);
        try {
          execSync(command, { cwd: projectDir, stdio: 'inherit' });
        } catch (cause) {
          throw new Error(`Setup stopped at "${command}". Files kept in ${projectDir}. Fix the error, then run there: ${steps.slice(index).join(' && ')}`, { cause });
        }
      }
    }

    // ── Done ──────────────────────────────────────────────
    this.log('');
    this.log(`  \x1b[32m+\x1b[0m  Project \x1b[1m${projectName}\x1b[0m created successfully!\n`);
    this.log('  Next steps:\n');
    this.log(`    cd ${projectName}`);
    if (flags['no-install']) {
      this.log('    npm install');
      this.log('    npm run ui:install');
    }
    if (db !== 'sqlite') this.log('    # Configure and verify your ' + db + ' connection in .env before migrating');
    if (flags['no-install'] || db !== 'sqlite') {
      this.log('    npx svelar migrate');
      this.log('    npx svelar seed:run');
    }
    this.log('    npm run dev');
    this.log('');
  }
}

// ── Path transformation helpers (DDD → flat) ──────────────

/**
 * Determines the flat category folder for a given file name.
 * E.g. "AuthService.ts" → "services", "User.ts" → "models"
 */
export function transformScaffoldFile(dddPath: string, content: string, flat: boolean): { path: string; content: string } {
  const path = flat ? toFlatPath(dddPath) : toLayeredDddPath(dddPath);
  return {
    path,
    content: flat ? toFlatImports(content, dddPath) : toLayeredDddImports(content, dddPath, path),
  };
}

function fileCategory(name: string): string {
  if (/\.schema\.ts$/.test(name)) return 'schemas';
  if (/Service\./.test(name)) return 'services';
  if (/Controller\./.test(name)) return 'controllers';
  if (/Repository\./.test(name)) return 'repositories';
  if (/Requests?\./.test(name)) return 'dtos';
  if (/Resource\./.test(name)) return 'resources';
  if (/Actions?\./.test(name)) return 'actions';
  if (/Dtos?\.|DTOs?\./.test(name)) return 'dtos';
  if (/Listener\./.test(name)) return 'listeners';
  if (/Notification\./.test(name)) return 'notifications';
  // Event classes typically contain past-tense verbs
  if (/Registered|Created|Updated|Deleted|Verified|Invited/.test(name)) return 'events';
  // Everything else is a model
  return 'models';
}

/**
 * Converts a DDD file output path to the flat equivalent.
 * E.g. "src/lib/modules/auth/User.ts" → "src/lib/models/User.ts"
 *      "src/lib/shared/jobs/X.ts"     → "src/lib/jobs/X.ts"
 */
function toFlatPath(dddPath: string): string {
  // Module files: src/lib/modules/{mod}/{File}.ts
  const moduleMatch = dddPath.match(/^src\/lib\/modules\/([^/]+)\/(.+)$/);
  if (moduleMatch) {
    const [, mod, fileName] = moduleMatch;
    if (fileName === 'schemas.ts') return `src/lib/schemas/${mod}.ts`;
    if (fileName === 'gates.ts') return `src/lib/gates.ts`;
    return `src/lib/${fileCategory(fileName)}/${fileName}`;
  }

  // Shared files: src/lib/shared/{type}/{File}.ts → src/lib/{type}/{File}.ts
  const sharedMatch = dddPath.match(/^src\/lib\/shared\/(.+)$/);
  if (sharedMatch) return `src/lib/${sharedMatch[1]}`;

  return dddPath;
}

/**
 * Resolves a flat $lib/ import path for a given module + file name.
 */
function flatImport(mod: string, name: string, ext: string): string {
  if (name === 'schemas') return `$lib/schemas/${mod}${ext}`;
  if (name === 'gates') return `$lib/gates${ext}`;
  return `$lib/${fileCategoryByName(name)}/${name}${ext}`;
}

/**
 * Like fileCategory but works on the import name (no extension).
 */
function fileCategoryByName(name: string): string {
  if (/\.schema$/.test(name)) return 'schemas';
  if (/Service$/.test(name)) return 'services';
  if (/Controller$/.test(name)) return 'controllers';
  if (/Repository$/.test(name)) return 'repositories';
  if (/Requests?$/.test(name)) return 'dtos';
  if (/Resource$/.test(name)) return 'resources';
  if (/Actions?$/.test(name)) return 'actions';
  if (/Dtos?$|DTOs?$/.test(name)) return 'dtos';
  if (/Listener$/.test(name)) return 'listeners';
  if (/Notification$/.test(name)) return 'notifications';
  if (/Registered|Created|Updated|Deleted|Verified|Invited/.test(name)) return 'events';
  return 'models';
}

/**
 * Transforms all import paths in template content from DDD to flat.
 * Uses the DDD write path to determine the module context.
 */
function toFlatImports(content: string, dddPath: string): string {
  // Determine which module this file is in (empty for non-module files)
  const moduleMatch = dddPath.match(/modules\/([^/]+)\//);
  const mod = moduleMatch?.[1] || '';

  // 1. Replace $lib/modules/{mod}/{Name}(.js)? with flat import paths
  content = content.replace(
    /\$lib\/modules\/([^/]+)\/([\w-]+(?:\.schema)?)(\.js)?/g,
    (_match, m: string, name: string, ext: string) => flatImport(m, name, ext || ''),
  );

  // 2. Replace ./lib/modules/{mod}/{Name}(.js)? (app.ts style, relative from project root)
  content = content.replace(
    /\.\/lib\/modules\/([^/]+)\/([\w-]+(?:\.schema)?)(\.js)?/g,
    (_match, m: string, name: string, ext: string) => {
      if (name === 'schemas') return `./lib/schemas/${m}${ext || ''}`;
      if (name === 'gates') return `./lib/gates${ext || ''}`;
      return `./lib/${fileCategoryByName(name)}/${name}${ext || ''}`;
    },
  );

  // 3. Replace $lib/shared/{type}/ with $lib/{type}/
  content = content.replace(/\$lib\/shared\//g, '$lib/');

  // 4. Replace ./lib/shared/ with ./lib/ (app.ts style)
  content = content.replace(/\.\/lib\/shared\//g, './lib/');

  // 5. Fix relative depth for shared files (shared/ removed = one fewer ../)
  //    ../../../ in shared/{type}/ → ../../ in {type}/
  if (dddPath.includes('shared/')) {
    content = content.replace(/'\.\.\/(\.\.\/\.\.\/)'/g, "'$1'");
    content = content.replace(/'\.\.\/\.\.\/\.\.\//g, "'../../");
  }

  // 6. Replace ./{Name}(.js)? relative imports within module files
  //    Only for files that are inside a module directory
  if (mod) {
    content = content.replace(
      /from '\.\/([\w-]+(?:\.schema)?)(\.js)?'/g,
      (match, name: string, ext: string) => {
        // Don't transform SvelteKit $types or local non-module files
        if (name.startsWith('$') || name === 'app') return match;
        ext = ext || '';
        return `from '${flatImport(mod, name, ext)}'`;
      },
    );

    // Also handle standalone import './file.js' (no from keyword, e.g. side-effect imports)
    content = content.replace(
      /import '\.\/([\w-]+(?:\.schema)?)(\.js)?'/g,
      (match, name: string, ext: string) => {
        if (name.startsWith('$') || name === 'app') return match;
        ext = ext || '';
        return `import '${flatImport(mod, name, ext)}'`;
      },
    );
  }

  return content;
}

// ── Path transformation helpers (legacy DDD → layered DDD) ──

function layeredCategory(fileName: string): string {
  if (fileName === 'schemas.ts' || /\.schema\.ts$/.test(fileName)) return 'contracts/schemas';
  if (fileName === 'gates.ts') return 'domain/policies';
  if (/Service\.ts$/.test(fileName)) return 'application/services';
  if (/Controller\.ts$/.test(fileName)) return 'interface/http/controllers';
  if (/Repository\.ts$/.test(fileName)) return 'infrastructure/repositories';
  if (/Requests?\.ts$/.test(fileName)) return 'interface/http/requests';
  if (/Resource\.ts$/.test(fileName)) return 'interface/http/resources';
  if (/Actions?\.ts$/.test(fileName)) return 'application/actions';
  if (/Dtos?\.ts$|DTOs?\.ts$/.test(fileName)) return 'application/dto';
  if (/Listener\.ts$/.test(fileName)) return 'application/listeners';
  if (/Notification\.ts$/.test(fileName)) return 'application/notifications';
  if (/Observer\.ts$/.test(fileName)) return 'domain/observers';
  if (/Policy\.ts$/.test(fileName)) return 'domain/policies';
  if (/Registered|Created|Updated|Deleted|Verified|Invited|Changed/.test(fileName)) return 'domain/events';
  return 'domain/models';
}

function layeredCategoryByName(name: string): string {
  return layeredCategory(`${name}.ts`);
}

function toLayeredDddPath(dddPath: string): string {
  const moduleMatch = dddPath.match(/^src\/lib\/modules\/([^/]+)\/(.+)$/);
  if (!moduleMatch) return dddPath;

  const [, mod, fileName] = moduleMatch;
  if (fileName.includes('/')) return dddPath;

  return `src/lib/modules/${mod}/${layeredCategory(fileName)}/${fileName}`;
}

function layeredAliasImport(mod: string, name: string, ext: string): string {
  return `$lib/modules/${mod}/${layeredCategoryByName(name)}/${name}${ext}`;
}

function toLayeredDddImports(content: string, dddPath: string, layeredPath: string): string {
  void layeredPath;
  const moduleMatch = dddPath.match(/modules\/([^/]+)\//);
  const mod = moduleMatch?.[1] || '';

  content = content.replace(
    /\$lib\/modules\/([^/]+)\/([\w-]+(?:\.schema)?)(\.js)?/g,
    (_match, m: string, name: string, ext: string) => layeredAliasImport(m, name, ext || ''),
  );

  content = content.replace(
    /\.\/lib\/modules\/([^/]+)\/([\w-]+(?:\.schema)?)(\.js)?/g,
    (_match, m: string, name: string, ext: string) =>
      layeredAliasImport(m, name, ext || ''),
  );

  content = content.replace(/\.\/lib\/shared\//g, '$lib/shared/');

  if (mod) {
    content = content.replace(
      /from '\.\/([\w-]+(?:\.schema)?)(\.js)?'/g,
      (match, name: string, ext: string) => {
        if (name.startsWith('$') || name === 'app') return match;
        return `from '${layeredAliasImport(mod, name, ext || '')}'`;
      },
    );

    content = content.replace(
      /import '\.\/([\w-]+(?:\.schema)?)(\.js)?'/g,
      (match, name: string, ext: string) => {
        if (name.startsWith('$') || name === 'app') return match;
        return `import '${layeredAliasImport(mod, name, ext || '')}'`;
      },
    );
  }

  return content;
}
