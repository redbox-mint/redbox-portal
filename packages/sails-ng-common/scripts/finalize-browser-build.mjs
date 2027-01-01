import { readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

// Use the ESM implementation of Lodash for tree shaking and point browser
// consumers at the lazy browser Markdown parser.
const output = new URL('../dist/esm/', import.meta.url);
function rewriteModuleSpecifiers(source, filename) {
  const file = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  const edits = [];
  function rewrite(node) {
    if (!node || !ts.isStringLiteralLike(node)) return;
    let specifier = node.text;
    if (specifier === 'lodash') specifier = 'lodash-es';
    else if (/^\.\.?\/internal\/luxon\.cjs$/.test(specifier)) specifier = 'luxon';
    else if (specifier === './markdown-parser.js') specifier = './markdown-parser.browser.js';
    else if (specifier.startsWith('.') && !/\.(?:js|mjs|cjs|json)$/i.test(specifier)) {
      const target = path.resolve(path.dirname(filename), specifier);
      // A declaration may infer import("..") through the public barrel. Native
      // ESM requires ../index.js, whereas appending .js produces the invalid ...js.
      const directory = statSync(target, { throwIfNoEntry: false })?.isDirectory();
      specifier = directory ? specifier.replace(/\/$/, '') + '/index.js' : specifier + '.js';
    }
    if (specifier !== node.text) edits.push({ start: node.getStart(file) + 1, end: node.getEnd() - 1, specifier });
  }
  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      const binding = node.moduleSpecifier.text === 'lodash' && node.importClause?.name;
      if (binding) {
        const start = binding.getStart(file);
        edits.push({ start, end: start, specifier: '* as ' });
      }
      rewrite(node.moduleSpecifier);
    } else if (ts.isExportDeclaration(node)) rewrite(node.moduleSpecifier);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
      rewrite(node.arguments[0]);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) rewrite(node.argument.literal);
    ts.forEachChild(node, visit);
  }
  visit(file);
  // Edit only imports and exports. Preserve strings in templates and configuration.
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    source = source.slice(0, edit.start) + edit.specifier + source.slice(edit.end);
  }
  return source;
}

async function finalize(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = new URL(entry.name, directory);
    if (entry.isDirectory()) {
      await finalize(new URL(`${entry.name}/`, directory));
    } else if (entry.name.endsWith('.js') || entry.name.endsWith('.d.ts')) {
      const source = await readFile(file, 'utf8');
      await writeFile(file, rewriteModuleSpecifiers(source, file.pathname));
    }
  }
}
await finalize(output);
// Keep historical deep imports usable and omit the Node-only adapters.
for (const extension of ['js', 'd.ts'])
  await writeFile(new URL(`markdown-parser.${extension}`, output), "export * from './markdown-parser.browser.js';\n");
for (const extension of ['cjs', 'd.cts']) {
  await unlink(new URL(`node-markdown.${extension}`, output));
  await unlink(new URL(`internal/luxon.${extension}`, output));
}
// This is a package boundary for Node's ESM loader. Repeat the audited side
// effect policy here because bundlers use the nearest package.json.
await writeFile(
  new URL('package.json', output),
  JSON.stringify({ type: 'module', sideEffects: ['./config/dictionary.model.js'] }) + '\n'
);
