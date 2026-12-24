// Source-level export names and conditions, not signature or packed-artifact validation.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const core = fileURLToPath(new URL('../packages/svelar/', import.meta.url));
const fixture = new URL('./fixtures/core-api-0.8.2.json', import.meta.url);
const commit = '30788a325d7b18e20829e710e8c4e8f52d2aa604';
const inputs = ['package.json', 'tsup.config.ts'];

function workingTree() {
  const paths = readdirSync(join(core, 'src'), { recursive: true })
    .filter(path => /\.(ts|svelte)$/.test(path)).map(path => 'src/' + path.split(sep).join('/'));
  return new Map([...inputs, ...paths].map(path => [path, readFileSync(join(core, path), 'utf8')]));
}

// Only fixture generation needs history. Read blobs in one batch without checking out the release.
function releaseTree() {
  const git = (args, input) => execFileSync('git', args, { cwd: core, input, maxBuffer: 32 << 20 });
  const list = git(['ls-tree', '-rz', commit, '--', ...inputs, 'src']).toString().split('\0')
    .filter(line => /\.(ts|svelte|json)$/.test(line)).map(line => line.split('\t'));
  const data = git(['cat-file', '--batch'], list.map(([meta]) => meta.split(' ')[2] + '\n').join(''));
  let cursor = 0;
  return new Map(list.map(([, path]) => {
    const end = data.indexOf(10, cursor);
    const [, kind, length] = data.toString('ascii', cursor, end).split(' ');
    if (kind !== 'blob') throw new Error('Missing release blob: ' + path);
    cursor = end + 1 + Number(length) + 1;
    return [path, data.toString('utf8', end + 1, cursor - 1)];
  }));
}

function buildEntries(text) {
  const file = ts.createSourceFile('tsup.config.ts', text, ts.ScriptTarget.Latest);
  const call = file.statements.find(ts.isExportAssignment)?.expression;
  const config = call && ts.isCallExpression(call) && call.arguments[0];
  const entry = config && ts.isObjectLiteralExpression(config) && config.properties
    .find(p => ts.isPropertyAssignment(p) && p.name.text === 'entry')?.initializer;
  if (!entry || !ts.isObjectLiteralExpression(entry)) throw new Error('Expected literal tsup entries');
  return new Map(entry.properties.map(p => {
    if (!ts.isPropertyAssignment(p) || !p.name.text || !ts.isStringLiteral(p.initializer)) {
      throw new Error('Unsupported tsup entry: ' + p.getText(file));
    }
    return ['./dist/' + p.name.text + '.js', p.initializer.text];
  }));
}

function publicNames(tree, paths) {
  // Isolate relative imports from the checkout while resolving external types locally.
  const root = resolve(core, '__api__').split(sep).join('/') + '/';
  const files = new Map();
  for (const [path, text] of tree) {
    if (path.endsWith('.svelte')) {
      files.set(root + path + '.d.ts', 'declare const component: unknown; export default component;');
    } else if (path.endsWith('.ts')) files.set(root + path, text);
  }
  const options = {
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022, types: [], noLib: true, noEmit: true, verbatimModuleSyntax: true,
  };
  const host = ts.createCompilerHost(options);
  for (const [key, lookup] of Object.entries({
    fileExists: path => files.has(path), readFile: path => files.get(path), directoryExists: () => true,
  })) {
    const fallback = host[key];
    host[key] = path => path.startsWith(root) || path === root.slice(0, -1) ? lookup(path) : fallback(path);
  }
  const roots = [...paths].map(path => root + path);
  const first = ts.createProgram(roots, options, host);
  const checker = first.getTypeChecker();
  const result = new Map();
  const probes = [];
  for (const path of paths) {
    const file = first.getSourceFile(root + path);
    const symbol = file && checker.getSymbolAtLocation(file);
    if (!symbol) throw new Error('Missing entry module: ' + path);
    result.set(path, { values: [], types: [] });
    for (const name of checker.getExportsOfModule(symbol).map(s => s.name).sort()) {
      probes.push({ path, name });
    }
  }

  // Probe as a consumer: the target of "export type *" can still have a class's value flags.
  const probe = root + 'consumer.ts';
  files.set(probe, probes.map(({ path, name }, i) =>
    'import { ' + JSON.stringify(name) + ' as n' + i + ' } from "./' + path.slice(0, -3) + '.js";'
  ).join('\n'));
  const program = ts.createProgram([...roots, probe], options, host, first);
  const consumer = program.getSourceFile(probe);
  const types = program.getTypeChecker();
  const typeOnly = new Set();
  for (const diagnostic of program.getSemanticDiagnostics(consumer)) {
    if (diagnostic.code !== 1484 && diagnostic.code !== 1485) {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    }
    typeOnly.add(consumer.getLineAndCharacterOfPosition(diagnostic.start).line);
  }
  consumer.statements.forEach((statement, i) => {
    const { path, name } = probes[i];
    const local = statement.importClause.namedBindings.elements[0].name;
    const target = types.getAliasedSymbol(types.getSymbolAtLocation(local));
    if (!target.declarations?.length) throw new Error('Unresolved export: ' + path + ' ' + name);
    const names = result.get(path);
    if (!typeOnly.has(i) && target.flags & ts.SymbolFlags.Value) names.values.push(name);
    if (typeOnly.has(i) || target.flags & (ts.SymbolFlags.Type | ts.SymbolFlags.Namespace)) names.types.push(name);
  });
  return result;
}

export function surface(tree) {
  const pkg = JSON.parse(tree.get('package.json'));
  const builds = buildEntries(tree.get('tsup.config.ts'));
  const entries = {};
  const sources = new Map();
  for (const [key, mapping] of Object.entries(pkg.exports)) {
    const conditions = typeof mapping === 'string' ? { default: mapping } : mapping;
    entries[key] = { conditions };
    for (const target of Object.values(conditions)) {
      const path = target.startsWith('./dist/') && target.endsWith('.js')
        ? builds.get(target) : target.replace(/^\.\/dist\/(.+)\.d\.ts$/, './src/$1.ts').slice(2);
      if (!path) throw new Error('Missing tsup entry: ' + key + ' ' + target);
      const wildcard = path.endsWith('/*');
      const matches = wildcard ? [...tree.keys()].filter(p => p.startsWith(path.slice(0, -1))) : [path];
      if (!matches.length) throw new Error('Empty wildcard: ' + key);
      for (const match of matches) {
        const subpath = wildcard ? key.slice(0, -1) + match.slice(path.length - 1) : key;
        if (!tree.has(match)) throw new Error('Missing source: ' + subpath + ' ' + match);
        if (sources.has(subpath) && sources.get(subpath) !== match) {
          throw new Error('Inconsistent entry sources: ' + subpath);
        }
        sources.set(subpath, match);
        entries[subpath] ??= {};
      }
    }
  }
  const names = publicNames(tree, new Set([...sources.values()].filter(path => path.endsWith('.ts'))));
  for (const [key, source] of sources) Object.assign(entries[key], names.get(source));
  return { version: pkg.version, entries };
}

export function regressions(baseline, current) {
  const errors = [];
  for (const [key, prior] of Object.entries(baseline.entries)) {
    const next = current.entries[key];
    if (!next) {
      errors.push(key + ': missing subpath');
      continue;
    }
    const order = Object.keys(next.conditions ?? {});
    let previous = -1;
    for (const [condition, target] of Object.entries(prior.conditions ?? {})) {
      if (next.conditions?.[condition] !== target) {
        errors.push(key + ': expected ' + condition + ' -> ' + target);
        continue;
      }
      const position = order.indexOf(condition);
      if (position < previous || order.slice(0, position).includes('default')) {
        errors.push(key + ': changed condition priority: ' + condition);
      }
      previous = position;
    }
    for (const kind of ['values', 'types']) {
      const missing = prior[kind]?.filter(name => !next[kind]?.includes(name));
      if (missing?.length) errors.push(key + ': missing ' + kind + ': ' + missing.join(', '));
    }
  }
  return errors;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--baseline') {
    const baseline = surface(releaseTree());
    if (baseline.version !== '0.8.2') throw new Error('Unexpected release version');
    console.log(JSON.stringify({ commit, ...baseline }, null, 2));
  } else {
    const baseline = JSON.parse(readFileSync(fixture, 'utf8'));
    if (baseline.commit !== commit || baseline.version !== '0.8.2') throw new Error('Wrong API baseline');
    const errors = regressions(baseline, surface(workingTree()));
    if (errors.length) {
      console.error(errors.join('\n'));
      process.exitCode = 1;
    } else console.log('Public API compatible with 0.8.2 (' + Object.keys(baseline.entries).length + ' paths)');
  }
}
