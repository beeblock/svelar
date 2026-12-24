import { execSync } from 'node:child_process';
import { closeSync, constants, lstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Command } from '../Command.js';

export const featureDependencies = {
  search: { meilisearch: '^0.64.2' },
  storage: { '@aws-sdk/client-s3': '^3.1150.0', '@aws-sdk/s3-request-presigner': '^3.1150.0' },
  pdf: { pdfkit: '^0.18.0' },
  queue: { ioredis: '^5.11.1', bullmq: '^6.9.0' },
} as const;

type Feature = keyof typeof featureDependencies;

const examples = {
  search: { MEILISEARCH_HOST: 'http://localhost:7700', MEILISEARCH_KEY: '' },
  storage: {
    STORAGE_DISK: 's3', S3_ENDPOINT: 'http://localhost:9000', S3_BUCKET: '',
    S3_REGION: 'us-east-1', S3_ACCESS_KEY: '', S3_SECRET_KEY: '',
  },
  pdf: { PDF_DRIVER: 'pdfkit', GOTENBERG_URL: 'http://localhost:3001' },
  queue: { QUEUE_DRIVER: 'redis', REDIS_HOST: 'localhost', REDIS_PORT: '6379', REDIS_PASSWORD: '' },
} satisfies Record<Feature, Record<string, string>>;

function checkPath(path: string, directory = false): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)) {
    throw new Error(`Expected an app-owned ${directory ? 'directory' : 'file'}, not a link: ${path}`);
  }
  return true;
}

function writeOwned(path: string, content: string, mode: number): void {
  const fd = openSync(path, constants.O_WRONLY | constants.O_NOFOLLOW | mode);
  try {
    writeFileSync(fd, content);
  } finally {
    closeSync(fd);
  }
}

function manifestAt(root: string) {
  const path = join(root, 'package.json');
  if (!checkPath(path)) throw new Error('Run this command from a Svelar app containing package.json.');
  const source = readFileSync(path, 'utf8');
  const pkg = JSON.parse(source.replace(/^\uFEFF/, ''));
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw new Error('Invalid package.json.');
  const sections = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
  for (const key of sections) {
    const section = pkg[key];
    if (section !== undefined && (!section || typeof section !== 'object' || Array.isArray(section)
      || Object.values(section).some(value => typeof value !== 'string' || !value.trim()))) {
      throw new Error(`Invalid ${key} in package.json.`);
    }
  }
  if (pkg.workspaces || !(pkg.dependencies?.['@beeblock/svelar'] || pkg.devDependencies?.['@beeblock/svelar'])) {
    throw new Error('Run this command from a Svelar app with a local @beeblock/svelar dependency, not a workspace root.');
  }
  const declared = (name: string) => sections.some(key => Object.hasOwn(pkg[key] ?? {}, name));
  return { path, source, pkg, declared };
}

function checkInstall(root: string): void {
  checkPath(join(root, 'node_modules'), true);
  for (const file of ['package-lock.json', 'npm-shrinkwrap.json']) checkPath(join(root, file));
  // npm can select an enclosing workspace and rewrite a lockfile outside this app.
  for (let parent = dirname(root); ; parent = dirname(parent)) {
    const path = join(parent, 'package.json');
    if (checkPath(path) && JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')).workspaces) {
      throw new Error('Run with --no-install and install dependencies from the workspace root.');
    }
    if (dirname(parent) === parent) break;
  }
}

export class InstallFeatureCommand extends Command {
  name: string;
  description: string;
  flags = [
    { name: 'dry-run', description: 'Preview changes without writing files or running npm', type: 'boolean' as const },
    { name: 'no-install', alias: 'n', description: 'Skip npm install', type: 'boolean' as const },
  ];

  constructor(private readonly feature: Feature) {
    super();
    this.name = `install:${feature}`;
    this.description = `Add optional ${feature} dependencies and commented .env.example settings`;
  }

  async handle(args: string[], flags: Record<string, unknown>): Promise<void> {
    if (args.length) throw new Error(`${this.name} does not accept positional arguments.`);
    for (const [name, value] of Object.entries(flags)) {
      if (!this.flags.some(flag => flag.name === name) || typeof value !== 'boolean') {
        throw new Error(`Invalid option --${name} for ${this.name}.`);
      }
    }

    const root = process.cwd();
    checkPath(root, true);
    const { path, source, pkg, declared } = manifestAt(root);
    const additions = Object.entries(featureDependencies[this.feature]).filter(([name]) => !declared(name));
    const example = join(root, '.env.example');
    const exists = checkPath(example);
    const original = exists ? readFileSync(example, 'utf8') : '';
    const keys = new Set(Array.from(original.matchAll(/^\s*#?\s*(?:export\s+)?(\w+)\s*=/gm), match => match[1]));
    const samples = Object.entries(examples[this.feature]).filter(([key]) => !keys.has(key));
    const install = additions.length > 0 && !flags['no-install'];
    if (install && !flags['dry-run']) checkInstall(root);

    if (additions.length) this.info(`package.json: add ${additions.map(([name, range]) => name + '@' + range).join(', ')}`);
    if (samples.length) this.info(`.env.example: add comments for ${samples.map(([key]) => key).join(', ')}`);
    if (!additions.length && !samples.length) this.info('No file changes needed.');
    if (flags['dry-run']) {
      this.info(`Dry run: no files changed.${install ? ' Would run npm install.' : ''}`);
      return;
    }

    if (additions.length) {
      pkg.dependencies = { ...pkg.dependencies, ...Object.fromEntries(additions) };
      const indent = source.match(/\n([ \t]+)"/)?.[1] ?? (source.includes('\n') ? '  ' : '');
      const eol = source.includes('\r\n') ? '\r\n' : '\n';
      const json = JSON.stringify(pkg, null, indent).replaceAll('\n', eol);
      const content = (source.startsWith('\uFEFF') ? '\uFEFF' : '') + json + (source.endsWith('\n') ? eol : '');
      writeOwned(path, content, constants.O_TRUNC);
    }
    if (samples.length) {
      const eol = original.includes('\r\n') ? '\r\n' : '\n';
      const prefix = original && !original.endsWith('\n') ? eol : '';
      const block = samples.map(([key, value]) => `# ${key}=${value}`).join(eol);
      writeOwned(example, prefix + block + eol, exists ? constants.O_APPEND : constants.O_CREAT | constants.O_EXCL);
    }
    if (install) {
      this.info('Running npm install...');
      try {
        execSync('npm install', { cwd: root, stdio: 'inherit' });
      } catch (cause) {
        throw new Error('npm install failed. File changes kept; fix the error and run npm install.', { cause });
      }
    } else if (additions.length) {
      this.info('Run npm install to install the new dependencies.');
    }
    this.info('Review .env and src/app.ts manually. No services were started.');
  }
}

export class InstallSearchCommand extends InstallFeatureCommand {
  constructor() { super('search'); }
}
export class InstallStorageCommand extends InstallFeatureCommand {
  constructor() { super('storage'); }
}
export class InstallPdfCommand extends InstallFeatureCommand {
  constructor() { super('pdf'); }
}
export class InstallQueueCommand extends InstallFeatureCommand {
  constructor() { super('queue'); }
}
