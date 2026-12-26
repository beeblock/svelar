#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash, createPublicKey } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { certifyGenerators, certifyRuntimeCommands, recordVerificationStep } from './cli-certification.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..');
const corePackageRoot = join(repoRoot, 'packages/svelar');
const testingArea = resolve(repoRoot, '../svelar-testing-area');
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const isolated = isMain && process.argv.includes('--isolated') && !process.argv.some(arg => arg === '--help' || arg === '-h');
if (isolated) mkdirSync(testingArea, { recursive: true });
const testingRoot = isolated ? mkdtempSync(join(testingArea, 'release-smoke-')) : testingArea;
const appsRoot = join(testingRoot, 'apps');
const artifactsRoot = join(testingRoot, '.artifacts');
const dockerConfigRoot = join(testingRoot, '.docker-config');
let smokeArtifact;

const args = new Set(process.argv.slice(2));
const appArg = valueFor('--app') ?? 'all';
const dbArg = valueFor('--db') ?? 'sqlite';
const validationArg = valueFor('--validation') ?? 'zod';
const runCliExecution = args.has('--cli-execution');
const upgradeFrom = valueFor('--upgrade-from');
const useServices = args.has('--services') || args.has('--docker-services');
const skipInstall = args.has('--skip-install');
const skipShadcn = args.has('--skip-shadcn');
const skipMigrate = args.has('--skip-migrate');
const skipTests = args.has('--skip-tests');
const skipBuild = args.has('--skip-build');
const skipCertification = args.has('--skip-certification');
const skipCliHelp = args.has('--skip-cli-help');
const runBrowser = args.has('--browser');
const productionServer = args.has('--prod') || args.has('--production');
const headed = args.has('--headed');
const slowMo = valueFor('--slow-mo');
const keepExisting = args.has('--keep-existing');
const reuseDependencies = args.has('--reuse-dependencies');
const useRedis = args.has('--redis');
const useGotenberg = args.has('--gotenberg');
const useMeilisearch = args.has('--meilisearch') || args.has('--meili');
const usePgBouncer = args.has('--pgbouncer') || args.has('--pg-stat-statements');
const useS3 = args.has('--s3') || args.has('--storage');

if (isMain && (args.has('--help') || args.has('-h'))) {
	console.log(`Usage: node scripts/release-smoke.mjs [options]

Options:
  --app all|ddd|flat      Which scaffold shape to test. Default: all.
  --db sqlite|postgres|mysql|all
                         Which database driver to test. Default: sqlite.
  --validation zod|valibot|all
                         Validation providers to test. Default: zod.
  --tarball <existing.tgz>
                         Use this immutable artifact and its extracted CLI; do not build or pack core.
                         Also accepts --tarball=<existing.tgz>.
  --cli-execution        Generate artifacts, execute runtime commands and type-check the app.
  --upgrade-from <version>
                         Create/seed an app with a published version before installing the tarball.
  --services             Start Docker services with random host ports for postgres/mysql.
	  --redis                Start Redis on a random host port and run Redis certification checks.
	  --gotenberg            Start Gotenberg on a random host port and run PDF service checks.
	  --meilisearch          Start Meilisearch on a random host port and run search checks.
	  --pgbouncer            Start PostgreSQL with pg_stat_statements behind PgBouncer.
	  --s3                   Start RustFS on a random host port and run S3 storage checks.
  --keep-existing        Do not delete existing generated app folders.
  --reuse-dependencies   Recreate app source, retaining only node_modules and the install lock as a cache.
  --skip-install         Scaffold only; skip npm install and later checks.
  --skip-shadcn          Skip shadcn-svelte component generation.
  --skip-migrate         Skip migrations and seeders.
  --skip-tests           Skip generated app tests.
  --skip-build           Skip generated app production build.
  --skip-certification   Skip injected generated-app certification tests.
  --skip-cli-help        Skip checking every generated app svelar command help screen.
  --browser              Run real browser smoke after app checks.
  --install-browser      Install the generated app's Playwright Chromium before browser or upgrade checks.
  --isolated             Use a fresh unique testing directory, retaining logs and app files.
  --prod                 When used with --browser, test the adapter-node production server.
  --headed               Open a visible Chromium window for browser smoke.
  --slow-mo <ms>         Delay browser actions during browser smoke.
`);
	process.exit(0);
}

if (!['all', 'ddd', 'flat'].includes(appArg)) {
	fail(`Invalid --app value "${appArg}". Use all, ddd, or flat.`);
}
if (!['all', 'sqlite', 'postgres', 'mysql'].includes(dbArg)) {
	fail(`Invalid --db value "${dbArg}". Use all, sqlite, postgres, or mysql.`);
}
if (!['all', 'zod', 'valibot'].includes(validationArg)) {
	fail(`Invalid --validation value "${validationArg}". Use all, zod, or valibot.`);
}
if (runCliExecution && (skipMigrate || skipInstall)) {
	fail('--cli-execution requires installation and migrations.');
}
if (upgradeFrom && (!/^\d+\.\d+\.\d+$/.test(upgradeFrom) || skipInstall || skipMigrate || keepExisting)) {
	fail('--upgrade-from requires an exact release version, fresh installation and migrations.');
}
if (productionServer && skipBuild) {
	fail('--prod requires a production build. Remove --skip-build.');
}

class SmokeServices {
	containers = [];
	networks = [];
	suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
		redisService;
		gotenbergService;
		meilisearchService;
		pgBouncerService;
		s3Service;

	async envFor(driver) {
		if (driver === 'postgres') {
			const service = await this.startPostgres();
			return {
				DB_DRIVER: 'postgres',
				DB_HOST: '127.0.0.1',
				DB_PORT: String(service.port),
				DB_NAME: 'svelar_db',
				DB_USER: 'svelar',
				DB_PASSWORD: 'secret',
				QUEUE_DRIVER: process.env.QUEUE_DRIVER ?? 'sync',
			};
		}
		if (driver === 'mysql') {
			const service = await this.startMysql();
			return {
				DB_DRIVER: 'mysql',
				// Trust only the key from our own container, not the unauthenticated SQL connection.
				DB_MYSQL_SERVER_PUBLIC_KEY: mysqlFixtureKey(docker(['exec', service.name, 'cat', '/var/lib/mysql/public_key.pem'])),
				DB_HOST: '127.0.0.1',
				DB_PORT: String(service.port),
				DB_NAME: 'svelar_db',
				DB_USER: 'svelar',
				DB_PASSWORD: 'secret',
				QUEUE_DRIVER: process.env.QUEUE_DRIVER ?? 'sync',
			};
		}
		return databaseEnv(driver);
	}

	async pgBouncerEnv() {
		if (!this.pgBouncerService) {
			this.pgBouncerService = await this.startPgBouncerStack();
		}

		return {
			DB_DRIVER: 'postgres',
			DB_HOST: '127.0.0.1',
			DB_PORT: String(this.pgBouncerService.port),
			DB_NAME: 'svelar_db',
			DB_USER: 'svelar',
			DB_PASSWORD: 'secret',
			DB_PREPARE: 'false',
			PGBOUNCER_CERTIFICATION: '1',
			PG_STAT_STATEMENTS: '1',
			QUEUE_DRIVER: process.env.QUEUE_DRIVER ?? 'sync',
		};
	}

	async startPgBouncerStack() {
		const network = `svelar-smoke-net-${this.suffix}`;
		docker(['network', 'create', network]);
		this.networks.push(network);

		const postgresName = `svelar-smoke-pgstat-${this.suffix}`;
		const postgresId = docker([
			'run',
			'-d',
			'--rm',
			'--name',
			postgresName,
			'--network',
			network,
			'-e',
			'POSTGRES_DB=svelar_db',
			'-e',
			'POSTGRES_USER=svelar',
			'-e',
			'POSTGRES_PASSWORD=secret',
			'postgres:17-alpine',
			'postgres',
			'-c',
			'shared_preload_libraries=pg_stat_statements',
			'-c',
			'pg_stat_statements.track=all',
			'-c',
			'pg_stat_statements.track_utility=on',
		]).trim();
		this.containers.push(postgresName);
		await waitForDocker(postgresName, postgresFixtureQuery());
		docker(['exec', postgresName, ...postgresFixtureQuery('CREATE EXTENSION IF NOT EXISTS pg_stat_statements')]);

		const pgbouncerName = `svelar-smoke-pgbouncer-${this.suffix}`;
		const pgbouncerId = docker([
			'run',
			'-d',
			'--rm',
			'--name',
			pgbouncerName,
			'--network',
			network,
			'-e',
			`DATABASE_URL=postgres://svelar:secret@${postgresName}:5432/svelar_db`,
			'-e',
			'LISTEN_PORT=6432',
			'-e',
			'AUTH_TYPE=plain',
			'-e',
			'POOL_MODE=transaction',
			'-e',
			'DEFAULT_POOL_SIZE=10',
			'-e',
			'MAX_CLIENT_CONN=100',
			'-p',
			'127.0.0.1::6432',
			'edoburu/pgbouncer:v1.25.1-p0',
		]).trim();
		this.containers.push(pgbouncerName);
		const port = publishedPort(pgbouncerName, '6432/tcp');
		await waitForDocker(postgresName, postgresFixtureQuery('SELECT 1', pgbouncerName, 6432));
		console.log(
			`PostgreSQL ${postgresId.slice(0, 12)} with PgBouncer ${pgbouncerId.slice(0, 12)} ready on 127.0.0.1:${port}`
		);
		return { postgresName, pgbouncerName, port };
	}

	async s3Env() {
		if (!this.s3Service) {
			this.s3Service = await this.startS3();
		}

		return {
			STORAGE_DISK: 's3',
			S3_ENDPOINT: `http://127.0.0.1:${this.s3Service.port}`,
			S3_ACCESS_KEY: this.s3Service.accessKey,
			S3_SECRET_KEY: this.s3Service.secretKey,
			S3_BUCKET: this.s3Service.bucket,
			S3_REGION: 'us-east-1',
			S3_CERTIFICATION: '1',
		};
	}

	async startS3() {
		const name = `svelar-smoke-rustfs-${this.suffix}`;
		const accessKey = 'svelar';
		const secretKey = 'svelarsecret';
		const bucket = `svelar-smoke-${this.suffix}`;
		const id = docker([
			'run',
			'-d',
			'--rm',
			'--name',
			name,
			'-e',
			`RUSTFS_ACCESS_KEY=${accessKey}`,
			'-e',
			`RUSTFS_SECRET_KEY=${secretKey}`,
			'-e',
			'RUSTFS_CONSOLE_ENABLE=true',
			'-e',
			'RUSTFS_ADDRESS=:9000',
			'-p',
			'127.0.0.1::9000',
			'rustfs/rustfs:latest',
			'/data',
		]).trim();
		this.containers.push(name);
		const port = publishedPort(name, '9000/tcp');
		await waitForHttpReachable(`http://127.0.0.1:${port}/`);
		console.log(`RustFS ${id.slice(0, 12)} ready on 127.0.0.1:${port}`);
		return { name, port, accessKey, secretKey, bucket };
	}

	async startPostgres() {
		const name = `svelar-smoke-postgres-${this.suffix}`;
		const id = docker([
			'run',
			'-d',
			'--rm',
			'--name',
			name,
			'-e',
			'POSTGRES_DB=svelar_db',
			'-e',
			'POSTGRES_USER=svelar',
			'-e',
			'POSTGRES_PASSWORD=secret',
			'-p',
			'127.0.0.1::5432',
			'postgres:17-alpine',
		]).trim();
		this.containers.push(name);
		const port = publishedPort(name, '5432/tcp');
		await waitForDocker(name, postgresFixtureQuery());
		console.log(`PostgreSQL ${id.slice(0, 12)} ready on 127.0.0.1:${port}`);
		return { name, port };
	}

	async startMysql() {
		const name = `svelar-smoke-mysql-${this.suffix}`;
		const id = docker([
			'run',
			'-d',
			'--rm',
			'--name',
			name,
			'-e',
			'MYSQL_DATABASE=svelar_db',
			'-e',
			'MYSQL_USER=svelar',
			'-e',
			'MYSQL_PASSWORD=secret',
			'-e',
			'MYSQL_ROOT_PASSWORD=rootsecret',
			'-p',
			'127.0.0.1::3306',
			'mysql:8.0',
		]).trim();
		this.containers.push(name);
		const port = publishedPort(name, '3306/tcp');
		await waitForDocker(name, ['mysqladmin', 'ping', '-h', '127.0.0.1', '-uroot', '-prootsecret']);
		console.log(`MySQL ${id.slice(0, 12)} ready on 127.0.0.1:${port}`);
		return { name, port };
	}

	async redisEnv() {
		if (!this.redisService) {
			this.redisService = await this.startRedis();
		}

		return {
			REDIS_URL: `redis://127.0.0.1:${this.redisService.port}`,
			REDIS_HOST: '127.0.0.1',
			REDIS_PORT: String(this.redisService.port),
			CACHE_DRIVER: 'redis',
		};
	}

	async startRedis() {
		const name = `svelar-smoke-redis-${this.suffix}`;
		const id = docker([
			'run',
			'-d',
			'--rm',
			'--name',
			name,
			'-p',
			'127.0.0.1::6379',
			'redis:7-alpine',
		]).trim();
		this.containers.push(name);
		const port = publishedPort(name, '6379/tcp');
		await waitForDocker(name, ['redis-cli', 'ping']);
		console.log(`Redis ${id.slice(0, 12)} ready on 127.0.0.1:${port}`);
		return { name, port };
	}

	async gotenbergEnv() {
		if (!this.gotenbergService) {
			this.gotenbergService = await this.startGotenberg();
		}

		return {
			PDF_DRIVER: 'gotenberg',
			GOTENBERG_URL: `http://127.0.0.1:${this.gotenbergService.port}`,
			GOTENBERG_TIMEOUT: '60s',
		};
	}

		async startGotenberg() {
		const name = `svelar-smoke-gotenberg-${this.suffix}`;
		const id = docker([
			'run',
			'-d',
			'--rm',
			'--name',
			name,
			'-p',
			'127.0.0.1::3000',
			'gotenberg/gotenberg:8',
		]).trim();
		this.containers.push(name);
		const port = publishedPort(name, '3000/tcp');
		await waitForHttp(`http://127.0.0.1:${port}/health`);
		console.log(`Gotenberg ${id.slice(0, 12)} ready on 127.0.0.1:${port}`);
			return { name, port };
		}

		async meilisearchEnv() {
			if (!this.meilisearchService) {
				this.meilisearchService = await this.startMeilisearch();
			}

			return {
				MEILISEARCH_HOST: `http://127.0.0.1:${this.meilisearchService.port}`,
				MEILISEARCH_KEY: this.meilisearchService.key,
				MEILI_MASTER_KEY: this.meilisearchService.key,
			};
		}

		async startMeilisearch() {
			const name = `svelar-smoke-meilisearch-${this.suffix}`;
			const key = `svelar-smoke-master-key-${this.suffix}`;
			const id = docker([
				'run',
				'-d',
				'--rm',
				'--name',
				name,
				'-e',
				`MEILI_MASTER_KEY=${key}`,
				'-e',
				'MEILI_ENV=development',
				'-e',
				'MEILI_NO_ANALYTICS=true',
				'-p',
				'127.0.0.1::7700',
				'getmeili/meilisearch:v1.13',
			]).trim();
			this.containers.push(name);
			const port = publishedPort(name, '7700/tcp');
			await waitForHttp(`http://127.0.0.1:${port}/health`);
			console.log(`Meilisearch ${id.slice(0, 12)} ready on 127.0.0.1:${port}`);
			return { name, port, key };
		}

	stop() {
		for (const name of this.containers.reverse()) {
			spawnSync('docker', ['stop', name], {
				env: dockerEnv(),
				stdio: 'ignore',
				timeout: 30_000,
				killSignal: 'SIGKILL',
			});
		}
		for (const name of this.networks.reverse()) {
			spawnSync('docker', ['network', 'rm', name], {
				env: dockerEnv(),
				stdio: 'ignore',
				timeout: 30_000,
				killSignal: 'SIGKILL',
			});
		}
	}
}

async function main() {
	const services = new SmokeServices();
	try {
		// Complete supplied-artifact preflight before services or existing app folders are touched.
		smokeArtifact = prepareSmokeArtifact(parseTarballArgument(process.argv.slice(2)));
		const tarballPath = smokeArtifact.tarballPath;
		console.log(`${smokeArtifact.supplied ? 'Using immutable' : 'Packed'} ${tarballPath}`);
		if (smokeArtifact.supplied) console.log(`Artifact @beeblock/svelar@${smokeArtifact.manifest.version}; sha256 ${smokeArtifact.sha256}; CLI ${smokeArtifact.cliPath}`);
		mkdirSync(appsRoot, { recursive: true });
		mkdirSync(artifactsRoot, { recursive: true });

		const targets = buildTargets(appArg, dbArg, validationArg);
		const redisEnv = useRedis ? await services.redisEnv() : {};
		const gotenbergEnv = useGotenberg ? await services.gotenbergEnv() : {};
		const meilisearchEnv = useMeilisearch ? await services.meilisearchEnv() : {};
		const pgBouncerEnv = usePgBouncer ? await services.pgBouncerEnv() : {};
		const s3Env = useS3 ? await services.s3Env() : {};

		for (const target of targets) {
			verifySmokeArtifact(smokeArtifact);
			target.ownedDatabase = false;
			if (usePgBouncer) {
				target.env = { ...pgBouncerEnv, ...redisEnv, ...gotenbergEnv, ...meilisearchEnv, ...s3Env };
				target.ownedDatabase = target.db === 'postgres';
			} else if (useServices && target.db !== 'sqlite') {
				target.env = { ...(await services.envFor(target.db)), ...redisEnv, ...gotenbergEnv, ...meilisearchEnv, ...s3Env };
				target.ownedDatabase = true;
			} else {
				target.env = { ...databaseEnv(target.db), ...redisEnv, ...gotenbergEnv, ...meilisearchEnv, ...s3Env };
			}
			smokeApp(target, tarballPath);
		}

		section('Smoke complete');
		verifySmokeArtifact(smokeArtifact);
		console.log(`Generated apps are in ${appsRoot}`);
	} catch (error) {
		console.error(`\nSmoke failed: ${error instanceof Error ? error.message : String(error)}`);
		process.exitCode = 1;
	} finally {
		try { services.stop(); }
		finally { smokeArtifact?.cleanup(); }
	}
}

if (isMain) await main();

function smokeApp(target, tarballPath) {
	const appDir = join(appsRoot, target.name);
	const env = target.env ?? {};
	let dependencyCache;
	let installLock;

	section(`Scaffolding ${target.name}`);
	if (existsSync(appDir) && !keepExisting) {
		if (reuseDependencies && existsSync(join(appDir, 'node_modules'))) {
			dependencyCache = mkdtempSync(join(appsRoot, '.dependency-cache-'));
			renameSync(join(appDir, 'node_modules'), join(dependencyCache, 'node_modules'));
			if (existsSync(join(appDir, 'package-lock.json'))) installLock = readFileSync(join(appDir, 'package-lock.json'), 'utf8');
		}
		rmSync(appDir, { recursive: true, force: true });
	}
	if (existsSync(appDir)) {
		console.log(`Reusing existing app directory: ${appDir}`);
	} else {
		const cliPath = smokeArtifact.cliPath;
		const scaffoldArgs = [cliPath, 'new', target.name, '--no-install', `--validation=${target.validation}`];
		if (target.flat) scaffoldArgs.push('--flat');
		if (upgradeFrom) {
			run('npx', ['--yes', `--package=@beeblock/svelar@${upgradeFrom}`, 'svelar', ...scaffoldArgs.slice(1)], { cwd: appsRoot });
		} else {
			run(process.execPath, scaffoldArgs, { cwd: appsRoot });
		}
	}
	if (dependencyCache) {
		renameSync(join(dependencyCache, 'node_modules'), join(appDir, 'node_modules'));
		if (installLock) writeFileSync(join(appDir, 'package-lock.json'), installLock);
		rmSync(dependencyCache, { recursive: true });
	}
	const originalSource = upgradeFrom ? prepareHistoricalApp(appDir, env) : null;

	patchAppPackage(appDir, tarballPath, target.port);
	if (!skipCertification) {
		writeCertificationTest(appDir, certificationDatabaseResetOptions(target));
	}

	if (skipInstall) return;

	section(`Installing ${target.name}`);
	run('npm', ['install', '--prefer-online', '--no-audit', '--fund=false'], { cwd: appDir });
	run('npx', ['svelte-kit', 'sync'], { cwd: appDir, env });

	if (!skipShadcn) {
		section(`Installing UI components for ${target.name}`);
		run('npm', ['run', 'ui:install'], { cwd: appDir });
	}

	if (args.has('--install-browser') && (runBrowser || upgradeFrom)) {
		run(join(appDir, 'node_modules/.bin/playwright'), ['install', 'chromium'], { cwd: appDir });
	}

	if (!skipCliHelp) {
		section(`Checking CLI command help for ${target.name}`);
		certifyCliCommandHelp(appDir);
	}

	section(`Checking scaffold update workflow for ${target.name}`);
	certifyScaffoldUpdate(appDir);
	if (upgradeFrom) {
		certifyHistoricalUpgrade(appDir, target, env, originalSource);
	}
	if (runCliExecution) {
		section(`Executing CLI generators for ${target.name}`);
		certifyGenerators(appDir, env);
	}

	if (!skipMigrate) {
		section(`Migrating ${target.name}`);
		run('npx', ['svelar', 'migrate'], { cwd: appDir, env });
		if (upgradeFrom) {
			assertUpgradeData(appDir, env, originalSource.users);
			section(`Type-checking historical upgrade ${target.name}`);
			run('npx', ['svelte-kit', 'sync'], { cwd: appDir, env });
			run('npx', ['svelte-check', '--tsconfig', './tsconfig.json'], { cwd: appDir, env });
			certifyHistoricalLogin(appDir, target, env);
			assertUpgradeData(appDir, env, originalSource.users);
		}
		else run('npx', ['svelar', 'seed:run'], { cwd: appDir, env });
	}
	if (runCliExecution) {
		section(`Executing runtime CLI commands for ${target.name}`);
		certifyRuntimeCommands(appDir, env);
		section(`Type-checking generated CLI artifacts for ${target.name}`);
		run('npx', ['svelte-kit', 'sync'], { cwd: appDir, env });
		run('npx', ['svelte-check', '--tsconfig', './tsconfig.json'], { cwd: appDir, env });
	}

	if (!skipTests) {
		section(`Testing ${target.name}`);
		run('npm', ['run', 'test', '--', ...smokeTestFlags(target)], { cwd: appDir, env });
	}

	if (!skipBuild) {
		section(`Building ${target.name}`);
		run('npm', ['run', 'build'], { cwd: appDir, env });
	}

	if (runBrowser) {
		if (!skipMigrate) {
			section(`Preparing browser database ${target.name}`);
			run('npx', ['svelar', 'migrate', '--refresh'], { cwd: appDir, env });
			run('npx', ['svelar', 'seed:run'], { cwd: appDir, env });
		}

		section(`Browser smoke ${target.name}`);
		const browserArgs = [
			join(repoRoot, 'scripts/browser-smoke.mjs'),
			'--app-dir',
			appDir,
			'--port',
			String(target.port),
		];
		if (productionServer) browserArgs.push('--server-script', 'smoke:serve:prod');
		if (headed) browserArgs.push('--headed');
		if (slowMo) browserArgs.push('--slow-mo', slowMo);
		run(process.execPath, browserArgs, { env });
	}
}

function certifyCliCommandHelp(appDir) {
	for (const commandName of readBuiltinCommandNames()) {
		run('npx', ['svelar', commandName, '--help'], { cwd: appDir });
	}
}

function certifyScaffoldUpdate(appDir) {
	const userFiles = ['src/app.ts', 'src/hooks.server.ts', 'src/routes/+layout.svelte'];
	const originals = new Map(userFiles.map((path) => [path, readFileSync(join(appDir, path), 'utf8')]));
	const validation = readFileSync(join(appDir, 'svelar.validation.json'), 'utf8');
	run('npx', ['svelar', 'update', '--list'], { cwd: appDir });
	run('npx', ['svelar', 'update', '--dry-run'], { cwd: appDir });

	const envExamplePath = join(appDir, '.env.example');
	const original = readFileSync(envExamplePath, 'utf8');
	writeFileSync(envExamplePath, `${original}\n# stale smoke marker\n`);
	run('npx', ['svelar', 'update', '--dry-run', '--category=config'], { cwd: appDir });
	if (readFileSync(envExamplePath, 'utf8') !== `${original}\n# stale smoke marker\n`) {
		fail('svelar update --dry-run modified a framework file.');
	}
	run('npx', ['svelar', 'update', '--force', '--category=config'], { cwd: appDir });
	const updated = readFileSync(envExamplePath, 'utf8');
	if (updated.includes('stale smoke marker')) {
		fail('svelar update --force did not refresh framework-owned config files.');
	}
	if (readFileSync(`${envExamplePath}.bak`, 'utf8') !== `${original}\n# stale smoke marker\n`) {
		fail('svelar update did not preserve the original config backup.');
	}
	for (const [path, content] of originals) {
		if (readFileSync(join(appDir, path), 'utf8') !== content) fail(`svelar update changed user-owned ${path}.`);
	}
	if (readFileSync(join(appDir, 'svelar.validation.json'), 'utf8') !== validation) {
		fail('svelar update changed the selected validation provider.');
	}
}

function buildTargets(app, db, validation) {
	const appTargets =
		app === 'all'
			? [
					{ key: 'ddd', flat: false, port: 5179 },
					{ key: 'flat', flat: true, port: 5180 },
				]
			: [{ key: app, flat: app === 'flat', port: app === 'flat' ? 5180 : 5179 }];
	const dbTargets = db === 'all' ? ['sqlite', 'postgres', 'mysql'] : [db];
	const targets = [];
	const providers = validation === 'all' ? ['zod', 'valibot'] : [validation];

	for (const dbName of dbTargets) {
		for (const appTarget of appTargets) {
			for (const provider of providers) {
			const nameSuffix = dbName === 'sqlite' ? appTarget.key : `${appTarget.key}-${dbName}`;
			const dbOffset = dbName === 'postgres' ? 10 : dbName === 'mysql' ? 20 : 0;
			targets.push({
				name: `svelar-smoke-${nameSuffix}${provider === 'valibot' ? '-valibot' : ''}${upgradeFrom ? `-upgrade-${upgradeFrom}` : ''}`,
				flat: appTarget.flat,
				db: dbName,
				port: appTarget.port + dbOffset + (provider === 'valibot' ? 30 : 0),
				validation: provider,
			});
			}
		}
	}

	return targets;
}

function databaseEnv(driver) {
	if (driver === 'sqlite') {
		return {
			DB_DRIVER: 'sqlite',
			DB_PATH: 'database.db',
			QUEUE_DRIVER: process.env.QUEUE_DRIVER ?? 'sync',
		};
	}
	return {
		DB_DRIVER: driver,
		DB_HOST: process.env.DB_HOST ?? '127.0.0.1',
		DB_PORT: process.env.DB_PORT,
		DB_NAME: process.env.DB_NAME ?? 'svelar_db',
		DB_USER: process.env.DB_USER ?? (driver === 'mysql' ? 'root' : 'postgres'),
		DB_PASSWORD: process.env.DB_PASSWORD ?? 'secret',
		QUEUE_DRIVER: process.env.QUEUE_DRIVER ?? 'sync',
	};
}

function packLocalCore() {
	mkdirSync(artifactsRoot, { recursive: true });

	const result = spawnSync('npm', ['pack', '--pack-destination', artifactsRoot], {
		cwd: corePackageRoot,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'inherit'],
	});

	if (result.status !== 0) {
		fail(`npm pack failed with exit code ${result.status ?? 'unknown'}`);
	}

	const tarballName = result.stdout
		.split(/\r?\n/)
		.map((line) => line.trim())
		.findLast((line) => line.endsWith('.tgz'));

	if (!tarballName) {
		fail('Could not find npm pack tarball name in npm output.');
	}

	const tarballPath = join(artifactsRoot, tarballName);
	const uniqueTarballPath = join(
		artifactsRoot,
		tarballName.replace(/\.tgz$/, `-${Date.now()}.tgz`)
	);
	renameSync(tarballPath, uniqueTarballPath);
	return uniqueTarballPath;
}

export function parseTarballArgument(argv, cwd = process.cwd()) {
	let selected;
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg !== '--tarball' && !arg.startsWith('--tarball=')) continue;
		if (selected !== undefined) throw new Error('Specify --tarball only once.');
		const value = arg === '--tarball' ? argv[++index] : arg.slice('--tarball='.length);
		if (!value || value.startsWith('--')) throw new Error('--tarball requires an existing package archive path.');
		selected = resolve(cwd, value);
	}
	return selected;
}

export function validateTarballPath(path) {
	const absolute = resolve(path);
	if (!existsSync(absolute) || !lstatSync(absolute).isFile()) throw new Error(`Tarball must be an existing regular file: ${absolute}`);
	return realpathSync(absolute);
}

function artifactCommand(command, commandArgs, options = {}) {
	const result = spawnSync(command, commandArgs, { encoding: 'utf8', timeout: 30000, maxBuffer: 16 * 1024 * 1024, killSignal: 'SIGKILL', ...options });
	if (result.error || result.status !== 0) throw new Error(`Artifact preflight ${command} failed: ${result.error?.message ?? result.stderr?.trim() ?? result.status}`);
	return result.stdout;
}

export function validateArtifactEntries(names, details) {
	const paths = names.trimEnd().split('\n');
	const seen = new Set();
	for (const path of paths) {
		const normalized = path.replace(/\/$/, '');
		if (!normalized || normalized !== 'package' && !normalized.startsWith('package/')
			|| /[\\\x00-\x1f\x7f]/.test(normalized)
			|| normalized.split('/').some((part) => !part || part === '.' || part === '..') || seen.has(normalized)) {
			throw new Error(`Unsafe or duplicate tarball member: ${JSON.stringify(path)}`);
		}
		seen.add(normalized);
	}
	const kinds = details.trimEnd().split('\n');
	if (kinds.length !== paths.length || kinds.some((line) => !['-', 'd'].includes(line[0]))) throw new Error('Artifact must contain only regular files/directories, not links or special entries.');
	if (!seen.has('package/package.json')) throw new Error('Artifact package/package.json is missing.');
}

export function validateArtifactManifest(manifest, packageRoot) {
	if (manifest.name !== '@beeblock/svelar') throw new Error('Tarball manifest name must be @beeblock/svelar.');
	const require = createRequire(join(repoRoot, 'package.json'));
	const { parse } = require('semver');
	const parsed = typeof manifest.version === 'string' ? parse(manifest.version) : null;
	if (!parsed || `${parsed.version}${parsed.build.length ? `+${parsed.build.join('.')}` : ''}` !== manifest.version) throw new Error('Tarball manifest must declare an exact valid semantic version.');
	function fileTarget(target, label) {
		if (typeof target !== 'string' || !target || target.includes('\\')) throw new Error(`Missing/invalid artifact ${label}.`);
		const path = resolve(packageRoot, target);
		if (!path.startsWith(`${packageRoot}${sep}`) || !existsSync(path) || !lstatSync(path).isFile()) throw new Error(`Artifact ${label} must reference a packaged regular file.`);
		return path;
	}
	const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.svelar;
	return { cliPath: fileTarget(bin, 'svelar bin'), cliModule: fileTarget(manifest.exports?.['./cli']?.import, 'public CLI import export') };
}

export function extractSmokeArtifact(path, { dependenciesRoot = join(repoRoot, 'node_modules'), temporaryRoot = tmpdir() } = {}) {
	const tarballPath = validateTarballPath(path);
	const extractionRoot = mkdtempSync(join(temporaryRoot, 'svelar-smoke-artifact-'));
	const cleanup = () => rmSync(extractionRoot, { recursive: true, force: true });
	try {
		// Validate/extract a byte-identical owned snapshot; never rewrite the supplied package or version.
		const bytes = readFileSync(tarballPath);
		const snapshotPath = join(extractionRoot, 'artifact.tgz');
		writeFileSync(snapshotPath, bytes, { flag: 'wx', mode: 0o400 });
		const sha256 = createHash('sha256').update(bytes).digest('hex');
		validateArtifactEntries(artifactCommand('tar', ['-tzf', snapshotPath]), artifactCommand('tar', ['-tvzf', snapshotPath]));
		artifactCommand('tar', ['-xzf', snapshotPath, '-C', extractionRoot]);
		const packageRoot = join(extractionRoot, 'package');
		const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
		const { cliPath, cliModule } = validateArtifactManifest(manifest, packageRoot);
		if (existsSync(join(packageRoot, 'node_modules'))) throw new Error('Artifact must not contain a node_modules override.');
		if (!existsSync(dependenciesRoot) || !lstatSync(dependenciesRoot).isDirectory()) throw new Error('Install repository CLI dependencies before using --tarball (generation only; apps install the artifact independently).');
		symlinkSync(dependenciesRoot, join(packageRoot, 'node_modules'), 'dir');
		const versionOutput = stripVTControlCharacters(artifactCommand(process.execPath, [cliPath, '--version'], { cwd: extractionRoot })).trim();
		if (versionOutput !== `Svelar v${manifest.version}`) throw new Error(`Artifact CLI version does not match its manifest (${manifest.version}).`);
		const source = `import { builtinCommandNames } from ${JSON.stringify(pathToFileURL(cliModule).href)}; console.log('ARTIFACT_COMMANDS_JSON', JSON.stringify(typeof builtinCommandNames === 'function' ? builtinCommandNames() : builtinCommandNames));`;
		const registryOutput = artifactCommand(process.execPath, ['--input-type=module'], { cwd: extractionRoot, input: source });
		const lines = registryOutput.split('\n').filter((line) => line.startsWith('ARTIFACT_COMMANDS_JSON '));
		if (lines.length !== 1) throw new Error('Artifact CLI did not expose one built-in command registry.');
		const commandNames = JSON.parse(lines[0].slice('ARTIFACT_COMMANDS_JSON '.length));
		if (!Array.isArray(commandNames) || !commandNames.length || commandNames.some((name) => typeof name !== 'string' || !/^[a-z][a-z0-9:-]*$/.test(name))
			|| new Set(commandNames).size !== commandNames.length || !commandNames.includes('new') || !commandNames.includes('update')) throw new Error('Invalid artifact built-in command registry.');
		return { supplied: true, tarballPath, sha256, packageRoot, cliPath, commandNames, manifest, extractionRoot, cleanup };
	} catch (error) { cleanup(); throw error; }
}

export function prepareSmokeArtifact(tarball, { build = () => {
	section('Building local @beeblock/svelar');
	run('npm', ['run', 'build', '-w', 'packages/svelar'], { cwd: repoRoot });
}, pack = () => { section('Packing local @beeblock/svelar'); return packLocalCore(); }, ...extractionOptions } = {}) {
	if (tarball !== undefined) return extractSmokeArtifact(tarball, extractionOptions);
	build();
	return { supplied: false, tarballPath: pack(), cliPath: join(corePackageRoot, 'dist/cli/bin.js'), cleanup() {} };
}

export function verifySmokeArtifact(artifact) {
	if (artifact?.supplied && createHash('sha256').update(readFileSync(artifact.tarballPath)).digest('hex') !== artifact.sha256) {
		throw new Error('Supplied tarball bytes changed after preflight; refusing mixed-artifact certification.');
	}
}

function prepareHistoricalApp(appDir, env) {
	section(`Installing published baseline ${upgradeFrom}`);
	const packagePath = join(appDir, 'package.json');
	const pkg = JSON.parse(readFileSync(packagePath, 'utf8'));
	pkg.dependencies['@beeblock/svelar'] = upgradeFrom;
	writeFileSync(packagePath, `${JSON.stringify(pkg, null, 2)}\n`);
	run('npm', ['install', '--prefer-online', '--no-audit', '--fund=false'], { cwd: appDir });
	run('npx', ['svelte-kit', 'sync'], { cwd: appDir, env });
	run('npx', ['svelar', 'migrate'], { cwd: appDir, env });
	run('npx', ['svelar', 'seed:run'], { cwd: appDir, env });
	for (const path of ['src/app.ts', 'src/hooks.server.ts', 'src/routes/+layout.svelte']) {
		const content = `${readFileSync(join(appDir, path), 'utf8')}\n${path.endsWith('.svelte') ? '<!-- upgrade customization -->' : '// upgrade customization'}\n`;
		writeFileSync(join(appDir, path), content);
	}
	return { files: snapshotHistoricalSource(appDir), users: readUpgradeUsers(appDir, env) };
}

function snapshotHistoricalSource(appDir) {
	const files = new Map();
	const walk = (directory) => {
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const path = join(directory, entry.name);
			if (entry.isDirectory()) walk(path);
			else if (entry.isFile()) files.set(relative(appDir, path), readFileSync(path));
			else fail(`Historical source is not a regular file: ${path}`);
		}
	};
	walk(join(appDir, 'src'));
	for (const path of ['.env', 'svelar.validation.json']) files.set(path, readFileSync(join(appDir, path)));
	return files;
}

function expectedHistoricalAdapterSource(appDir, path, original) {
	if (!/\.(?:[cm]?[jt]sx?|svelte)$/.test(path)) return original;
	const require = createRequire(join(appDir, 'package.json'));
	const ts = require('typescript');
	const content = original.toString('utf8');
	const edits = [];
	const script = (text, offset) => {
		const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
		for (const node of source.statements) {
			if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)
				|| node.moduleSpecifier.text !== 'sveltekit-superforms/adapters') continue;
			const bindings = node.importClause?.namedBindings;
			if (!bindings || !ts.isNamedImports(bindings)) continue;
			for (const specifier of bindings.elements) {
				const imported = specifier.propertyName ?? specifier.name;
				const replacement = { zod: 'zod4', zodClient: 'zod4Client' }[imported.text];
				if (!replacement) continue;
				let updated = specifier.propertyName ? replacement : `${replacement} as ${specifier.name.text}`;
				if (ts.isStringLiteral(imported)) updated = `${text[imported.getStart(source)]}${replacement}${text[imported.getStart(source)]}`;
				edits.push({ start: offset + imported.getStart(source), end: offset + imported.end, updated });
			}
		}
	};
	if (path.endsWith('.svelte')) {
		const ast = require('svelte/compiler').parse(content, { filename: path, modern: true });
		for (const block of [ast.instance, ast.module]) {
			if (block) script(content.slice(block.content.start, block.content.end), block.content.start);
		}
	} else script(content, 0);
	let updated = content;
	for (const edit of edits.sort((a, b) => b.start - a.start)) {
		updated = updated.slice(0, edit.start) + edit.updated + updated.slice(edit.end);
	}
	return Buffer.from(updated, 'utf8');
}

function assertHistoricalSource(appDir, originals, expected = originals, backups = false) {
	for (const [path, original] of originals) {
		const updated = expected.get(path);
		if (!readFileSync(join(appDir, path)).equals(updated)) fail(`Upgrade changed historical ${path} beyond approved adapter import tokens.`);
		if (backups && !updated.equals(original)) {
			const backup = join(appDir, `${path}.zod4.bak`);
			if (!existsSync(backup) || !readFileSync(backup).equals(original)) fail(`Missing or inexact original Zod migration backup: ${path}.`);
		}
	}
}

function expectedHistoricalCorePlan(appDir, snapshot) {
	const require = createRequire(join(corePackageRoot, 'package.json'));
	const { createJiti } = require('jiti');
	const reference = createJiti(join(corePackageRoot, 'package.json'), { fsCache: false, moduleCache: false })(
		join(corePackageRoot, 'src/cli/CoreScaffoldMigration.ts')
	);
	const compiler = createRequire(join(appDir, 'package.json'))('typescript');
	// The reference planner consumes the preserved phase snapshot, never the CLI's edited source.
	return reference.planCoreScaffoldMigrationFromSource(appDir, compiler, snapshot);
}

function certifyHistoricalCoreMigration(appDir, cliPath, options, original, expected) {
	const before = new Map(expected);
	const plan = expectedHistoricalCorePlan(appDir, before);
	if (plan.errors.length) fail(`Historical core migration requires manual review:\n${plan.errors.join('\n')}`);
	for (const edit of plan.edits) {
		console.log(`Approved historical core tokens: ${edit.path}: ${[...new Set(edit.tokens.map((token) => token.rule))].join(', ')}`);
	}
	run(process.execPath, [cliPath, 'update', '--migrate-core', '--dry-run'], options);
	assertHistoricalSource(appDir, original.files, before);
	if (plan.edits.some((edit) => existsSync(join(appDir, `${edit.path}.core.bak`)))) fail('Core migration dry-run wrote backups.');
	run(process.execPath, [cliPath, 'update', '--migrate-core', '--force'], options);
	for (const edit of plan.edits) {
		expected.set(edit.path, edit.updated);
		const backup = join(appDir, `${edit.path}.core.bak`);
		if (!existsSync(backup) || !readFileSync(backup).equals(edit.original)) fail(`Missing or inexact core phase backup: ${edit.path}`);
	}
	// No exclusions: every original source file must equal the explicit AST-composed expectation.
	assertHistoricalSource(appDir, original.files, expected);
}

function certifyHistoricalUpgrade(appDir, target, env, original) {
	const cliPath = join(appDir, 'node_modules/@beeblock/svelar/dist/cli/bin.js');
	const options = { cwd: appDir, env };
	assertHistoricalSource(appDir, original.files);
	const expected = new Map(original.files);
	if (target.validation === 'zod') {
		for (const [path, content] of original.files) {
			expected.set(path, expectedHistoricalAdapterSource(appDir, path, content));
		}
		const packagePath = join(appDir, 'package.json');
		const manifest = readFileSync(packagePath);
		run(process.execPath, [cliPath, 'update', '--migrate-zod4', '--dry-run'], options);
		assertHistoricalSource(appDir, original.files);
		if (!readFileSync(packagePath).equals(manifest)) fail('Zod migration dry-run modified package.json.');
		if (existsSync(`${packagePath}.zod4.bak`)
			|| [...original.files.keys()].some((path) => existsSync(join(appDir, `${path}.zod4.bak`)))) {
			fail('Zod migration dry-run created a backup.');
		}
		run(process.execPath, [cliPath, 'update', '--migrate-zod4', '--force'], options);
		assertHistoricalSource(appDir, original.files, expected, true);
		if (!readFileSync(packagePath).equals(manifest)) {
			if (!readFileSync(`${packagePath}.zod4.bak`).equals(manifest)) fail('Zod migration package backup is not the exact original.');
			run('npm', ['install', '--prefer-online', '--no-audit', '--fund=false'], options);
		}
	}
	const afterZod = new Map(expected);
	certifyHistoricalCoreMigration(appDir, cliPath, options, original, expected);
	if (target.validation === 'zod') {
		for (const [path, content] of original.files) {
			if (!afterZod.get(path).equals(content) && !readFileSync(join(appDir, `${path}.zod4.bak`)).equals(content)) {
				fail(`Core migration altered the exact historical Zod backup: ${path}`);
			}
		}
	}
	// Missing-only mode is distinct from reviewing/replacing existing user files.
	run(process.execPath, [cliPath, 'update', '--add-missing-user-files', '--category=config', '--dry-run'], options);
	assertHistoricalSource(appDir, original.files, expected);
	run(process.execPath, [cliPath, 'update', '--add-missing-user-files', '--category=config', '--force'], options);
	if (!existsSync(join(appDir, 'src/svelar.d.ts'))) fail('Historical upgrade did not add ambient types through the installed CLI manifest.');
	run(process.execPath, [cliPath, 'update', '--force', '--category=migration'], options);
	assertHistoricalSource(appDir, original.files, expected);
}

function readUpgradeUsers(appDir, env) {
	const cliPath = join(appDir, 'node_modules/@beeblock/svelar/dist/cli/bin.js');
	const result = spawnSync(process.execPath, [cliPath, 'tinker'], {
		cwd: appDir, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 60_000,
		input: 'await (async () => { const { createHash: upgradeHash } = await import("node:crypto"); console.log("UPGRADE_USERS_JSON", JSON.stringify((await User.query().orderBy("id").get()).map(user => ({ id: user.id, fingerprint: upgradeHash("sha256").update(JSON.stringify(user.getAttributes())).digest("hex") })))); })();\n.exit\n',
	});
	const match = result.stdout?.match(/UPGRADE_USERS_JSON (\[[^\r\n]*\])/);
	if (result.status !== 0 || !match) {
		fail(`Upgrade failed to preserve/query seeded users: ${result.stdout}\n${result.stderr}`);
	}
	const users = JSON.parse(match[1]);
	if (!Array.isArray(users) || !users.length) fail('Historical upgrade seed records are missing.');
	return users;
}

function assertUpgradeData(appDir, env, expected) {
	const users = readUpgradeUsers(appDir, env);
	if (JSON.stringify(users) !== JSON.stringify(expected)) fail('Historical upgrade changed existing seeded user records.');
}

function certifyHistoricalLogin(appDir, target, env) {
	section(`Browser login with preserved historical source: ${target.name}`);
	const source = `import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
const require = createRequire(join(process.cwd(), 'package.json'));
const { chromium } = require('@playwright/test');
const baseUrl = ${JSON.stringify(`http://127.0.0.1:${target.port}`)};
const server = spawn('npm', ['run', 'smoke:serve'], { detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { output = (output + chunk.toString()).slice(-6000); });
const exited = new Promise(resolve => server.once('close', resolve));
let browser;
try {
  const deadline = Date.now() + 60000;
  let ready = false;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error('Historical app server exited: ' + output);
    try {
      const response = await fetch(baseUrl + '/login', { signal: AbortSignal.timeout(2000) });
      if (response.ok) { ready = true; break; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  if (!ready) throw new Error('Historical app server never became ready: ' + output);
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const failures = [];
  page.on('pageerror', error => { if (failures.length < 20) failures.push(error.message); });
  page.on('response', response => { if (response.url().startsWith(baseUrl) && response.status() >= 500 && failures.length < 20) failures.push(response.status() + ' ' + response.url()); });
  await page.goto(baseUrl + '/login', { waitUntil: 'domcontentloaded' });
  await page.locator('input[name="email"]').fill('admin@svelar.dev');
  await page.locator('input[name="password"]').fill('admin123');
  await Promise.all([
    page.waitForURL('**/dashboard', { timeout: 15000 }),
    page.getByRole('button', { name: 'Sign In', exact: true }).click(),
  ]);
  await page.getByRole('heading', { name: /^Dashboard$/ }).waitFor({ state: 'visible', timeout: 15000 });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: /^Dashboard$/ }).waitFor({ state: 'visible', timeout: 15000 });
  if (failures.length) throw new Error('Historical browser errors: ' + failures.join('\\n'));
  console.log('Historical seeded login and authenticated reload passed');
} catch (error) {
  throw new Error(String(error) + '\\nHistorical server output:\\n' + output);
} finally {
  try { if (browser) await browser.close(); }
  finally {
    const stop = signal => {
      try {
        if (process.platform === 'win32') server.kill(signal);
        else process.kill(-server.pid, signal);
      } catch (error) { if (error.code !== 'ESRCH') throw error; }
    };
    stop('SIGTERM');
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000))]);
    stop('SIGKILL');
  }
}
`;
	const result = spawnSync(process.execPath, ['--input-type=module'], {
		cwd: appDir, env: { ...process.env, ...env }, input: source, stdio: ['pipe', 'inherit', 'inherit'],
	});
	recordVerificationStep(appDir, 'Historical seeded browser login and authenticated reload', result.status === 0);
	if (result.status !== 0) fail(`Historical browser login failed with exit code ${result.status ?? 'unknown'}.`);
}

function readBuiltinCommandNames() {
	if (typeof smokeArtifact !== 'undefined' && smokeArtifact?.supplied) return smokeArtifact.commandNames;
	const registryPath = join(repoRoot, 'packages/svelar/src/cli/BuiltinCommands.ts');
	const source = readFileSync(registryPath, 'utf8');
	const match = source.match(/export const BUILTIN_COMMANDS[\s\S]*?=\s*\[([\s\S]*?)\];/);
	if (!match) fail(`Could not read built-in command registry from ${registryPath}`);

	const names = [...match[1].matchAll(/\b([A-Z]\w+Command)\b/g)].map((item) => {
		const commandPath = join(repoRoot, 'packages/svelar/src/cli/commands', `${item[1]}.ts`);
		const commandSource = readFileSync(commandPath, 'utf8');
		const name = commandSource.match(/\bname\s*=\s*['"]([^'"]+)['"]/);
		if (!name) fail(`Could not read CLI command name from ${commandPath}`);
		return name[1];
	});

	const duplicates = names.filter((name, index) => names.indexOf(name) !== index);
	if (duplicates.length > 0) fail(`Duplicate CLI command names in registry: ${[...new Set(duplicates)].join(', ')}`);
	return names;
}

export function alignSmokeRuntimeDependencies(pkg, manifest) {
	const { validRange, intersects } = createRequire(join(repoRoot, 'package.json'))('semver');
	const changes = [];
	for (const name of ['bullmq', 'ioredis', 'meilisearch']) {
		const required = manifest.peerDependencies?.[name];
		if (!required || !validRange(required)) throw new Error(`Artifact must declare a valid ${name} peer range.`);
		const current = pkg.dependencies?.[name];
		if (current !== undefined && !validRange(current)) throw new Error(`Review the custom ${name} dependency before certification: ${current}`);
		if (current === undefined || !intersects(current, required)) changes.push({ name, from: current ?? null, to: required });
	}
	pkg.dependencies ??= {};
	for (const change of changes) pkg.dependencies[change.name] = change.to;
	return changes;
}

export function patchAppPackage(appDir, tarballPath, port, manifest = smokeArtifact.manifest ?? JSON.parse(readFileSync(join(corePackageRoot, 'package.json'), 'utf8'))) {
	const packagePath = join(appDir, 'package.json');
	const original = readFileSync(packagePath);
	const pkg = JSON.parse(original.toString('utf8'));
	const localTarball = relative(appDir, tarballPath).replaceAll('\\', '/');

	pkg.dependencies ??= {};
	pkg.scripts ??= {};
	pkg.dependencies['@beeblock/svelar'] = `file:${localTarball}`;
	const sdkChanges = alignSmokeRuntimeDependencies(pkg, manifest);
	if (sdkChanges.length) {
		writeFileSync(`${packagePath}.sdk-upgrade.bak`, original, { flag: 'wx' });
		console.log('Reviewed runtime SDK dependency changes:', JSON.stringify(sdkChanges));
	}
	pkg.scripts['smoke:serve'] = `vite dev --host 127.0.0.1 --port ${port} --strictPort`;
	pkg.scripts['smoke:serve:prod'] = 'node build';

	writeFileSync(packagePath, `${JSON.stringify(pkg, null, 2)}\n`);
	rmSync(join(appDir, 'node_modules', '@beeblock', 'svelar'), { recursive: true, force: true });
}

export function smokeTestFlags(target) {
	// MySQL rebuilds the entire schema in beforeEach. A hook timeout does not cancel in-flight DDL.
	const flags = ['--maxWorkers=1'];
	if (target.ownedDatabase === true && target.db === 'mysql') flags.push('--hookTimeout=90000');
	return flags;
}

export function certificationDatabaseResetOptions(target) {
	if (target.db === 'sqlite') return { refreshDatabase: true };
	if (!['postgres', 'mysql'].includes(target.db) || target.ownedDatabase !== true || target.env?.DB_DRIVER !== target.db) {
		throw new Error('SQL certification resets require a database created by this smoke run; use --services or --pgbouncer.');
	}
	return { refreshDatabase: true, allowDestructiveDatabase: true };
}

function writeCertificationTest(appDir, resetOptions) {
	const testPath = join(appDir, 'tests', 'feature', 'svelar-certification.test.ts');
	writeFileSync(testPath, `${certificationTestSource(!existsSync(join(appDir, 'src/lib/modules')), smokeArtifact.sha256, resetOptions)}\n`);
}

export function installedHttpBudgetChildSource() {
	return `import { readFileSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
const config = JSON.parse(process.env.SVELAR_HTTP_BUDGET_PROOF);
const require = createRequire(config.appManifest);
let redis;
let stage = 'archive-provenance';
try {
const app = JSON.parse(readFileSync(config.appManifest, 'utf8'));
const dependency = app.dependencies?.['@beeblock/svelar'];
if (typeof dependency !== 'string' || !dependency.startsWith('file:')) throw new Error('HTTP proof requires the selected installed archive');
const archive = resolve(dirname(config.appManifest), dependency.slice(5));
const archiveBytes = readFileSync(archive);
const sha256 = createHash('sha256').update(archiveBytes).digest('hex');
if (sha256 !== config.sha256) throw new Error('HTTP proof archive SHA mismatch');
const lock = JSON.parse(readFileSync(resolve(dirname(config.appManifest), 'package-lock.json'), 'utf8'));
const integrity = 'sha512-' + createHash('sha512').update(archiveBytes).digest('base64');
if (lock.packages?.['node_modules/@beeblock/svelar']?.integrity !== integrity) throw new Error('HTTP proof installed lock integrity mismatch');
const coreRoot = dirname(require.resolve('@beeblock/svelar/package.json'));
if (realpathSync(coreRoot) !== resolve(dirname(config.appManifest), 'node_modules/@beeblock/svelar')) throw new Error('HTTP proof refuses a linked core package');
const manifest = JSON.parse(readFileSync(resolve(coreRoot, 'package.json'), 'utf8'));
if (manifest.name !== '@beeblock/svelar') throw new Error('HTTP proof installed identity mismatch');
async function publicEntry(name) {
  const exported = manifest.exports[name];
  const entry = typeof exported === 'string' ? exported : exported?.import;
  if (typeof entry !== 'string' || !entry.startsWith('./')) throw new Error('Missing installed public ESM export');
  const path = realpathSync(resolve(coreRoot, entry));
  const suffix = relative(coreRoot, path);
  if (suffix.startsWith('..' + sep) || suffix === '..') throw new Error('Public export escapes installed core');
  return { module: await import(pathToFileURL(path).href), path };
}
const http = await publicEntry('./http');
const cache = await publicEntry('./cache');
const Redis = require('ioredis');
stage = 'redis-connect';
redis = new Redis(config.redisUrl, { lazyConnect: true, enableOfflineQueue: false, maxRetriesPerRequest: 1, connectTimeout: 3000, commandTimeout: 3000, retryStrategy: null });
redis.on('error', () => {});
  await redis.connect();
  cache.module.Cache.configure({ default: 'proof', stores: { proof: { driver: 'redis', client: redis, prefix: config.prefix } } });
  const client = new http.module.HttpClient({ timeout: 3000, budget: {
    store: cache.module.Cache.store(), namespace: config.phase,
    limits: [{ scope: 'credential', key: 'proof-credential', limit: config.credentialLimit, window: 60 },
      { scope: 'account', key: 'proof-account', limit: config.accountLimit, window: 60 }],
  } }).withHeaders({ 'X-Proof-Pid': String(process.pid) }).retry({ times: config.retry ? 1 : 0, delay: 1, maxDelay: 100, jitter: 'none' });
  const start = new Promise(resolve => process.once('message', resolve));
  process.send({ type: 'ready', pid: process.pid, sha256, httpEntry: http.path, cacheEntry: cache.path });
  await start;
  stage = 'http-attempts';
  const outcomes = await Promise.all(Array.from({ length: config.attempts }, async () => {
    try {
      const response = await client.get(config.url + '/' + config.phase);
      return { status: response.status, allowed: true };
    } catch (error) {
      if (!(error instanceof http.module.HttpBudgetExceededError)) throw error;
      return { allowed: false, retryAfter: Number(error.headers.get('Retry-After')) };
    }
  }));
  process.send({ type: 'result', pid: process.pid, outcomes });
} catch (error) {
  process.exitCode = 1;
  const diagnostic = { stage, name: /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error?.name ?? '') ? error.name : 'Error',
    code: /^[A-Z][A-Z0-9_]{0,63}$/.test(error?.code ?? '') ? error.code : undefined,
    status: Number.isInteger(error?.status) && error.status >= 100 && error.status <= 599 ? error.status : undefined };
  if (process.connected) process.send({ type: 'failure', diagnostic });
} finally {
  try { if (redis?.status === 'ready') await redis.quit(); }
  catch { process.exitCode = 1; if (process.connected) process.send({ type: 'failure', diagnostic: { stage: 'redis-cleanup', name: 'Error' } }); }
  finally { redis?.disconnect(); if (process.connected) process.disconnect(); }
}
`;
}

export function certificationTestSource(flat, artifactSha256 = null, resetOptions = { refreshDatabase: true }) {
		return `import { existsSync, readFileSync, rmSync } from 'node:fs';
		import { createHmac, randomUUID } from 'node:crypto';
		import { spawn } from 'node:child_process';
		import { createServer } from 'node:http';
		import { join, resolve } from 'node:path';
	import { beforeAll, afterAll, describe, expect, it } from 'vitest';
	import { error as kitError, redirect as kitRedirect, isHttpError, isRedirect } from '@sveltejs/kit';
	import { Controller } from '@beeblock/svelar/routing';
	import Redis from 'ioredis';
	import { Broadcast } from '@beeblock/svelar/broadcasting';
	import { Cache } from '@beeblock/svelar/cache';
	import { Connection, Migration, Schema } from '@beeblock/svelar/database';
	import { ApiKeys } from '@beeblock/svelar/api-keys';
	import { Audit, auditable } from '@beeblock/svelar/audit';
	import { WebhookInbox } from '@beeblock/svelar/webhooks';
	import { AuthenticateMiddleware } from '@beeblock/svelar/auth';
	import { Hash } from '@beeblock/svelar/hashing';
	import { Event, EventServiceProvider } from '@beeblock/svelar/events';
	import { container } from '@beeblock/svelar/container';
	import { ErrorHandler, HttpError, ValidationError } from '@beeblock/svelar/errors';
		import { Log } from '@beeblock/svelar/logging';
		import { LogViewer } from '@beeblock/svelar/logging/LogViewer';
		import { Mailer, Mailable } from '@beeblock/svelar/mail';
		import { Notification, Notifier } from '@beeblock/svelar/notifications';
		import { HasUlids, HasUuids, Model, ModelObserver, QueryBuilder, SoftDeletes, TenantModel } from '@beeblock/svelar/orm';
	import { PDF, GeneratePdfJob } from '@beeblock/svelar/pdf';
	import { Search, Searchable } from '@beeblock/svelar/search';
	import { Storage } from '@beeblock/svelar/storage';
	import { Teams } from '@beeblock/svelar/teams';
	import { Permissions } from '@beeblock/svelar/permissions';
	import { createRequestEvent, fakeQueue, useSvelarTest } from '@beeblock/svelar/testing';
	import { ApplicationContext } from '@beeblock/svelar/support';
	import { Job, Queue } from '@beeblock/svelar/queue';
import { MiddlewareStack, RateLimitMiddleware, ThrottleMiddleware } from '@beeblock/svelar/middleware';
import { MemorySessionStore, RedisSessionStore, Session } from '@beeblock/svelar/session';
import { rules, z } from '@beeblock/svelar/validation';
import { User } from '$lib/${flat ? 'models' : 'modules/auth/domain/models'}/User.js';
import { Post } from '$lib/${flat ? 'models' : 'modules/posts/domain/models'}/Post.js';
import { PostController } from '$lib/${flat ? 'controllers' : 'modules/posts/interface/http/controllers'}/PostController.js';
import { PostRepository } from '$lib/${flat ? 'repositories' : 'modules/posts/infrastructure/repositories'}/PostRepository.js';
import { PostResource } from '$lib/${flat ? 'resources' : 'modules/posts/interface/http/resources'}/PostResource.js';
import { PostService } from '$lib/${flat ? 'services' : 'modules/posts/application/services'}/PostService.js';

beforeAll(async () => {
  process.env.APP_KEY ??= 'svelar-certification-app-key';
  process.env.JWT_SECRET ??= process.env.APP_KEY;
  await import('../../src/app.js');
});

afterAll(async () => {
  Event.flush();
  Post.removeObservers();
  await Queue.stop();
  await Cache.close();
  await Connection.disconnect();
});

describe('Svelar release certification', () => {
  useSvelarTest(${JSON.stringify(resetOptions)});

  it('preserves installed Controller native Kit errors/redirects and reports unexpected failures safely', async () => {
    const secret = 'certification-only-private-database-detail';
    class BoundaryController extends Controller {
      async missing() { kitError(404, 'Certification record missing'); }
      async navigate() { kitRedirect(303, '/certification-destination'); }
      async unexpected() { throw new Error(secret); }
    }
    const event = createRequestEvent({ url: 'http://localhost/api/certification-boundaries' });
    const reported: string[] = [];
    ErrorHandler.bindForRequest(event, new ErrorHandler({ debug: false, report: async (error) => {
      await Promise.resolve();
      reported.push(error.message);
    } }));
    const controller = new BoundaryController();
    const missing = await controller.handle('missing')(event).catch((error: unknown) => error);
    expect(isHttpError(missing, 404)).toBe(true);
    expect(missing).toMatchObject({ status: 404, body: { message: 'Certification record missing' } });
    const redirect = await controller.handle('navigate')(event).catch((error: unknown) => error);
    expect(isRedirect(redirect)).toBe(true);
    expect(redirect).toMatchObject({ status: 303, location: '/certification-destination' });
    expect(reported).toEqual([]);
    const response = await controller.handle('unexpected')(event);
    expect(response.status).toBe(500);
    const payload = await response.json();
    expect(payload).toEqual({ message: 'Internal server error', incidentId: expect.stringMatching(/^inc_[0-9a-f-]+$/) });
    expect(JSON.stringify(payload)).not.toContain(secret);
    expect(reported).toEqual([secret]);
  });

  it('isolates tenant and actor context across installed framework subpaths', async () => {
    class ScopedRecord extends TenantModel { static table = 'certification_scoped_records'; }
    class ScopedJob extends Job { async handle() {} }
    await fakeQueue(async (fake) => {
      await Promise.all(['team-a', 'team-b'].map((teamId) =>
        ApplicationContext.run({ actorId: teamId }, () => Teams.runWithTeam(teamId, async () => {
          await Promise.resolve();
          expect(ScopedRecord.query().toSQL().bindings).toContain(teamId);
          await Queue.dispatch(new ScopedJob());
        }))));
      expect(fake.pushed()).toHaveLength(2);
      expect(fake.pushed().map((record) => record.context)).toEqual(expect.arrayContaining([
        expect.objectContaining({ teamId: 'team-a', actorId: 'team-a' }),
        expect.objectContaining({ teamId: 'team-b', actorId: 'team-b' }),
      ]));
    });
    expect(() => ScopedRecord.query().toSQL()).toThrow();
  });

  it('runs the route/controller/request/action/service/repository/model/resource flow', async () => {
    const user = await User.create({
      name: 'Certification Admin',
      email: 'certification-admin@example.com',
      password: 'hashed-password',
      role: 'admin',
    });

    const controller = new PostController();
    const response = await controller.store(createRequestEvent({
      method: 'POST',
      url: 'http://localhost/api/posts',
      headers: { 'content-type': 'application/json' },
      body: {
        title: 'Certification Post',
        body: 'This post is created by the release certification suite.',
        published: true,
      },
      locals: { user: { id: user.id, role: user.role } },
    }));

    expect(response.status).toBe(201);
    const payload = await response.json();
    expect(payload.data).toMatchObject({
      title: 'Certification Post',
      slug: 'certification-post',
      published: true,
      user_id: user.id,
    });

    const repository = new PostRepository();
    const service = new PostService();
    const persisted = await repository.findBySlug('certification-post');
    expect(persisted?.title).toBe('Certification Post');
    expect(await service.findByUser(user.id)).toHaveLength(1);
    expect((await service.findPublished()).map((post: any) => post.slug)).toContain('certification-post');

    const resource = await PostResource.make(persisted).toObject();
    expect(resource.data.slug).toBe('certification-post');
  });

	  it('runs complex query builder paths across the configured database driver', async () => {
    const user = await User.create({
      name: 'Query User',
      email: 'query-user@example.com',
      password: 'hashed-password',
      role: 'user',
    });

    await Post.create({
      title: 'Alpha Certification Query',
      slug: 'alpha-certification-query',
      body: 'Alpha body for query certification.',
      published: true,
      user_id: user.id,
    });
    await Post.create({
      title: 'Beta Certification Query',
      slug: 'beta-certification-query',
      body: 'Beta body for query certification.',
      published: false,
      user_id: user.id,
    });

    const rows = await Post.query()
      .select('posts.*')
      .join('users', 'users.id', '=', 'posts.user_id')
      .where('users.email', 'query-user@example.com')
      .whereNested((query) => {
        query.where('posts.published', true).orWhere('posts.slug', 'beta-certification-query');
      })
      .whereIn('posts.slug', ['alpha-certification-query', 'beta-certification-query'])
      .orderBy('posts.slug', 'asc')
      .get();

    expect(rows.map((post: any) => post.slug)).toEqual([
      'alpha-certification-query',
      'beta-certification-query',
    ]);
    expect(await Post.query().where('user_id', user.id).count()).toBe(2);
    expect(await Post.query().where('published', true).exists()).toBe(true);
	  });

	  it('runs soft deletes and UUID/ULID model identifiers in a generated app', async () => {
	    class CertificationSoftPost extends SoftDeletes(Model) {
	      static table = 'certification_soft_posts';
	      static timestamps = false;
	      static fillable = ['title'];
	    }
	    class CertificationUuidPrimary extends HasUuids(Model) {
	      declare id: string;
	      declare title: string;
	      static table = 'certification_uuid_primaries';
	      static timestamps = false;
	      static fillable = ['title'];
	    }
	    class CertificationUlidPrimary extends HasUlids(Model) {
	      declare id: string;
	      declare title: string;
	      static table = 'certification_ulid_primaries';
	      static timestamps = false;
	      static fillable = ['title'];
	    }
	    class CertificationPublicUuid extends Model {
	      declare id: number;
	      declare uuid: string;
	      static table = 'certification_public_uuids';
	      static timestamps = false;
	      static fillable = ['title'];
	      static uniqueIds = ['uuid'];
	      static uniqueIdType = 'uuid' as const;
	    }
	    class CertificationPublicUlid extends Model {
	      declare id: number;
	      declare ulid: string;
	      static table = 'certification_public_ulids';
	      static timestamps = false;
	      static fillable = ['title'];
	      static uniqueIds = ['ulid'];
	      static uniqueIdType = 'ulid' as const;
	    }

	    const schema = new Schema();
	    await schema.createTable('certification_soft_posts', (table) => {
	      table.increments('id');
	      table.string('title');
	      table.softDeletes();
	    });
	    await schema.createTable('certification_uuid_primaries', (table) => {
	      table.uuid('id').primary();
	      table.string('title');
	    });
	    await schema.createTable('certification_ulid_primaries', (table) => {
	      table.ulid('id').primary();
	      table.string('title');
	    });
	    await schema.createTable('certification_public_uuids', (table) => {
	      table.increments('id');
	      table.uuid('uuid').unique();
	      table.string('title');
	    });
	    await schema.createTable('certification_public_ulids', (table) => {
	      table.increments('id');
	      table.ulid('ulid').unique();
	      table.string('title');
	    });

	    const live = await CertificationSoftPost.create({ title: 'Live soft-delete row' });
	    const trashed = await CertificationSoftPost.create({ title: 'Trashed soft-delete row' });
	    await trashed.delete();
	    expect(trashed.trashed()).toBe(true);
	    expect(await CertificationSoftPost.count()).toBe(1);
	    expect(await CertificationSoftPost.withTrashed().count()).toBe(2);
	    expect(await CertificationSoftPost.onlyTrashed().count()).toBe(1);
	    await trashed.restore();
	    expect(await CertificationSoftPost.count()).toBe(2);
	    await live.forceDelete();
	    expect(await CertificationSoftPost.withTrashed().count()).toBe(1);

	    const uuidPrimary = await CertificationUuidPrimary.create({ title: 'UUID primary' });
	    const ulidPrimary = await CertificationUlidPrimary.create({ title: 'ULID primary' });
	    expect(rules.uuidv7().safeParse(uuidPrimary.id).success).toBe(true);
	    expect(rules.ulid().safeParse(ulidPrimary.id).success).toBe(true);
	    expect((await CertificationUuidPrimary.find(uuidPrimary.id))?.title).toBe('UUID primary');
	    expect((await CertificationUlidPrimary.find(ulidPrimary.id))?.title).toBe('ULID primary');

	    const publicUuid = await CertificationPublicUuid.create({ title: 'Public UUID' });
	    const publicUlid = await CertificationPublicUlid.create({ title: 'Public ULID' });
	    expect(publicUuid.id).toBe(1);
	    expect(publicUlid.id).toBe(1);
	    expect(rules.uuidv7().safeParse(publicUuid.uuid).success).toBe(true);
	    expect(rules.ulid().safeParse(publicUlid.ulid).success).toBe(true);
	    const routeParams = z.object({ uuid: rules.uuidv7(), ulid: rules.ulid() });
	    expect(routeParams.safeParse({ uuid: publicUuid.uuid, ulid: publicUlid.ulid }).success).toBe(true);
	  });

	  it('runs API key Bearer authentication through generated app auth middleware', async () => {
	    const { auth } = await import('../../src/app.js');
	    const user = await User.create({
	      name: 'API Key Certification User',
	      email: 'api-key-certification-user@example.com',
	      password: 'hashed-password',
	      role: 'user',
	    });

	    const { plainTextKey, record } = await ApiKeys.create({
	      name: 'Certification API Key',
	      userId: user.id,
	      permissions: ['certification:read'],
	    });

	    expect(plainTextKey).toMatch(/^sk_/);
	    expect(record.key).not.toBe(plainTextKey);
	    expect(await ApiKeys.hasPermission(plainTextKey, 'certification:read')).toBe(true);
	    expect(await ApiKeys.hasPermission(plainTextKey, 'certification:write')).toBe(false);

	    const resolved = await auth.resolveFromApiToken(plainTextKey);
	    expect(resolved?.id).toBe(user.id);

	    const middleware = new AuthenticateMiddleware(auth);
	    const ctx = {
	      event: createRequestEvent({
	        method: 'GET',
	        url: 'http://localhost/api/certification',
	        headers: { authorization: \`Bearer \${plainTextKey}\` },
	      }),
	      params: {},
	      locals: {},
	    };

	    let nextCalled = false;
	    await middleware.handle(ctx as any, async () => {
	      nextCalled = true;
	    });

	    expect(nextCalled).toBe(true);
	    expect(ctx.event.locals.user?.id).toBe(user.id);
	  });

  it('preserves service-account restrictions during atomic API key rotation', async () => {
    await ApplicationContext.run({}, async () => {
    ApiKeys.configure({ driver: 'database' });
    const original = await ApiKeys.createServiceAccount({
      name: 'Rotation certification', teamId: 'certification-team',
      actorId: 'certification-actor', expiresIn: 300,
      permissions: ['certification:read'], allowedIps: ['203.0.113.4'],
    });
    const rotations = await Promise.all([ApiKeys.rotate(original.record.id), ApiKeys.rotate(original.record.id)]);
    const winners = rotations.filter((result) => result !== null);
    expect(winners).toHaveLength(1);
    const rotated = winners[0];
    if (!rotated) throw new Error('API key rotation did not produce a replacement');
    expect(rotated.record).toMatchObject({
      expiresAt: original.record.expiresAt, teamId: original.record.teamId,
      actorId: original.record.actorId, serviceAccountId: original.record.serviceAccountId,
      permissions: original.record.permissions, allowedIps: original.record.allowedIps,
    });
    expect(await ApiKeys.validate(original.plainTextKey, { consumeRateLimit: false })).toBeNull();
    expect(await ApiKeys.validate(rotated.plainTextKey, { ip: '203.0.113.4', consumeRateLimit: false })).not.toBeNull();
    await ApiKeys.disable(rotated.record.id);
    const disabled = await new QueryBuilder('api_keys').where('id', rotated.record.id).first();
    const disabledRotation = await ApiKeys.rotate(rotated.record.id);
    expect(disabledRotation).not.toBeNull();
    if (!disabledRotation) throw new Error('Disabled API key rotation did not produce a replacement');
    expect(disabledRotation.record.disabledAt).toBe(Number(disabled?.disabled_at));
    expect(await ApiKeys.validate(disabledRotation.plainTextKey, { ip: '203.0.113.4', consumeRateLimit: false })).toBeNull();
    });
  });

  it('captures signed incoming webhooks once per tenant under concurrency', async () => {
    WebhookInbox.configure({ driver: 'database' });
    const source = 'certification-incoming';
    const rawBody = JSON.stringify({ event: 'updated' });
    const secret = 'certification-webhook-secret';
    const input = {
      source, rawBody, tenantId: 'certification-team-a', idempotencyKey: 'provider-event-123',
      headers: { 'x-webhook-signature': createHmac('sha256', secret).update(rawBody).digest('hex') },
      verifier: WebhookInbox.hmacVerifier(secret),
    };
    const captured = await Promise.all(Array.from({ length: 8 }, () => WebhookInbox.receive(input)));
    expect(new Set(captured.map((result) => result.entry.id)).size).toBe(1);
    expect(captured.filter((result) => !result.duplicate)).toHaveLength(1);
    const other = await WebhookInbox.receive({ ...input, tenantId: 'certification-team-b' });
    const global = await WebhookInbox.receive({ ...input, tenantId: undefined });
    expect(new Set([captured[0].entry.id, other.entry.id, global.entry.id]).size).toBe(3);
    expect(other.entry.tenantId).toBe('certification-team-b');
    await expect(WebhookInbox.receive({ ...input, headers: { 'x-webhook-signature': 'invalid' } })).rejects.toThrow('Invalid webhook signature');
    expect(await new QueryBuilder('webhook_inbox_entries').where('source', source).count()).toBe(3);
  });

  it('executes installed structured JSON and window queries with tenant and driver boundaries', async () => {
    class CreateStructuredQueryRecords extends Migration {
      async up() {
        await this.schema.createTable('certification_json_window_records', (table) => {
          table.increments('id');
          table.string('team_id');
          table.integer('visible');
          table.integer('amount');
          table.json('metadata');
          table.json('tags').nullable();
          table.softDeletes();
        });
      }
      async down() { await this.schema.dropTableIfExists('certification_json_window_records'); }
    }
    class StructuredQueryRecord extends TenantModel {
      static table = 'certification_json_window_records';
      static timestamps = false;
      static softDeletes = true;
    }
    StructuredQueryRecord.addGlobalScope('visible', (query) => query.where('visible', 1));
    await new CreateStructuredQueryRecords().up();
    await new QueryBuilder(StructuredQueryRecord.table).insertMany([
      { team_id: 'structured-a', visible: 1, amount: 10, metadata: '{"ready":true}', tags: '["one","two"]', deleted_at: null },
      { team_id: 'structured-a', visible: 1, amount: 20, metadata: '{"ready":false}', tags: '[]', deleted_at: null },
      { team_id: 'structured-b', visible: 1, amount: 999, metadata: '{"ready":true}', tags: '[]', deleted_at: null },
      { team_id: 'structured-a', visible: 0, amount: 888, metadata: '{"ready":true}', tags: '[]', deleted_at: null },
      { team_id: 'structured-a', visible: 1, amount: 777, metadata: '{"ready":true}', tags: '[]', deleted_at: '2026-01-01' },
      { team_id: 'structured-a', visible: 1, amount: 15, metadata: '{}', tags: '{}', deleted_at: null },
      { team_id: 'structured-a', visible: 1, amount: 30, metadata: '{}', tags: null, deleted_at: null },
      { team_id: 'structured-a', visible: 1, amount: 40, metadata: '{}', tags: 'null', deleted_at: null },
    ]);
    const ids = (rows: StructuredQueryRecord[]) => rows.map((row) => Number(row.getAttribute('id')));
    const scoped = () => StructuredQueryRecord.forTenant('structured-a');
    expect(ids(await scoped().whereJsonLength('tags', 0).get())).toEqual([2]);
    expect(ids(await scoped().whereJsonLength('tags', 2).orWhereJsonLength('tags', 0).orderBy('id').get())).toEqual([1, 2]);
    const window = scoped().select('id').selectRaw('? as marker', ['installed-marker'])
      .selectWindow('ordinal', { function: 'row_number', orderBy: [{ column: 'amount' }, { column: 'id' }] })
      .selectWindow('running', { function: 'sum', column: 'amount', orderBy: [{ column: 'amount' }, { column: 'id' }], frame: 'running' })
      .selectWindow('partition_count', { function: 'count', column: '*' })
      .whereJsonLength('tags', '>=', 0).orderBy('id');
    const before = window.toSQL();
    const rows = await window.get();
    expect(rows.map((row) => ['id', 'ordinal', 'running', 'partition_count'].map((key) => Number(row.getAttribute(key))))).toEqual([[1, 1, 10, 2], [2, 2, 30, 2]]);
    expect(rows.every((row) => row.getAttribute('marker') === 'installed-marker')).toBe(true);
    expect(window.clone().toSQL()).toEqual(before);
    if (Connection.getDriver() === 'postgres') {
      expect(ids(await scoped().whereJsonContains('metadata', { ready: true }).get())).toEqual([1]);
      expect(ids(await scoped().whereJsonContainsKey('metadata', 'ready').orderBy('id').get())).toEqual([1, 2]);
      expect(ids(await scoped().whereJsonDoesntContainKey('metadata', 'ready').orderBy('id').get())).toEqual([6, 7, 8]);
      expect(ids(await scoped().whereJsonContainsKey('metadata', "ready' OR 1=1 -- ?").get())).toEqual([]);
      const raw = await Connection.raw('SELECT id FROM certification_json_window_records WHERE metadata::jsonb ? ? AND team_id = ? AND visible = ? AND deleted_at IS NULL ORDER BY id', ['ready', 'structured-a', 1]);
      expect(raw.map((row: any) => Number(row.id))).toEqual([1, 2]);
    } else {
      const query = scoped();
      const original = query.toSQL();
      expect(() => query.whereJsonContains('metadata', { ready: true })).toThrow('requires PostgreSQL');
      expect(() => query.whereJsonContainsKey('metadata', 'ready')).toThrow('requires PostgreSQL');
      expect(query.toSQL()).toEqual(original);
    }
  });

  it('persists find-or-create models with tenant scopes, casts, IDs and observer diffs', async () => {
    class CreateHelperRecords extends Migration {
      async up() {
        await this.schema.createTable('certification_helper_records', (table) => {
          table.uuid('record_key').primary();
          table.string('team_id');
          table.string('slug');
          table.string('title');
          table.json('payload').nullable();
          table.boolean('is_admin').default(false);
          table.timestamps();
          table.softDeletes();
          table.uniqueIndex(['team_id', 'slug']);
        });
      }
      async down() { await this.schema.dropTableIfExists('certification_helper_records'); }
    }
    class HelperRecord extends HasUuids(TenantModel) {
      static table = 'certification_helper_records';
      static primaryKey = 'record_key';
      static uniqueIds = ['record_key'];
      static softDeletes = true;
      static fillable = ['slug', 'title', 'payload'];
      static casts = { payload: 'json' as const };
    }
    await new CreateHelperRecords().up();
    await Teams.runWithTeam('helper-team-a', () => HelperRecord.create({ slug: 'decoy', title: 'Untouched' }));
    const foreign = await Teams.runWithTeam('helper-team-b', () => HelperRecord.create({ slug: 'lifecycle', title: 'Foreign' }));
    const calls: string[] = [];
    let changes: Record<string, any> = {};
    HelperRecord.observe({
      creating() { calls.push('creating'); },
      created() { calls.push('created'); },
      updating() { calls.push('updating'); },
      updated(model) { calls.push('updated'); changes = model.getChanges(); },
      saving() { calls.push('saving'); },
      saved() { calls.push('saved'); },
    });
    auditable(HelperRecord);
    try {
      await ApplicationContext.run({ userId: 'helper-actor', actorId: 'helper-actor', correlationId: 'helper-correlation' }, () => Teams.runWithTeam('helper-team-a', async () => {
        const query = HelperRecord.forTenant('helper-team-a').where('slug', 'decoy').orWhere('slug', 'lifecycle');
        const original = query.toSQL();
        const record = await query.firstOrCreate({ slug: 'lifecycle' }, {
          title: 'Created', payload: { step: 1 }, is_admin: true,
        });
        expect(record.getAttribute('record_key')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        expect(record.getAttribute('team_id')).toBe('helper-team-a');
        expect(record.getAttribute('payload')).toEqual({ step: 1 });
        expect(record.getAttribute('is_admin')).toBeUndefined();
        expect(record.getAttribute('created_at')).toBeTruthy();
        expect(calls).toEqual(['creating', 'saving', 'created', 'saved']);
        const createdAudit = await Audit.forModel(HelperRecord.name, record.getAttribute('record_key'));
        expect(createdAudit).toHaveLength(1);
        expect(createdAudit[0]).toMatchObject({ action: 'created', modelId: record.getAttribute('record_key'), newValues: { title: 'Created' } });
        calls.length = 0;
        const unchanged = await query.firstOrCreate({ slug: 'lifecycle' }, { title: 'Ignored' });
        expect(unchanged.getAttribute('title')).toBe('Created');
        expect(calls).toEqual([]);
        expect(await Audit.forModel(HelperRecord.name, record.getAttribute('record_key'))).toHaveLength(1);
        const updated = await query.select('title').updateOrCreate({ slug: 'lifecycle' }, {
          title: 'Updated', payload: { step: 2 }, is_admin: true,
        });
        expect(updated.getAttribute('record_key')).toBe(record.getAttribute('record_key'));
        expect(updated.getAttribute('payload')).toEqual({ step: 2 });
        expect(changes.title).toBe('Updated');
        expect(changes).not.toHaveProperty('is_admin');
        expect(calls).toEqual(['updating', 'saving', 'updated', 'saved']);
        const updatedAudit = await Audit.forModel(HelperRecord.name, record.getAttribute('record_key'));
        expect(updatedAudit).toHaveLength(2);
        expect(updatedAudit).toEqual(expect.arrayContaining([
          expect.objectContaining({ action: 'created', newValues: expect.objectContaining({ title: 'Created' }) }),
          expect.objectContaining({ action: 'updated', oldValues: expect.objectContaining({ title: 'Created' }), newValues: expect.objectContaining({ title: 'Updated' }) }),
        ]));
        expect(updatedAudit.every((entry) => entry.userId === 'helper-actor' && entry.metadata?.actorId === 'helper-actor'
          && entry.metadata?.teamId === 'helper-team-a' && entry.metadata?.correlationId === 'helper-correlation')).toBe(true);
        expect((await HelperRecord.where('slug', 'decoy').first())?.getAttribute('title')).toBe('Untouched');
        query.select('*');
        expect(query.toSQL()).toEqual(original);
        await expect(query.updateOrCreate({ slug: 'lifecycle' }, { team_id: 'helper-team-b' })).rejects.toThrow('different tenant');
        await expect(HelperRecord.withTrashed().upsert({
          record_key: record.getAttribute('record_key'), slug: 'lifecycle', title: 'Invalid conflict',
        }, ['slug'], ['title'])).rejects.toThrow('conflict columns');
        await HelperRecord.withTrashed().upsert({
          record_key: record.getAttribute('record_key'), slug: 'lifecycle', title: 'Own bulk update',
        }, ['team_id', 'slug'], ['title']);
        expect((await HelperRecord.find(record.getAttribute('record_key')))?.getAttribute('title')).toBe('Own bulk update');
        expect(calls).toEqual(['updating', 'saving', 'updated', 'saved']);
        expect(await Audit.forModel(HelperRecord.name, record.getAttribute('record_key'))).toHaveLength(2);
        const attack = HelperRecord.withTrashed().upsert({
          record_key: foreign.getAttribute('record_key'), slug: 'foreign-key-collision', title: 'Attack',
        }, ['team_id', 'slug'], ['title']);
        if (Connection.getDriver() === 'mysql') await attack;
        else await expect(attack).rejects.toThrow();
        await updated.delete();
      }));
      const trashed = await HelperRecord.forTenant('helper-team-a').withTrashed().updateOrCreate(
        { slug: 'lifecycle' }, { title: 'Updated while trashed' },
      );
      expect(trashed.getAttribute('deleted_at')).toBeTruthy();
      expect((await HelperRecord.withoutTenantScope().withTrashed().where('team_id', 'helper-team-a').where('slug', 'lifecycle').first())?.getAttribute('title')).toBe('Updated while trashed');
      await Teams.runWithTeam('helper-team-b', async () => {
        expect(await HelperRecord.count()).toBe(1);
        expect((await HelperRecord.first())?.getAttribute('title')).toBe('Foreign');
      });
    } finally { HelperRecord.removeObservers(); }
  });

  it('arbitrates concurrent helper creation and recovers inside an outer transaction', async () => {
    class CreateHelperRaces extends Migration {
      async up() {
        await this.schema.createTable('certification_helper_races', (table) => {
          table.increments('id');
          table.string('slug').unique();
          table.string('title');
        });
      }
      async down() { await this.schema.dropTableIfExists('certification_helper_races'); }
    }
    class HelperRace extends Model {
      static table = 'certification_helper_races';
      static timestamps = false;
      static fillable = ['slug', 'title'];
    }
    await new CreateHelperRaces().up();
    let arrived = 0;
    let release!: () => void;
    const bothReady = new Promise<void>((resolve) => { release = resolve; });
    let created = 0;
    HelperRace.observe({
      async creating() { if (++arrived === 2) release(); await bothReady; },
      created() { created++; },
    });
    try {
      const records = await Promise.all([
        HelperRace.query().firstOrCreate({ slug: 'race' }, { title: 'First' }),
        HelperRace.query().firstOrCreate({ slug: 'race' }, { title: 'Second' }),
      ]);
      expect(records[0].getAttribute('id')).toBe(records[1].getAttribute('id'));
      expect(await HelperRace.count()).toBe(1);
      expect(created).toBe(1);
      HelperRace.removeObservers();
      HelperRace.observe({
        async creating(model) {
          if (model.getAttribute('slug') === 'outer-race') {
            await new QueryBuilder(HelperRace.table).insert({ slug: 'outer-race', title: 'Winner' });
          }
        },
        created() { created++; },
      });
      await Connection.transaction(async () => {
        const winner = await HelperRace.query().firstOrCreate({ slug: 'outer-race' }, { title: 'Loser' });
        expect(winner.getAttribute('title')).toBe('Winner');
        expect(created).toBe(1);
        await HelperRace.create({ slug: 'after-conflict', title: 'Transaction still usable' });
      });
      expect(await HelperRace.count()).toBe(3);
      const distinct = await Promise.all(['identity-a', 'identity-b'].map((slug) =>
        HelperRace.query().firstOrCreate({ slug }, { title: slug })));
      expect(new Set(distinct.map((record) => record.getAttribute('id'))).size).toBe(2);
      for (const record of distinct) {
        expect((await HelperRace.find(record.getAttribute('id')))?.getAttribute('title')).toBe(record.getAttribute('title'));
      }
    } finally { HelperRace.removeObservers(); }
  });

	  it('runs generated hook CSRF protections for API routes', async () => {
	    const { handle } = await import('../../src/hooks.server.js');
	    const { auth } = await import('../../src/app.js');
	    const user = await User.create({ name: 'CSRF credential fixture', email: 'csrf-credential@example.test', password: await Hash.make('csrf-fixture-password'), role: 'user' });
	    const pair = await auth.attemptJwt({ email: user.email, password: 'csrf-fixture-password' });
	    expect(pair).not.toBeNull();

	    async function request(path: string, options: any = {}) {
	      return handle({
	        event: createRequestEvent({
	          method: options.method ?? 'POST',
	          url: \`http://localhost\${path}\`,
	          headers: options.headers ?? {},
	          body: options.body,
	        }),
	        resolve: async () => new Response('ok'),
	      });
	    }

	    expect((await request('/api/certification')).status).toBe(419);
	    expect((await request('/api/certification', {
	      headers: { authorization: 'Bearer api-token' },
	    })).status).toBe(401);
	    expect((await request('/api/certification', {
	      headers: { authorization: 'Bearer ' + pair!.token, origin: 'http://machine.example' },
	    })).status).toBe(200);
	    expect((await request('/api/internal/broadcast')).status).toBe(200);
	    for (const path of ['/api/internal/other', '/api/internal/broadcast-evil', '/api/internal/broadcast/child', '/api/webhooks/stripe', '/api/webhooks/incoming-evil']) {
	      expect((await request(path)).status).toBe(419);
	    }
	    expect((await request('/api/webhooks/incoming/provider')).status).toBe(200);
	    expect((await request('/api/certification', {
	      headers: { origin: 'http://evil.example' },
	    })).status).toBe(403);
	  });

	  it('runs auth recovery token flows through generated app migrations', async () => {
	    const { auth } = await import('../../src/app.js');
	    const secret = process.env.JWT_SECRET ?? process.env.APP_KEY;
	    if (!secret) throw new Error('APP_KEY or JWT_SECRET is required for auth recovery certification');
	    const hashToken = (token: string) => createHmac('sha256', secret).update(token).digest('hex');

	    const user = await User.create({
	      name: 'Recovery Certification User',
	      email: 'recovery-certification@example.com',
	      password: 'old-password',
	      role: 'user',
	    });

	    await new QueryBuilder('password_resets').insert({
	      email: 'recovery-certification@example.com',
	      token: hashToken('reset-certification-token'),
	      expires_at: new Date(Date.now() + 60_000).toISOString(),
	      created_at: new Date().toISOString(),
	    });
	    expect(await auth.resetPassword('wrong-token', 'recovery-certification@example.com', 'new-password')).toBe(false);
	    expect(await auth.resetPassword('reset-certification-token', 'recovery-certification@example.com', 'new-password')).toBe(true);
	    expect(await auth.attempt({ email: 'recovery-certification@example.com', password: 'new-password' })).not.toBeNull();

	    await new QueryBuilder('email_verifications').insert({
	      user_id: user.id,
	      token: hashToken('verify-certification-token'),
	      expires_at: new Date(Date.now() + 60_000).toISOString(),
	      created_at: new Date().toISOString(),
	    });
	    expect(await auth.verifyEmail('wrong-token', user.id)).toBe(false);
	    expect(await auth.verifyEmail('verify-certification-token', user.id)).toBe(true);
	    expect(await auth.verifyEmail('verify-certification-token', user.id)).toBe(false);

	    await new QueryBuilder('otp_codes').insert({
	      email: 'recovery-certification@example.com',
	      code: hashToken('123456'),
	      purpose: 'login',
	      expires_at: new Date(Date.now() + 60_000).toISOString(),
	      created_at: new Date().toISOString(),
	      used_at: null,
	    });
	    expect(await auth.verifyOtp('recovery-certification@example.com', '000000')).toBeNull();
	    expect(await auth.verifyOtp('recovery-certification@example.com', '123456')).not.toBeNull();
	    expect(await auth.verifyOtp('recovery-certification@example.com', '123456')).toBeNull();
	  });

	  it('runs Teams roles, members, and invitation lifecycle through generated app migrations', async () => {
	    const owner = await User.create({
	      name: 'Team Owner',
	      email: 'team-owner-certification@example.com',
	      password: 'hashed-password',
	      role: 'admin',
	    });
	    const member = await User.create({
	      name: 'Team Member',
	      email: 'team-member-certification@example.com',
	      password: 'hashed-password',
	      role: 'user',
	    });
	    const invitee = await User.create({
	      name: 'Team Invitee',
	      email: 'team-invitee-certification@example.com',
	      password: 'hashed-password',
	      role: 'user',
	    });

	    const team = await Teams.create({ name: 'Certification Team', ownerId: owner.id });
	    const duplicate = await Teams.create({ name: 'Certification Team', ownerId: owner.id });
	    expect(team.slug).toBe('certification-team');
	    expect(duplicate.slug).toBe('certification-team-2');
	    expect(await Teams.hasRole(team.id, owner.id, 'owner')).toBe(true);

	    await Teams.addMember(team.id, member.id, 'admin');
	    expect(await Teams.hasRole(team.id, member.id, 'admin')).toBe(true);
	    expect(await Teams.updateMemberRole(team.id, owner.id, 'admin')).toBe(false);
	    expect(await Teams.removeMember(team.id, owner.id)).toBe(false);

	    await expect(Teams.addMember(team.id, invitee.id, 'editor')).rejects.toThrow('Invalid team role');
	    const invitation = await Teams.invite(team.id, 'team-invitee-certification@example.com', 'viewer');
	    expect(await Teams.getPendingInvitations(team.id)).toHaveLength(1);
	    expect(await Teams.acceptInvitation(invitation.token, invitee.id)).toBe(true);
	    expect(await Teams.acceptInvitation(invitation.token, member.id)).toBe(false);
	    expect(await Teams.hasRole(team.id, invitee.id, 'viewer')).toBe(true);
	    expect(await Teams.getPendingInvitations(team.id)).toHaveLength(0);

        const role = await Permissions.createRole({ name: 'certification-editor' });
        const permission = await Permissions.createPermission({ name: 'certification.cards.write' });
        const grants = Permissions.forTeam(team.id);
        for (let attempt = 0; attempt < 2; attempt++) {
          await grants.giveRolePermission(role.id, permission.id);
          await grants.assignRole('User', member.id, role.id);
          await grants.giveModelPermission('User', invitee.id, permission.id);
        }
        expect(await grants.modelHasPermission('User', member.id, permission.name)).toBe(true);
        expect(await grants.modelHasPermission('User', invitee.id, permission.name)).toBe(true);
        expect(await Permissions.forTeam(duplicate.id).modelHasPermission('User', member.id, permission.name)).toBe(false);
        expect(await grants.getModelRoles('User', member.id)).toHaveLength(1);
	  });

	  it('runs PostgreSQL through PgBouncer and records pg_stat_statements when configured', async () => {
	    if (!process.env.PGBOUNCER_CERTIFICATION) return;

	    expect(Connection.getDriver()).toBe('postgres');

	    const extensions = await Connection.raw(
	      "SELECT extname FROM pg_extension WHERE extname = 'pg_stat_statements'"
	    );
	    expect(extensions).toHaveLength(1);

	    // Constants and aliases alone don't distinguish a query from a readiness SELECT 1.
	    const probeCalls = async () => {
	      const [stats] = await Connection.raw(
	        "SELECT COALESCE(SUM(calls), 0) AS calls FROM pg_stat_statements WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database()) AND query LIKE 'SELECT pg_backend_pid() AS svelar_pgbouncer_certification,%'"
	      );
	      return Number(stats.calls);
	    };
	    const before = await probeCalls();
	    const [probe] = await Connection.raw('SELECT pg_backend_pid() AS svelar_pgbouncer_certification, current_database(), current_user');
	    expect(Number(probe.svelar_pgbouncer_certification)).toBeGreaterThan(0);
	    expect(await probeCalls()).toBeGreaterThan(before);
	  });

	  it('runs model observer lifecycles and EventServiceProvider wiring', async () => {
	    const user = await User.create({
	      name: 'Observer User',
	      email: 'observer-user@example.com',
	      password: 'hashed-password',
	      role: 'user',
	    });

	    const observed: string[] = [];
	    Post.removeObservers();
	    class CertificationPostObserver extends ModelObserver {
	      creating(model: any) { observed.push('creating:' + model.slug); }
	      created(model: any) { observed.push('created:' + model.slug); }
	      saving(model: any) { observed.push('saving:' + model.slug); }
	      saved(model: any) { observed.push('saved:' + model.slug); }
	      updating(model: any) { observed.push('updating:' + model.slug); }
	      updated(model: any) { observed.push('updated:' + model.slug); }
	      deleting(model: any) { observed.push('deleting:' + model.slug); }
	      deleted(model: any) { observed.push('deleted:' + model.slug); }
	    }
	    Post.observe(new CertificationPostObserver());

	    const heard: string[] = [];
	    Event.listen('post.created.certification', (post: any) => {
	      heard.push(post.slug);
	    });

    const post = await Post.create({
      title: 'Observed Certification Post',
      slug: 'observed-certification-post',
      body: 'Observer body for release certification.',
      published: true,
      user_id: user.id,
	    });
	    await Event.emit('post.created.certification', post);
	    await post.update({ title: 'Observed Certification Post Updated' });
	    await post.delete();

	    expect(observed).toEqual([
	      'creating:observed-certification-post',
	      'saving:observed-certification-post',
	      'created:observed-certification-post',
	      'saved:observed-certification-post',
	      'updating:observed-certification-post',
	      'saving:observed-certification-post',
	      'updated:observed-certification-post',
	      'saved:observed-certification-post',
	      'deleting:observed-certification-post',
	      'deleted:observed-certification-post',
	    ]);
	    expect(heard).toContain('observed-certification-post');

	    Post.removeObservers();
	    Event.flush();

	    const providerObserved: string[] = [];
	    const providerHeard: string[] = [];
	    class ProviderPostObserver extends ModelObserver {
	      created(model: any) { providerObserved.push(model.slug); }
	    }
	    class ProviderPostListener {
	      async handle(post: any): Promise<void> {
	        providerHeard.push(post.slug);
	      }
	    }
	    class CertificationEventServiceProvider extends EventServiceProvider {
	      protected listen = {
	        'post.provider.certification': [ProviderPostListener],
	      };
	      protected observers = {
	        Post: [ProviderPostObserver],
	      };
	    }

	    EventServiceProvider.registerModel(Post);
	    await new CertificationEventServiceProvider(container).boot();

	    const providerPost = await Post.create({
	      title: 'Provider Observed Certification Post',
	      slug: 'provider-observed-certification-post',
	      body: 'Provider observer body for release certification.',
	      published: true,
	      user_id: user.id,
	    });
	    await Event.emit('post.provider.certification', providerPost);

	    expect(providerObserved).toEqual(['provider-observed-certification-post']);
	    expect(providerHeard).toEqual(['provider-observed-certification-post']);
	  });

	  it('runs file logging, LogViewer query/stats, and live tailing', async () => {
	    await LogViewer.clear();
	    const logPath = join(process.cwd(), 'storage', 'logs', 'certification.log');
	    rmSync(logPath, { force: true });

	    Log.configure({
	      default: 'file',
	      channels: {
	        file: { driver: 'file', path: logPath, level: 'info', format: 'json' },
	        audit: { driver: 'null', level: 'warn' },
	      },
	    });

	    const tailed: string[] = [];
	    const unsubscribe = LogViewer.tail((entry) => {
	      tailed.push(entry.message);
	    }, { level: 'warn', channel: 'file', cursor: 0 });

	    await Log.debug('debug should be filtered from certification logs');
	    await Log.info('certification log persisted', { requestId: 'cert-log-1' });
	    await Log.warn('certification warning tailed', { requestId: 'cert-log-2' });
	    await waitUntil(() => tailed.includes('certification warning tailed'), 10_000);
	    unsubscribe();
	    await Log.error('certification error persisted', { requestId: 'cert-log-3' });

	    await waitUntil(() => {
	      if (!existsSync(logPath)) return false;
	      const contents = readFileSync(logPath, 'utf8');
	      return contents.includes('certification log persisted')
	        && contents.includes('certification warning tailed')
	        && contents.includes('certification error persisted')
	        && !contents.includes('debug should be filtered');
	    }, 10_000);

	    const fileLogs = await LogViewer.query({ channel: 'file', search: 'certification', limit: 10 });
	    expect(fileLogs.map((entry) => entry.message)).toEqual([
	      'certification log persisted',
	      'certification warning tailed',
	      'certification error persisted',
	    ]);
	    expect(tailed).toEqual(['certification warning tailed']);

	    const stats = await LogViewer.getStats();
	    expect(stats.totalEntries).toBe(3);
	    expect(stats.byLevel.info).toBe(1);
	    expect(stats.byLevel.warn).toBe(1);
	    expect(stats.byLevel.error).toBe(1);
	    expect(stats.byChannel.file).toBe(3);

	    const recentErrors = await LogViewer.getRecentErrors(5);
	    expect(recentErrors[0].message).toBe('certification error persisted');
	  });

		  it('runs exception handling, reporting, validation payloads, and middleware recovery', async () => {
	    await LogViewer.clear();
	    Log.configure({
	      default: 'null',
	      channels: {
	        null: { driver: 'null', level: 'debug' },
	      },
	    });

	    const reported: string[] = [];
	    const handler = new ErrorHandler({
	      debug: false,
	      report: async (error, context) => {
	        reported.push(error.message + ':' + context?.url);
	        throw new Error('reporter failure should not escape');
	      },
	    });
	    const event = createRequestEvent({ url: 'http://localhost/api/certification-errors' });
	    const response = await handler.handle(new Error('database exploded'), event);
	    expect(response.status).toBe(500);
	    const responseBody = await response.json();
	    expect(responseBody).toEqual({ message: 'Internal server error', incidentId: expect.stringMatching(/^inc_[0-9a-f-]+$/) });
	    expect(JSON.stringify(responseBody)).not.toContain('database exploded');
	    expect(reported).toEqual(['database exploded:http://localhost/api/certification-errors']);
	    const incidentEntries = await LogViewer.query({ level: 'error', search: 'database exploded' });
	    expect(incidentEntries).toHaveLength(1);
	    expect(incidentEntries[0].context.incidentId).toBe(responseBody.incidentId);

	    const validation = await handler.handle(new ValidationError({ email: ['Required'] }), event);
	    expect(validation.status).toBe(422);
	    expect(await validation.json()).toEqual({
	      message: 'The given data was invalid',
	      errors: { email: ['Required'] },
	    });
	    expect(reported).toEqual(['database exploded:http://localhost/api/certification-errors']);

	    const debugHandler = new ErrorHandler({ debug: true });
	    const debugResponse = await debugHandler.handle(new HttpError(409, 'Already exists', { code: 'duplicate' }), event);
	    expect(debugResponse.status).toBe(409);
	    const debugBody = await debugResponse.json();
	    expect(debugBody).toMatchObject({
	      message: 'Already exists',
	      code: 'duplicate',
	      exception: 'HttpError',
	    });
	    expect(debugBody.stack.length).toBeGreaterThan(0);

	    const middlewareResponse = await handler.middleware()({ event }, async () => {
	      throw new HttpError(418, 'Short and stout');
	    });
	    expect(middlewareResponse?.status).toBe(418);
		    const middlewareBody = await middlewareResponse?.json();
		    expect(middlewareBody).toEqual({ message: 'Short and stout', incidentId: expect.stringMatching(/^inc_[0-9a-f-]+$/) });
		    expect(middlewareBody.incidentId).not.toBe(responseBody.incidentId);
		  });

		  it('runs Postmark, Resend, and Mailtrap mail transports', async () => {
		    const mailServer = await startMailProviderServer();

		    try {
		      Mailer.configure({
		        default: 'postmark',
		        from: { name: 'Svelar Cert', address: 'noreply@svelar.dev' },
		        mailers: {
		          log: { driver: 'log' },
		          null: { driver: 'null' },
		          postmark: {
		            driver: 'postmark',
		            apiToken: 'postmark-token',
		            messageStream: 'broadcasts',
		            endpoint: \`\${mailServer.url}/postmark\`,
		          },
		          resend: {
		            driver: 'resend',
		            apiKey: 'resend-token',
		            endpoint: \`\${mailServer.url}/resend\`,
		          },
		          mailtrap: {
		            driver: 'mailtrap',
		            apiToken: 'mailtrap-token',
		            endpoint: \`\${mailServer.url}/mailtrap\`,
		          },
		        },
		      });

		      const postmark = await Mailer.send({
		        to: ['alpha@example.com', 'beta@example.com'],
		        cc: 'copy@example.com',
		        bcc: 'hidden@example.com',
		        replyTo: 'reply@example.com',
		        subject: 'Postmark Certification',
		        html: '<p>Postmark works</p>',
		        text: 'Postmark works',
		        tags: { category: 'certification' },
		        attachments: [{ filename: 'postmark.txt', content: 'postmark', contentType: 'text/plain' }],
		      });
		      expect(postmark).toEqual({
		        accepted: ['alpha@example.com', 'beta@example.com'],
		        rejected: [],
		        messageId: 'postmark-cert-id',
		      });

		      class CertificationEmail extends Mailable {
		        build(): this {
		          return this
		            .to('resend@example.com')
		            .replyTo('support@example.com')
		            .subject('Resend Certification')
		            .tag('category', 'certification')
		            .html('<p>Resend works</p>');
		        }
		      }

		      const resend = await Mailer.sendMailable(new CertificationEmail(), 'resend');
		      expect(resend).toEqual({
		        accepted: ['resend@example.com'],
		        rejected: [],
		        messageId: 'resend-cert-id',
		      });

		      const mailtrap = await Mailer.mailer('mailtrap').send({
		        to: 'mailtrap@example.com',
		        replyTo: 'Reply Team <reply@example.com>',
		        subject: 'Mailtrap Certification',
		        html: '<p>Mailtrap works</p>',
		        text: 'Mailtrap works',
		        tags: { category: 'certification' },
		        attachments: [{ filename: 'mailtrap.txt', content: 'mailtrap', contentType: 'text/plain' }],
		      });
		      expect(mailtrap).toEqual({
		        accepted: ['mailtrap@example.com'],
		        rejected: [],
		        messageId: 'mailtrap-cert-id',
		      });

		      expect(mailServer.requests).toHaveLength(3);
		      expect(mailServer.requests[0]).toMatchObject({
		        path: '/postmark',
		        headers: { 'x-postmark-server-token': 'postmark-token' },
		        body: {
		          From: 'Svelar Cert <noreply@svelar.dev>',
		          To: 'alpha@example.com, beta@example.com',
		          Cc: 'copy@example.com',
		          Bcc: 'hidden@example.com',
		          ReplyTo: 'reply@example.com',
		          Subject: 'Postmark Certification',
		          HtmlBody: '<p>Postmark works</p>',
		          TextBody: 'Postmark works',
		          MessageStream: 'broadcasts',
		          Tag: 'certification',
		          Attachments: [{ Name: 'postmark.txt', Content: 'cG9zdG1hcms=', ContentType: 'text/plain' }],
		        },
		      });
		      expect(mailServer.requests[1]).toMatchObject({
		        path: '/resend',
		        headers: { authorization: 'Bearer resend-token' },
		        body: {
		          from: 'Svelar Cert <noreply@svelar.dev>',
		          to: ['resend@example.com'],
		          reply_to: ['support@example.com'],
		          subject: 'Resend Certification',
		          html: '<p>Resend works</p>',
		          tags: [{ name: 'category', value: 'certification' }],
		        },
		      });
		      expect(mailServer.requests[2]).toMatchObject({
		        path: '/mailtrap',
		        headers: { authorization: 'Bearer mailtrap-token' },
		        body: {
		          from: { name: 'Svelar Cert', email: 'noreply@svelar.dev' },
		          to: [{ email: 'mailtrap@example.com' }],
		          reply_to: { name: 'Reply Team', email: 'reply@example.com' },
		          subject: 'Mailtrap Certification',
		          html: '<p>Mailtrap works</p>',
		          text: 'Mailtrap works',
		          category: 'certification',
		          attachments: [{ filename: 'mailtrap.txt', content: 'bWFpbHRyYXA=', type: 'text/plain' }],
		        },
		      });
		    } finally {
		      await mailServer.close();
		    }
		  });

		  it('runs email, database, and custom notification channels', async () => {
		    const sentMail: any[] = [];
		    const deliveredCustom: any[] = [];

		    Mailer.configure({
		      default: 'capture',
		      from: { name: 'Svelar Cert', address: 'noreply@svelar.dev' },
		      mailers: {
		        capture: {
		          driver: 'custom',
		          transport: {
		            async send(message: any) {
		              sentMail.push(message);
		              return {
		                accepted: Array.isArray(message.to) ? message.to : [message.to],
		                rejected: [],
		                messageId: 'notification-mail-cert-id',
		              };
		            },
		          },
		        },
		      },
		    });

		    Notifier.configure({
		      channels: {
		        email: { driver: 'email' },
		        database: { driver: 'database', table: 'notifications' },
		        audit: {
		          driver: 'custom',
		          handler: {
		            async send(notifiable: any, notification: any) {
		              deliveredCustom.push(notification.toChannel?.('audit', notifiable));
		            },
		          },
		        },
		      },
		    });

		    class CertificationNotification extends Notification {
		      channels(): string[] {
		        return ['email', 'database', 'audit'];
		      }

		      toEmail() {
		        return {
		          subject: 'Notification Certification',
		          html: '<p>Notifications work.</p>',
		        };
		      }

		      toDatabase() {
		        return {
		          type: 'certification_notification',
		          title: 'Notification Certification',
		          message: 'Database notifications work.',
		          data: { source: 'release-smoke' },
		        };
		      }

		      toChannel(channel: string, notifiable: any) {
		        return {
		          channel,
		          userId: notifiable.id,
		          source: 'release-smoke',
		        };
		      }
		    }

		    const user = await User.create({
		      name: 'Notification User',
		      email: 'notification-user@example.com',
		      password: 'hashed-password',
		      role: 'user',
		    });

		    await Notifier.notify(user as any, new CertificationNotification());

		    expect(sentMail).toEqual([
		      {
		        to: 'notification-user@example.com',
		        subject: 'Notification Certification',
		        html: '<p>Notifications work.</p>',
		        text: undefined,
		        from: { name: 'Svelar Cert', address: 'noreply@svelar.dev' },
		      },
		    ]);

		    const notifications = await new QueryBuilder('notifications')
		      .where('notifiable_id', String(user.id))
		      .get();
		    expect(notifications).toHaveLength(1);
		    expect(notifications[0].type).toBe('certification_notification');
		    expect(JSON.parse(notifications[0].data)).toEqual({
		      title: 'Notification Certification',
		      message: 'Database notifications work.',
		      source: 'release-smoke',
		    });
		    expect(deliveredCustom).toEqual([
		      { channel: 'audit', userId: user.id, source: 'release-smoke' },
		    ]);
		  });

	  it('runs sync and async queue jobs', async () => {
    const handled: string[] = [];
    const failed: string[] = [];

    class CertificationJob extends Job {
      constructor(private label: string) {
        super();
      }

      async handle(): Promise<void> {
        handled.push(this.label);
      }
    }

    class CertificationFailingJob extends Job {
      maxAttempts = 1;

      async handle(): Promise<void> {
        throw new Error('certification queue failure');
      }

      failed(error: Error): void {
        failed.push(error.message);
      }
    }

    await Queue.dispatchSync(new CertificationJob('sync'));
    expect(handled).toContain('sync');

    Queue.configure({
      default: 'memory',
      connections: { memory: { driver: 'memory' } },
    });
    await Queue.dispatch(new CertificationJob('async'));
    expect(await Queue.size()).toBe(1);
    expect(await Queue.work({ maxJobs: 1, sleep: 0 })).toBe(1);
    expect(handled).toContain('async');

    Queue.register(CertificationFailingJob);
    await Queue.dispatch(new CertificationFailingJob());
    await Queue.work({ maxJobs: 1, sleep: 0 });
    expect(failed).toEqual(['certification queue failure']);
    const failures = await Queue.failed();
    expect(failures.some((job: any) => job.jobClass === 'CertificationFailingJob')).toBe(true);
    expect(await Queue.flushFailed()).toBeGreaterThanOrEqual(1);
  });

  it('runs global and per-route middleware including rate limits', async () => {
    const stack = new MiddlewareStack();
    stack.use(async (ctx, next) => {
      ctx.locals.certified = true;
      return next();
    });
    stack.register('strict-rate-limit', new RateLimitMiddleware({ maxRequests: 1, windowMs: 60_000 }));

    const event = createRequestEvent({ headers: { 'x-forwarded-for': '203.0.113.10' } });
    const ctx = { event, locals: event.locals, params: {} };

    const first = await stack.execute(ctx, async () => new Response('ok'), ['strict-rate-limit']);
    expect(first?.status).toBe(200);
    expect(event.locals.certified).toBe(true);

    const second = await stack.execute(ctx, async () => new Response('ok'), ['strict-rate-limit']);
    expect(second?.status).toBe(429);

    const sharedPrefix = \`certification-rate-limit:\${Date.now()}\`;
    const sharedA = new RateLimitMiddleware({
      maxRequests: 1,
      windowMs: 60_000,
      store: 'cache',
      cacheStore: process.env.REDIS_URL ? 'redis' : undefined,
      prefix: sharedPrefix,
      keyGenerator: () => 'shared-user',
    });
    const sharedB = new RateLimitMiddleware({
      maxRequests: 1,
      windowMs: 60_000,
      store: 'cache',
      cacheStore: process.env.REDIS_URL ? 'redis' : undefined,
      prefix: sharedPrefix,
      keyGenerator: () => 'shared-user',
    });
    const sharedCtx = { event: createRequestEvent(), locals: {}, params: {} };
    expect((await sharedA.handle(sharedCtx, async () => new Response('ok')))?.status).toBe(200);
    expect((await sharedB.handle(sharedCtx, async () => new Response('ok')))?.status).toBe(429);

    const throttlePrefix = \`certification-throttle:\${Date.now()}\`;
    const throttleA = new ThrottleMiddleware({
      maxAttempts: 1,
      decayMinutes: 1,
      store: 'cache',
      cacheStore: process.env.REDIS_URL ? 'redis' : undefined,
      prefix: throttlePrefix,
    });
    const throttleB = new ThrottleMiddleware({
      maxAttempts: 1,
      decayMinutes: 1,
      store: 'cache',
      cacheStore: process.env.REDIS_URL ? 'redis' : undefined,
      prefix: throttlePrefix,
    });
    const throttleEvent = createRequestEvent({
      method: 'POST',
      url: 'http://localhost/login',
      headers: { 'x-forwarded-for': '203.0.113.99' },
    });
    const throttleCtx = { event: throttleEvent, locals: throttleEvent.locals, params: {} };
    expect((await throttleA.handle(throttleCtx, async () => new Response('fail', { status: 401 })))?.status).toBe(401);
    expect((await throttleB.handle(throttleCtx, async () => new Response('ok')))?.status).toBe(429);
  });

  it('runs session store primitives', async () => {
    const store = new MemorySessionStore();
    const session = new Session('certification-session');
    session.set('user_id', 123);
    session.flash('status', 'saved');

    await store.write(session.id, session.toPersist(), 60);
    const persisted = await store.read(session.id);
    expect(persisted?.user_id).toBe(123);
    expect(persisted?._flash.status).toBe('saved');

    const oldId = session.id;
    const newId = session.regenerateId();
    expect(newId).not.toBe(oldId);
    expect(await store.read(oldId)).toBeNull();
  });

	  it('runs SSE broadcasting public, private, and presence channels', async () => {
	    Broadcast.configure({
	      default: 'sse',
	      drivers: { sse: { driver: 'sse' } },
	    });
	    Broadcast.channel('private-user-{id}', async (user: any, params: any) => {
	      return user && String(user.id) === params.id;
	    });
	    Broadcast.channel('private-legacy-*', async (user: any, params: any) => {
	      return user && String(user.id) === params['0'];
	    });
	    Broadcast.channel('presence-admin', async (user: any) => {
	      if (!user || user.role !== 'admin') return false;
	      return { id: user.id, name: user.name };
	    });

	    const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];
	    const openReader = (response: Response) => {
	      if (!response.body) throw new Error('SSE response did not include a readable body.');
	      const reader = response.body.getReader();
	      readers.push(reader);
	      return reader;
	    };

	    try {
	      const publicReader = openReader(Broadcast.subscribe('certification-public', 'guest'));
	      expect(await readSseEvent(publicReader)).toMatchObject({
	        event: 'connected',
	        data: { channel: 'certification-public' },
	      });
	      await Broadcast.to('certification-public').send('certification-event', { ok: true });
	      expect(await readSseEvent(publicReader)).toMatchObject({
	        event: 'certification-event',
	        data: { ok: true },
	      });

	      expect(await Broadcast.authorize('private-user-7', { id: 7 })).toBe(true);
	      expect(await Broadcast.authorize('private-user-7', { id: 8 })).toBe(false);
	      expect(await Broadcast.authorize('private-legacy-9', { id: 9 })).toBe(true);

	      const privateReader = openReader(Broadcast.subscribe('private-user-7', 7));
	      await readSseEvent(privateReader);
	      await Broadcast.to('private-user-7', 7).send('private-event', { userId: 7 });
	      expect(await readSseEvent(privateReader)).toMatchObject({
	        event: 'private-event',
	        data: { userId: 7 },
	      });

	      const adminOne = { id: 'admin-1', name: 'Admin One', role: 'admin' };
	      const adminTwo = { id: 'admin-2', name: 'Admin Two', role: 'admin' };
	      const adminOneInfo = await Broadcast.authorize('presence-admin', adminOne);
	      const adminTwoInfo = await Broadcast.authorize('presence-admin', adminTwo);
	      expect(adminOneInfo).toEqual({ id: 'admin-1', name: 'Admin One' });
	      expect(adminTwoInfo).toEqual({ id: 'admin-2', name: 'Admin Two' });

	      const presenceOne = openReader(Broadcast.subscribe('presence-admin', adminOne.id, adminOneInfo as any));
	      expect(await readSseEvent(presenceOne)).toMatchObject({
	        event: 'connected',
	        data: { channel: 'presence-admin', members: [] },
	      });

	      const presenceTwo = openReader(Broadcast.subscribe('presence-admin', adminTwo.id, adminTwoInfo as any));
	      expect(await readSseEvent(presenceOne)).toMatchObject({
	        event: 'member:joined',
	        data: { id: 'admin-2', name: 'Admin Two' },
	      });
	      expect(await readSseEvent(presenceTwo)).toMatchObject({
	        event: 'connected',
	        data: { channel: 'presence-admin', members: [{ id: 'admin-1', name: 'Admin One' }] },
	      });
	      expect(Broadcast.members('presence-admin')).toEqual([
	        { id: 'admin-1', name: 'Admin One' },
	        { id: 'admin-2', name: 'Admin Two' },
	      ]);

	      await presenceTwo.cancel();
	      expect(await readSseEvent(presenceOne)).toMatchObject({
	        event: 'member:left',
	        data: { id: 'admin-2', name: 'Admin Two' },
	      });
	      expect(Broadcast.members('presence-admin')).toEqual([{ id: 'admin-1', name: 'Admin One' }]);
	    } finally {
	      await Promise.allSettled(readers.map((reader) => reader.cancel()));
	      Broadcast.prune();
	    }
	  });

	  it('runs S3-compatible storage when configured', async () => {
	    if (!process.env.S3_CERTIFICATION) return;

	    const prefix = \`certification/\${Date.now()}-\${Math.random().toString(36).slice(2)}\`;
	    Storage.configure({
	      default: 's3',
	      disks: {
	        s3: {
	          driver: 's3',
	          bucket: process.env.S3_BUCKET,
	          region: process.env.S3_REGION ?? 'us-east-1',
	          endpoint: process.env.S3_ENDPOINT,
	          accessKeyId: process.env.S3_ACCESS_KEY,
	          secretAccessKey: process.env.S3_SECRET_KEY,
	          forcePathStyle: true,
	          prefix,
	        },
	      },
	    });

	    const disk = Storage.s3Disk();
	    await disk.ensureBucket();
	    await Storage.put('reports/alpha.txt', 'hello');
	    await Storage.append('reports/alpha.txt', ' world');
	    expect(await Storage.getText('reports/alpha.txt')).toBe('hello world');
	    expect(await Storage.exists('reports/alpha.txt')).toBe(true);
	    expect(await Storage.size('reports/alpha.txt')).toBe(11);

	    await Storage.copy('reports/alpha.txt', 'reports/beta.txt');
	    expect(await Storage.getText('reports/beta.txt')).toBe('hello world');
	    await Storage.move('reports/beta.txt', 'archive/beta.txt');
	    expect(await Storage.exists('reports/beta.txt')).toBe(false);
	    expect(await Storage.exists('archive/beta.txt')).toBe(true);

	    const files = await Storage.files('reports');
	    expect(files).toEqual(['reports/alpha.txt']);
	    const allFiles = (await Storage.allFiles()).sort();
	    expect(allFiles).toEqual(['archive/beta.txt', 'reports/alpha.txt']);
	    expect(await Storage.directories()).toEqual(['archive', 'reports']);

	    const temporaryUrl = await disk.temporaryUrl('reports/alpha.txt', 60);
	    const response = await fetch(temporaryUrl);
	    expect(response.status).toBe(200);
	    expect(await response.text()).toBe('hello world');

	    await Storage.delete('reports/alpha.txt');
	    await Storage.deleteDirectory('archive');
	    expect(await Storage.allFiles()).toEqual([]);
	  });

	  it('runs PDFKit generation and queued PDF jobs', async () => {
    PDF.configure({ driver: 'pdfkit' });

    const buffer = await PDF.html('<h1>Svelar Certification</h1><p>PDFKit driver</p>').generate();
    expect(buffer.subarray(0, 4).toString()).toBe('%PDF');

    const outputPath = join(process.cwd(), 'storage', 'framework', 'certification-pdf-job.pdf');
    rmSync(outputPath, { force: true });

    Queue.configure({
      default: 'memory',
      connections: { memory: { driver: 'memory' } },
    });
    Queue.register(GeneratePdfJob);
    await PDF.dispatch({
      type: 'html',
      content: '<h1>Queued PDF</h1><p>Generated by GeneratePdfJob.</p>',
      outputPath,
    });
    expect(await Queue.work({ maxJobs: 1, sleep: 0 })).toBe(1);
	    expect(existsSync(outputPath)).toBe(true);
	    rmSync(outputPath, { force: true });
	  });

	  it('runs Meilisearch health, auto-sync, manual indexing, and settings when configured', async () => {
	    if (!process.env.MEILISEARCH_HOST) return;

	    const searchConfig = {
	      host: process.env.MEILISEARCH_HOST,
	      apiKey: process.env.MEILISEARCH_KEY,
	      indexPrefix: \`cert_\${Date.now()}_\${Math.random().toString(36).slice(2)}\`,
	    };
	    Search.configure(searchConfig);

	    const health = await Search.health();
	    expect(health.status).toBe('available');

	    class SearchCertificationPost extends (Searchable(Post as any) as any) {
	      shouldBeSearchable(): boolean {
	        return this.getAttribute('published') === true;
	      }

	      toSearchableObject(): Record<string, any> {
	        return {
	          id: this.getAttribute('id'),
	          title: this.getAttribute('title'),
	          slug: this.getAttribute('slug'),
	          body: this.getAttribute('body'),
	          published: this.getAttribute('published'),
	        };
	      }
	    }

	    await SearchCertificationPost.configureSearchIndex({
	      filterableAttributes: ['published'],
	      sortableAttributes: ['title'],
	    });

	    const user = await User.create({
	      name: 'Search User',
	      email: 'search-user@example.com',
	      password: 'hashed-password',
	      role: 'user',
	    });

	    const indexed = await SearchCertificationPost.create({
	      title: 'Meilisearch Alpha Certification',
	      slug: 'meilisearch-alpha-certification',
	      body: 'Svelar search certification body.',
	      published: true,
	      user_id: user.id,
	    });
	    await waitForSearchHit(SearchCertificationPost, 'alpha certification', 'meilisearch-alpha-certification');

	    const beforeRollback = await SearchCertificationPost.count();
	    await expect(Connection.transaction(async () => {
	      await SearchCertificationPost.create({ title: 'Rollback search record', slug: 'rollback-search-record', body: 'Must not index', published: true, user_id: user.id });
	      throw new Error('certification rollback');
	    })).rejects.toThrow('certification rollback');
	    expect(await SearchCertificationPost.count()).toBe(beforeRollback);
	    await waitForSearchEmpty(SearchCertificationPost, 'rollback search record');

	    Search.configure({ ...searchConfig, host: 'http://127.0.0.1:1' });
	    const outageRecord = await SearchCertificationPost.create({ title: 'Durable outage recovery', slug: 'durable-outage-recovery', body: 'Committed without Meilisearch', published: true, user_id: user.id });
	    expect(await SearchCertificationPost.find(outageRecord.id)).not.toBeNull();
	    expect((await Search.processOutbox()).failed).toBeGreaterThan(0);
	    Search.configure(searchConfig);
	    await new QueryBuilder('svelar_search_outbox').where('status', 'pending').update({ available_at: new Date().toISOString() });
	    await waitForSearchHit(SearchCertificationPost, 'durable outage recovery', 'durable-outage-recovery');
	    await outageRecord.delete();
	    await waitForSearchEmpty(SearchCertificationPost, 'durable outage recovery');

	    const filtered = await SearchCertificationPost.search('alpha certification', {
	      filter: 'published = true',
	      attributesToRetrieve: ['slug', 'published'],
	    });
	    expect(filtered.hits).toEqual([
	      { slug: 'meilisearch-alpha-certification', published: true },
	    ]);

	    await indexed.update({
	      title: 'Meilisearch Updated Certification',
	      body: 'Updated Svelar search certification body.',
	    });
	    await waitForSearchHit(SearchCertificationPost, 'updated certification', 'meilisearch-alpha-certification');

	    const draft = await SearchCertificationPost.create({
	      title: 'Draft Search Certification',
	      slug: 'draft-search-certification',
	      body: 'This draft should not be indexed yet.',
	      published: false,
	      user_id: user.id,
	    });
	    await waitForSearchEmpty(SearchCertificationPost, 'draft should not be indexed');

	    await draft.update({ published: true, title: 'Published Draft Search Certification' });
	    await waitForSearchHit(SearchCertificationPost, 'published draft', 'draft-search-certification');

	    const unsynced = await Search.withoutSyncing(() =>
	      SearchCertificationPost.create({
	        title: 'Unsynced Search Certification',
	        slug: 'unsynced-search-certification',
	        body: 'This record should only appear after manual indexing.',
	        published: true,
	        user_id: user.id,
	      })
	    );
	    await waitForSearchEmpty(SearchCertificationPost, 'unsynced search certification');
	    await unsynced.searchable();
	    await waitForSearchHit(SearchCertificationPost, 'unsynced search certification', 'unsynced-search-certification');

	    await indexed.delete();
	    await waitForSearchEmpty(SearchCertificationPost, 'updated certification');

	    await Search.withoutSyncing(async () => {
	      await SearchCertificationPost.create({
	        title: 'Bulk Search Certification One',
	        slug: 'bulk-search-certification-one',
	        body: 'Bulk indexing certification one.',
	        published: true,
	        user_id: user.id,
	      });
	      await SearchCertificationPost.create({
	        title: 'Bulk Search Certification Two',
	        slug: 'bulk-search-certification-two',
	        body: 'Bulk indexing certification two.',
	        published: true,
	        user_id: user.id,
	      });
	    });

	    const indexedCount = await SearchCertificationPost.makeAllSearchable(1);
	    expect(indexedCount.indexed).toBe(4);
	    await waitForSearchHit(SearchCertificationPost, 'bulk indexing', 'bulk-search-certification-one');
	    await waitForSearchHit(SearchCertificationPost, 'bulk indexing', 'bulk-search-certification-two');

	    const stats = await SearchCertificationPost.searchIndexStats();
	    expect(stats.numberOfDocuments).toBeGreaterThanOrEqual(4);

	    await SearchCertificationPost.removeAllFromSearch();
	    await waitForSearchEmpty(SearchCertificationPost, 'certification');
	  });

  it('bounds real outbound HTTP across installed child processes with shared Redis credential/account quotas', async () => {
    if (!process.env.REDIS_URL) return;
    const sha256 = ${JSON.stringify(artifactSha256)};
    if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error('HTTP proof requires selected archive SHA256');
    const prefix = 'svelar-http-budget-proof:' + randomUUID() + ':';
    const redis = new Redis(process.env.REDIS_URL, { lazyConnect: true, enableOfflineQueue: false, maxRetriesPerRequest: 1, connectTimeout: 3000, commandTimeout: 3000, retryStrategy: null });
    redis.on('error', () => {});
    const receiver = await startHttpBudgetReceiver();
    const children: ReturnType<typeof startHttpBudgetChild>[] = [];
    let failure: unknown;
    const cleanupErrors: unknown[] = [];
    try {
      await redis.connect();
      for (const phase of [
        { phase: 'account', accountLimit: 7, credentialLimit: 25, attempts: 12, allowed: 7, retry: false },
        { phase: 'credential', accountLimit: 25, credentialLimit: 5, attempts: 12, allowed: 5, retry: false },
        { phase: 'retry', accountLimit: 4, credentialLimit: 4, attempts: 1, allowed: 2, retry: true },
      ]) {
        const config = { ...phase, appManifest: resolve('package.json'), sha256, redisUrl: process.env.REDIS_URL, prefix, url: receiver.url };
        const peers = [startHttpBudgetChild(config), startHttpBudgetChild(config)];
        children.push(...peers);
        const ready = await Promise.all(peers.map(peer => peer.ready));
        expect(new Set(ready.map(peer => peer.pid)).size).toBe(2);
        expect(ready.every(peer => peer.pid !== process.pid && peer.sha256 === sha256)).toBe(true);
        peers.forEach(peer => peer.start());
        const results = await Promise.all(peers.map(peer => peer.result));
        const outcomes = results.flatMap(result => result.outcomes);
        expect(outcomes.filter(outcome => outcome.allowed)).toHaveLength(phase.allowed);
        expect(outcomes.filter(outcome => outcome.allowed).every(outcome => outcome.status === 200)).toBe(true);
        expect(outcomes.filter(outcome => !outcome.allowed)).toHaveLength(phase.attempts * 2 - phase.allowed);
        expect(outcomes.filter(outcome => !outcome.allowed).every(outcome => outcome.retryAfter > 0)).toBe(true);
        const received = receiver.requests.filter(request => request.phase === phase.phase);
        expect(received.filter(request => request.status === 200)).toHaveLength(phase.allowed);
        expect(received.filter(request => request.status === 429)).toHaveLength(phase.retry ? 2 : 0);
        expect(received.every(request => ready.some(peer => String(peer.pid) === request.pid))).toBe(true);
        console.log('INSTALLED_HTTP_BUDGET_PROOF', JSON.stringify({ phase: phase.phase, sha256, peers: ready, allowed: phase.allowed, denied: phase.attempts * 2 - phase.allowed, receiverStatuses: received.map(request => request.status) }));
      }
      const before = receiver.requests.length;
      const exhausted = startHttpBudgetChild({ appManifest: resolve('package.json'), sha256, redisUrl: process.env.REDIS_URL,
        prefix, url: receiver.url, phase: 'retry', accountLimit: 4, credentialLimit: 4, attempts: 1, retry: true });
      children.push(exhausted);
      await exhausted.ready; exhausted.start();
      expect((await exhausted.result).outcomes).toEqual([{ allowed: false, retryAfter: expect.any(Number) }]);
      expect(receiver.requests).toHaveLength(before);
    } catch (error) { failure = error; }
    finally {
      const stopped = await Promise.allSettled(children.map(child => child.stop()));
      cleanupErrors.push(...stopped.filter(result => result.status === 'rejected').map(result => (result as PromiseRejectedResult).reason));
      try {
        if (redis.status === 'ready') {
          let cursor = '0';
          do {
            const page = await redis.scan(cursor, 'MATCH', prefix + '*', 'COUNT', 100);
            cursor = page[0];
            if (page[1].length) await redis.del(...page[1]);
          } while (cursor !== '0');
          await redis.quit();
        }
      } catch (error) { cleanupErrors.push(error); }
      finally { redis.disconnect(); }
      try { await receiver.close(); } catch (error) { cleanupErrors.push(error); }
    }
    if (cleanupErrors.length) throw new AggregateError(failure ? [failure, ...cleanupErrors] : cleanupErrors, 'Owned HTTP budget proof cleanup failed');
    if (failure) throw failure;
  }, 60_000);

	  it('runs Redis cache, Redis sessions, and BullMQ queues when Redis is configured', async () => {
    if (!process.env.REDIS_URL) return;

      const redis = new Redis(process.env.REDIS_URL);
      const prefix = \`svelar-cert:\${Date.now()}:\${Math.random().toString(36).slice(2)}:\`;

      try {
      await Cache.put('bootstrap-cache-driver', 'redis', 60);
      expect(await Cache.get('bootstrap-cache-driver')).toBe('redis');
      expect(await redis.get('svelar_cache:bootstrap-cache-driver')).not.toBeNull();
      await Cache.forget('bootstrap-cache-driver');

      Cache.configure({
        default: 'redis',
        stores: {
          redis: {
            driver: 'redis',
            client: redis,
            prefix: \`\${prefix}cache:\`,
            ttl: 60,
          },
        },
      });
      await Cache.flush();
      await Cache.put('profile', { id: 7, role: 'admin' }, 60);
      expect(await Cache.get('profile')).toEqual({ id: 7, role: 'admin' });
      expect(await Cache.increment('counter', 2)).toBe(2);
      expect(await Cache.decrement('counter')).toBe(1);
      expect(await Cache.remember('computed', 60, async () => 'cached')).toBe('cached');
      expect(await Cache.remember('computed', 60, async () => 'missed')).toBe('cached');
      expect(await Cache.forget('profile')).toBe(true);
      expect(await Cache.has('profile')).toBe(false);

      const sessionStore = new RedisSessionStore({ client: redis, prefix: \`\${prefix}session:\` });
      await sessionStore.write('redis-session', { user_id: 99, _flash: { status: 'ok' } } as any, 60);
      expect(await sessionStore.read('redis-session')).toMatchObject({ user_id: 99 });
      await sessionStore.destroy('redis-session');
      expect(await sessionStore.read('redis-session')).toBeNull();

      const handled: string[] = [];
      const attempts: string[] = [];
      const timestamps: Record<string, number> = {};

      class CertificationRedisJob extends Job {
        label = 'redis';

        async handle(): Promise<void> {
          timestamps[this.label] = Date.now();
          handled.push(this.label);
        }
      }

      class CertificationRedisRetryJob extends Job {
        label = 'retry';
        maxAttempts = 2;
        retryDelay = 0;

        async handle(): Promise<void> {
          attempts.push(this.label);
          if (attempts.length === 1) {
            throw new Error('retry once');
          }
          timestamps[this.label] = Date.now();
          handled.push(this.label);
        }
      }

      class CertificationRedisDelayedJob extends Job {
        label = 'delayed';

        async handle(): Promise<void> {
          timestamps[this.label] = Date.now();
          handled.push(this.label);
        }
      }

      class CertificationRedisFailedJob extends Job {
        label = 'failed';
        maxAttempts = 1;

        async handle(): Promise<void> {
          throw new Error('redis failed job certification');
        }
      }

      const queueName = \`certification-\${Date.now()}\`;
      Queue.configure({
        default: 'redis',
        connections: {
          redis: {
            driver: 'redis',
            url: process.env.REDIS_URL,
            queue: queueName,
            prefix: \`\${prefix}queue\`,
            defaultJobOptions: {
              removeOnComplete: true,
              removeOnFail: true,
            },
          },
        },
      });
      Queue.register(CertificationRedisJob);
      Queue.register(CertificationRedisRetryJob);
      Queue.register(CertificationRedisDelayedJob);
      Queue.register(CertificationRedisFailedJob);
      const { Queue: BullQueue } = await import('bullmq');
      const redisUrl = new URL(process.env.REDIS_URL);
      const rawBullQueue = new BullQueue(queueName, {
        connection: {
          host: redisUrl.hostname || 'localhost',
          port: Number(redisUrl.port || 6379),
          password: redisUrl.password || undefined,
          db: Number(redisUrl.pathname?.slice(1) || 0),
        },
        prefix: \`\${prefix}queue\`,
      });
      await Queue.dispatch(new CertificationRedisJob(), { queue: queueName });
      await Queue.dispatch(new CertificationRedisRetryJob(), { queue: queueName, maxAttempts: 2 });
      const delayedDispatchedAt = Date.now();
      await Queue.dispatch(new CertificationRedisDelayedJob(), { queue: queueName, delay: 1 });
      await Queue.dispatch(new CertificationRedisFailedJob(), { queue: queueName, maxAttempts: 1 });
      await rawBullQueue.add(
        'UnregisteredRedisCertificationJob',
        { jobClass: 'UnregisteredRedisCertificationJob', payload: '{}' },
        { attempts: 1, removeOnFail: true },
      );
      await rawBullQueue.close();
      expect(await Queue.size(queueName)).toBeGreaterThanOrEqual(1);

      const workPromise = Queue.work({ queue: queueName, concurrency: 1 });
      await waitUntil(() => handled.includes('redis'), 10_000);
      await waitUntil(() => handled.includes('retry'), 10_000);
      await waitUntil(() => handled.includes('delayed'), 10_000);
      await waitUntil(async () => {
        const failures = await Queue.failed();
        return failures.some((job: any) => job.jobClass === 'CertificationRedisFailedJob');
      }, 10_000);
      await waitUntil(async () => {
        const failures = await Queue.failed();
        return failures.some((job: any) => job.jobClass === 'UnregisteredRedisCertificationJob');
      }, 10_000);
      await Queue.stop();
      await workPromise;

      expect(handled).toContain('redis');
      expect(handled).toContain('retry');
      expect(attempts).toEqual(['retry', 'retry']);
      expect(handled).toContain('delayed');
      expect(timestamps.delayed - delayedDispatchedAt).toBeGreaterThanOrEqual(800);
      expect((await Queue.failed()).some((job: any) => job.jobClass === 'CertificationRedisFailedJob')).toBe(true);
      expect((await Queue.failed()).some((job: any) => job.jobClass === 'UnregisteredRedisCertificationJob')).toBe(true);
      expect(await Queue.flushFailed()).toBeGreaterThanOrEqual(2);

      let failedJobsTableRenamed = false;
      try {
        await Connection.raw('ALTER TABLE svelar_failed_jobs RENAME TO svelar_failed_jobs_missing');
        failedJobsTableRenamed = true;

        const failingWorkPromise = Queue.work({ queue: queueName, concurrency: 1 });
        await Queue.dispatch(new CertificationRedisFailedJob(), { queue: queueName, maxAttempts: 1 });

        const redisFailure = await Promise.race([
          failingWorkPromise.then(
            () => {
              throw new Error('Redis worker exited without reporting failed job persistence failure.');
            },
            (error) => error,
          ),
          new Promise((_, reject) => {
            setTimeout(() => reject(new Error('Timed out waiting for Redis failed job persistence failure.')), 10_000);
          }),
        ]);

        expect(redisFailure.message).toContain('svelar_failed_jobs');
      } finally {
        await Queue.stop();
        if (failedJobsTableRenamed) {
          await Connection.raw('ALTER TABLE svelar_failed_jobs_missing RENAME TO svelar_failed_jobs');
        }
      }
    } finally {
      await Queue.stop();
      await redis.quit();
    }
  });

  it('runs Gotenberg PDF, merge, office, and screenshot drivers when Gotenberg is configured', async () => {
    if (!process.env.GOTENBERG_URL) return;

    PDF.configure({
      driver: 'gotenberg',
      gotenberg: {
        url: process.env.GOTENBERG_URL,
        timeout: 60_000,
      },
    });

    const health = await PDF.health();
    expect(health.status).toBe('up');

    const htmlPdf = await PDF.html(\`
      <!doctype html>
      <html>
        <body style="font-family: sans-serif">
          <h1>Svelar Gotenberg Certification</h1>
          <p>HTML to PDF works.</p>
        </body>
      </html>
    \`).margins({ top: '10mm', bottom: '10mm', left: '10mm', right: '10mm' }).generate();
    expectPdf(htmlPdf);

    const markdownPdf = await PDF.markdown('# Svelar Markdown\\n\\n- Gotenberg markdown works.').generate();
    expectPdf(markdownPdf);

    const mergedPdf = await PDF.merge()
      .addPdf(htmlPdf, 'html.pdf')
      .addPdf(markdownPdf, 'markdown.pdf')
      .generate();
    expectPdf(mergedPdf);

    const officePdf = await PDF.office(Buffer.from('Svelar office conversion certification.'), 'certification.txt').generate();
    expectPdf(officePdf);

    const screenshot = await PDF.screenshotHtml('<html><body style="background:#fff"><h1>Svelar Screenshot</h1></body></html>')
      .viewport(640, 360)
      .format('png')
      .generate();
    expect(screenshot.subarray(0, 4).toString('hex')).toBe('89504e47');
  }, 90_000);
});

function expectPdf(buffer: Buffer): void {
  expect(buffer.subarray(0, 4).toString()).toBe('%PDF');
  expect(buffer.length).toBeGreaterThan(1000);
}

function startHttpBudgetChild(config: Record<string, unknown>) {
  const child = spawn(process.execPath, ['--input-type=module', '--eval', ${JSON.stringify(installedHttpBudgetChildSource())}], {
    cwd: process.cwd(), env: { ...process.env, SVELAR_HTTP_BUDGET_PROOF: JSON.stringify(config) }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let completed = false;
  let received: any;
  let readyReceived = false;
  let failure: Error | undefined;
  let readyResolve!: (value: any) => void;
  let readyReject!: (error: Error) => void;
  let resultResolve!: (value: any) => void;
  let resultReject!: (error: Error) => void;
  let closedResolve!: () => void;
  let forceTimer: ReturnType<typeof setTimeout> | undefined;
  const ready = new Promise<any>((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  const result = new Promise<any>((resolve, reject) => { resultResolve = resolve; resultReject = reject; });
  const closed = new Promise<void>(resolve => { closedResolve = resolve; });
  ready.catch(() => {}); result.catch(() => {});
  function stop() {
    if (!completed) {
      child.kill('SIGTERM');
      forceTimer ??= setTimeout(() => child.kill('SIGKILL'), 2000);
    }
    return closed;
  }
  const deadline = setTimeout(() => { failure = new Error('Installed HTTP budget child exceeded 15s'); void stop(); }, 15_000);
  let bytes = 0;
  const discard = (chunk: Buffer) => { bytes += chunk.length; if (bytes > 16384) { failure = new Error('Installed HTTP budget child output exceeded bound'); void stop(); } };
  child.stdout!.on('data', discard); child.stderr!.on('data', discard);
  child.on('message', (message: any) => {
    if (message?.type === 'ready') { readyReceived = true; readyResolve(message); }
    if (message?.type === 'result') received = message;
    if (message?.type === 'failure') {
      const diagnostic = message.diagnostic;
      const stage = ['archive-provenance', 'redis-connect', 'http-attempts', 'redis-cleanup'].includes(diagnostic?.stage) ? diagnostic.stage : 'unknown';
      const name = /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(diagnostic?.name ?? '') ? diagnostic.name : 'Error';
      const code = /^[A-Z][A-Z0-9_]{0,63}$/.test(diagnostic?.code ?? '') ? ' code=' + diagnostic.code : '';
      const status = Number.isInteger(diagnostic?.status) && diagnostic.status >= 100 && diagnostic.status <= 599 ? ' status=' + diagnostic.status : '';
      failure = new Error('Installed HTTP budget child failed: ' + stage + ' ' + name + code + status);
    }
  });
  child.once('error', () => { failure = new Error('Installed HTTP budget child failed to start'); });
  child.once('close', (code) => {
    completed = true; clearTimeout(deadline); clearTimeout(forceTimer);
    if (failure || code !== 0 || !received || !readyReceived) {
      const error = failure ?? new Error('Installed HTTP budget child exited without successful evidence');
      readyReject(error); resultReject(error);
    } else resultResolve(received);
    closedResolve();
  });
  return { ready, result, start: () => child.send({ type: 'start' }), stop };
}

async function startHttpBudgetReceiver() {
  const requests: Array<{ phase: string; pid: string; status: number }> = [];
  const attempted = new Set<string>();
  const server = createServer((request, response) => {
    const phase = (request.url ?? '').slice(1);
    const pid = String(request.headers['x-proof-pid'] ?? '');
    const key = phase + ':' + pid;
    const status = phase === 'retry' && !attempted.has(key) ? 429 : 200;
    attempted.add(key); requests.push({ phase, pid, status });
    response.statusCode = status;
    response.setHeader('Content-Type', 'application/json');
    if (status === 429) response.setHeader('Retry-After', '0');
    request.resume(); response.end(JSON.stringify({ received: true }));
  });
  server.requestTimeout = 3000; server.headersTimeout = 3000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
  });
  const address = server.address();
  if (!address || typeof address === 'string' || address.port < 1024) { server.close(); throw new Error('HTTP proof did not bind a non-default loopback port'); }
  return { url: 'http://127.0.0.1:' + address.port, requests, close: async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  } };
}

async function startMailProviderServer(): Promise<{
  url: string;
  requests: Array<{ path: string; headers: Record<string, string | string[] | undefined>; body: any }>;
  close: () => Promise<void>;
}> {
  const requests: Array<{ path: string; headers: Record<string, string | string[] | undefined>; body: any }> = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
      requests.push({
        path: request.url ?? '/',
        headers: request.headers,
        body,
      });

      response.setHeader('content-type', 'application/json');
      if (request.url === '/postmark') {
        response.end(JSON.stringify({ MessageID: 'postmark-cert-id' }));
        return;
      }
      if (request.url === '/resend') {
        response.end(JSON.stringify({ id: 'resend-cert-id' }));
        return;
      }
      if (request.url === '/mailtrap') {
        response.end(JSON.stringify({ success: true, message_ids: ['mailtrap-cert-id'] }));
        return;
      }
      response.statusCode = 404;
      response.end(JSON.stringify({ message: 'Not found' }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Mail provider mock did not bind a TCP port.');

  return {
    url: \`http://127.0.0.1:\${address.port}\`,
    requests,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

async function searchHits(ModelClass: any, query: string, options: Record<string, any> = {}): Promise<any[]> {
  const sync = await Search.processOutbox();
  if (sync.failed) throw new Error('Search outbox processing failed during certification.');
  try {
    const results = await ModelClass.search(query, options);
    return results.hits;
  } catch {
    return [];
  }
}

async function waitForSearchHit(ModelClass: any, query: string, slug: string): Promise<void> {
  await waitUntil(async () => {
    const hits = await searchHits(ModelClass, query);
    return hits.some((hit) => hit.slug === slug);
  }, 20_000);
}

async function waitForSearchEmpty(ModelClass: any, query: string): Promise<void> {
  await waitUntil(async () => {
    const hits = await searchHits(ModelClass, query);
    return hits.length === 0;
  }, 20_000);
}

async function readSseEvent(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<{ event: string; data: any; id?: string }> {
  const deadline = Date.now() + 5_000;
  let buffer = '';

  while (Date.now() < deadline) {
    const result = await Promise.race([
      reader.read(),
      new Promise<ReadableStreamReadResult<Uint8Array>>((resolve) => {
        setTimeout(() => resolve({ done: false, value: new Uint8Array() }), 100);
      }),
    ]);
    if (result.done) throw new Error('SSE stream closed before an event was received.');
    if (!result.value?.length) continue;

    buffer += new TextDecoder().decode(result.value);
    const separator = buffer.indexOf('\\n\\n');
    if (separator === -1) continue;

    const raw = buffer.slice(0, separator);
    const event: { event: string; data?: string; id?: string } = { event: 'message' };
    for (const line of raw.split('\\n')) {
      const index = line.indexOf(':');
      if (index === -1) continue;
      const key = line.slice(0, index);
      const value = line.slice(index + 1).trimStart();
      if (key === 'event') event.event = value;
      if (key === 'data') event.data = event.data === undefined ? value : \`\${event.data}\\n\${value}\`;
      if (key === 'id') event.id = value;
    }

    return {
      event: event.event,
      data: event.data ? JSON.parse(event.data) : null,
      id: event.id,
    };
  }

  throw new Error('Timed out waiting for SSE event.');
}

async function waitUntil(assertion: () => boolean | Promise<boolean>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await assertion()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Timed out waiting for release certification condition.');
}
`;
}

function run(command, commandArgs, options = {}) {
	console.log(`$ ${command} ${commandArgs.join(' ')}`);
	const result = spawnSync(command, commandArgs, {
		cwd: options.cwd ?? testingRoot,
		env: { ...process.env, ...(options.env ?? {}) },
		stdio: 'inherit',
	});
	const cwd = options.cwd ?? testingRoot;
	if (cwd.startsWith(`${appsRoot}/`)) {
		recordVerificationStep(cwd, `${command} ${commandArgs.join(' ')}`, result.status === 0);
	}

	if (result.status !== 0) {
		fail(`${command} ${commandArgs.join(' ')} failed with exit code ${result.status ?? 'unknown'}`);
	}
}

function section(title) {
	console.log(`\n==> ${title}`);
}

function fail(message) {
	throw new Error(message);
}

function valueFor(name) {
	const argv = process.argv.slice(2);
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === name) return argv[i + 1];
		if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
	}
	return undefined;
}

export function mysqlFixtureKey(file) {
	// MySQL 8 can append a C terminator, which cannot be passed through spawn's env.
	const pem = file.replace(/\0+$/, '').trim();
	if (!pem.startsWith('-----BEGIN PUBLIC KEY-----') || !pem.endsWith('-----END PUBLIC KEY-----')
		|| pem.includes('\0') || createPublicKey(pem).asymmetricKeyType !== 'rsa') {
		throw new Error('Expected an RSA public key from the MySQL fixture');
	}
	return pem;
}

function docker(commandArgs) {
	const result = spawnSync('docker', commandArgs, {
		cwd: testingRoot,
		encoding: 'utf8',
		env: dockerEnv(),
		stdio: ['ignore', 'pipe', 'pipe'],
		timeout: 180_000,
		killSignal: 'SIGKILL',
	});
	if (result.error) {
		fail(`docker ${commandArgs.join(' ')} failed: ${result.error.message}`);
	}
	if (result.status !== 0) {
		fail(`docker ${commandArgs.join(' ')} failed: ${result.stderr.trim()}`);
	}
	return result.stdout;
}

function dockerEnv() {
	mkdirSync(dockerConfigRoot, { recursive: true });
	const configPath = join(dockerConfigRoot, 'config.json');
	if (!existsSync(configPath)) {
		writeFileSync(configPath, '{}\n');
	}
	return {
		...process.env,
		DOCKER_CONFIG: dockerConfigRoot,
	};
}

function publishedPort(container, privatePort) {
	const output = docker(['port', container, privatePort]).trim();
	const match = output.match(/:(\d+)$/);
	if (!match) fail(`Could not resolve published port for ${container} ${privatePort}`);
	return Number(match[1]);
}

// The image's temporary initialization server accepts Unix sockets before the final TCP server starts.
export function postgresFixtureQuery(sql = 'SELECT 1', host = '127.0.0.1', port = 5432) {
	return [
		'sh', '-ec', 'PGPASSWORD="$POSTGRES_PASSWORD" PGCONNECT_TIMEOUT=5 exec psql "$@"', 'psql',
		'-X', '-w', '-v', 'ON_ERROR_STOP=1', '-h', host, '-p', String(port),
		'-U', 'svelar', '-d', 'svelar_db', '-c', sql,
	];
}

async function waitForDocker(container, commandArgs) {
	const deadline = Date.now() + 90_000;
	while (Date.now() < deadline) {
		const result = spawnSync('docker', ['exec', container, ...commandArgs], {
			cwd: testingRoot,
			env: dockerEnv(),
			stdio: 'ignore',
			timeout: 10_000,
			killSignal: 'SIGKILL',
		});
		if (result.status === 0) return;
		await new Promise((resolve) => setTimeout(resolve, 1000));
	}
	fail(`Timed out waiting for Docker service ${container}`);
}

async function waitForHttp(url) {
	const deadline = Date.now() + 120_000;
	while (Date.now() < deadline) {
		try {
			const response = await fetch(url);
			if (response.ok) return;
		} catch {
			// Service is still booting.
		}
		await new Promise((resolve) => setTimeout(resolve, 1000));
	}
	fail(`Timed out waiting for HTTP service ${url}`);
}

async function waitForHttpReachable(url) {
	const deadline = Date.now() + 120_000;
	while (Date.now() < deadline) {
		try {
			const response = await fetch(url);
			if (response.status < 500) return;
		} catch {
			// Service is still booting.
		}
		await new Promise((resolve) => setTimeout(resolve, 1000));
	}
	fail(`Timed out waiting for reachable HTTP service ${url}`);
}
