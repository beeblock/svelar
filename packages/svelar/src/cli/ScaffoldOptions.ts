import { createInterface } from 'node:readline/promises';
import { featureDependencies } from './commands/InstallFeatureCommand.js';
import { parseModules } from './StarterModules.js';

type Feature = keyof typeof featureDependencies;
const features = Object.keys(featureDependencies) as Feature[];

export async function scaffoldOptions(flags: Record<string, unknown>) {
  const interactive = flags.interactive === true;
  if (interactive && (!process.stdin.isTTY || process.env.CI)) {
    throw new Error('Interactive setup requires a terminal. Use --db, --modules, --features, --flat, --validation and --docker instead.');
  }
  const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : undefined;
  async function option(key: string, prompt: string, fallback: string) {
    if (flags[key] !== undefined) return String(flags[key]).trim().toLowerCase();
    return (await rl?.question(`  ${prompt} (${fallback}) `))?.trim().toLowerCase() || fallback;
  }
  async function yes(key: string, prompt: string) {
    const value = await option(key, prompt + ' [y/N]', 'no');
    if (['true', 'yes', 'y'].includes(value)) return true;
    if (['false', 'no', 'n'].includes(value)) return false;
    throw new Error('Expected yes or no for --' + key);
  }
  try {
    const flat = await yes('flat', 'Use flat folders instead of DDD?');
    const db = await option('db', 'Database [sqlite/postgres/mysql]', 'sqlite');
    if (db !== 'sqlite' && db !== 'postgres' && db !== 'mysql') throw new Error('Use --db=sqlite, postgres or mysql.');
    const modules = parseModules(await option('modules', 'Starter modules [all/none/auth,teams,permissions] (teams and permissions require auth)', 'all'));
    const raw = await option('features', 'Optional drivers [all/none/' + features.join(',') + ']', 'all');
    const requested = raw === 'all' ? features : raw === 'none' ? [] : raw.split(',').map(key => key.trim());
    if (requested.some(key => !Object.hasOwn(featureDependencies, key))) {
      throw new Error('Use --features=all, none or a comma-separated list of ' + features.join(', ') + '.');
    }
    const selected = features.filter(key => requested.includes(key));
    const docker = await yes('docker', 'Generate Docker files?');
    return { db, flat, selected, docker, modules } as const;
  } finally {
    rl?.close();
  }
}
