import ts from 'typescript';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
const files = readdirSync('src', { recursive: true })
  .map((x) => 'src/' + x)
  .filter((x) => x.endsWith('.ts'))
  .sort();
const deps = new Map(),
  rows = [];
const counts = Object.create(null),
  cross = new Map();
for (const name of files) {
  const src = readFileSync(name, 'utf8');
  const file = ts.createSourceFile(name, src, ts.ScriptTarget.Latest, true);
  const area = name.split('/')[1];
  const lines = src.split('\n').length - Number(src.endsWith('\n'));
  counts[area] ??= { files: 0, lines: 0 };
  counts[area].files++;
  counts[area].lines += lines;
  const imports = new Set();
  let fn = 0,
    maxSize = 0,
    largest = '';
  function visit(node) {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier?.text?.startsWith('.') &&
      !node.importClause?.isTypeOnly &&
      !node.isTypeOnly
    ) {
      const to = normalize(join(dirname(name), node.moduleSpecifier.text.replace(/\.js$/, '.ts')));
      if (existsSync(to)) imports.add(to);
    }
    if (ts.isFunctionLike(node) && node.body) {
      fn++;
      const span =
        file.getLineAndCharacterOfPosition(node.body.end).line -
        file.getLineAndCharacterOfPosition(node.getStart(file)).line +
        1;
      if (span > maxSize) {
        maxSize = span;
        largest = node.name?.getText(file) ?? '(anonymous)';
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  deps.set(name, imports);
  for (const target of imports) {
    const b = target.split('/')[1];
    if (b !== area) {
      const key = area + ' -> ' + b;
      cross.set(key, (cross.get(key) ?? 0) + 1);
    }
  }
  rows.push({ name, lines, fn, maxSize, largest, imports: imports.size });
}
for (const r of rows) r.incoming = [...deps.values()].filter((s) => s.has(r.name)).length;
const by = (key) =>
  rows
    .slice()
    .sort((a, b) => b[key] - a[key])
    .slice(0, 8);
const result = {
  files: files.length,
  lines: rows.reduce((s, r) => s + r.lines, 0),
  over1000: rows.filter((r) => r.lines > 1000).length,
  counts,
  functions: by('maxSize'),
  imports: by('imports'),
  cross: [...cross].sort((a, b) => b[1] - a[1]).slice(0, 15),
};
console.log(JSON.stringify(result, null, 2));
