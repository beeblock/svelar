// Read-only source traceability. No app bootstrap, built package or test execution.
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const core = fileURLToPath(new URL('../packages/svelar/', import.meta.url));
const read = path => readFileSync(join(core, path), 'utf8');

function files(directory, pattern) {
  return readdirSync(join(core, directory), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && pattern.test(entry.name))
    .map(entry => join(entry.parentPath, entry.name).slice(core.length).split(sep).join('/'))
    .sort();
}

// Read the literal entry map, not executable tsup configuration.
function buildEntries() {
  const file = ts.createSourceFile('tsup.config.ts', read('tsup.config.ts'), ts.ScriptTarget.Latest);
  const call = file.statements.find(ts.isExportAssignment)?.expression;
  const config = call && ts.isCallExpression(call) && call.arguments[0];
  const entry = config && ts.isObjectLiteralExpression(config) && config.properties
    .find(p => ts.isPropertyAssignment(p) && p.name.text === 'entry')?.initializer;
  if (!entry || !ts.isObjectLiteralExpression(entry)) throw new Error('Expected literal tsup entries');
  return new Map(entry.properties.map(p => {
    if (!ts.isPropertyAssignment(p) || !p.name.text || !ts.isStringLiteral(p.initializer)) {
      throw new Error('Unsupported tsup entry: ' + p.getText(file));
    }
    return ['dist/' + p.name.text + '.js', p.initializer.text];
  }));
}

export function references(path, text) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest);
  const refs = [];
  function add(node, kind) {
    if (!node || !ts.isStringLiteralLike(node)) return;
    refs.push({ specifier: node.text, kind, line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1 });
  }
  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const names = clause?.namedBindings;
      const typeOnly = clause?.isTypeOnly || (!clause?.name && names && ts.isNamedImports(names)
        && names.elements.length > 0 && names.elements.every(item => item.isTypeOnly));
      add(node.moduleSpecifier, typeOnly ? 'type' : 'static');
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node.argument.literal, 'type');
    } else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) add(node.arguments[0], 'dynamic');
      if (ts.isIdentifier(node.expression) && node.expression.text === 'require') add(node.arguments[0], 'require');
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return refs;
}

export function inventory() {
  const pkg = JSON.parse(read('package.json'));
  const entries = buildEntries();
  const sources = new Set(files('src', /\.(ts|svelte)$/));
  const modules = new Map();
  const group = path => path === 'src/index.ts' ? '.' : path.split('/')[1];
  for (const source of sources) {
    const name = group(source);
    if (!modules.has(name)) modules.set(name, { name, files: 0, entries: [], exports: [], imports: [], typeOnly: [] });
    modules.get(name).files++;
  }
  for (const [output, source] of entries) {
    if (!sources.has(source)) throw new Error('Missing tsup source: ' + source);
    modules.get(group(source)).entries.push(output);
  }
  const targets = new Map();
  for (const [key, value] of Object.entries(pkg.exports)) {
    if (key === './package.json') continue;
    const target = posix.normalize(value.import ?? value.svelte);
    const source = entries.get(target) ?? target;
    if (!sources.has(source) && !(source.endsWith('/*') && modules.has(group(source)))) {
      throw new Error('Unmapped package export: ' + key);
    }
    modules.get(group(source)).exports.push(key);
    targets.set(key === '.' ? pkg.name : pkg.name + key.slice(1), source);
  }
  function sourceFor(test, specifier) {
    let path = specifier.startsWith('.') ? posix.join(posix.dirname(test), specifier) : targets.get(specifier);
    if (!path) {
      for (const [pattern, target] of targets) {
        if (pattern.endsWith('/*') && specifier.startsWith(pattern.slice(0, -1))) {
          path = target.slice(0, -1) + specifier.slice(pattern.length - 1);
          break;
        }
      }
    }
    if (!path) return;
    return entries.get(path) ?? [path, path.replace(/\.js$/, '.ts'), path + '.ts', path + '/index.ts']
      .find(candidate => sources.has(candidate));
  }

  const tests = files('tests', /\.test\.ts$/).map(test => {
    const links = [];
    const types = new Set(), imports = new Set();
    for (const ref of references(test, read(test))) {
      const source = sourceFor(test, ref.specifier);
      if (!source) continue;
      links.push({ ...ref, source });
      (ref.kind === 'type' ? types : imports).add(group(source));
    }
    for (const name of imports) modules.get(name).imports.push(test);
    for (const name of types) if (!imports.has(name)) modules.get(name).typeOnly.push(test);
    return { test, classification: imports.size ? 'value' : types.size ? 'type-only' : 'no-direct-link', links };
  });
  return {
    version: pkg.version,
    scope: 'Direct literal test imports only, not execution or coverage. Excludes transitive helpers, generated code, computed imports and external harnesses.',
    sourceFiles: sources.size,
    modules: [...modules.values()],
    tests,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(inventory(), null, 2));
}
