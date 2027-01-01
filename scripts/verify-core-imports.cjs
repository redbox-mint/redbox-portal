// Enforce the installed core boundary in packages, entry points and JS tooling.
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');
const ts = require('typescript');

const root = process.cwd();
const coreDist = path.join(root, 'packages/redbox-core/dist');
const ignoredDirectories = new Set(['node_modules', 'dist', 'dist-test', 'dist-scripts', 'coverage', '.tmp', '.git']);
const codeExtension = /\.[cm]?[jt]sx?$/;
const historicalEvidence = /^support\/specs\/(?:[^/]+\/)*evidence(?:\/|$)/;
const allowedImports = new Map([
  // Packed upgrade probes intentionally exercise these existing compatibility exports.
  ['support/integration-testing/packed-legacy-hook.cts', ['@researchdatabox/redbox-core/dist/config']],
  ['support/integration-testing/packed-native-state.mjs', ['@researchdatabox/redbox-core/dist/services']],
  // TODO: Replace this when native route normalization has a supported entry point.
  ['support/documentation/src/check.ts', ['packages/redbox-core/dist/http/fastify/routes']],
]);

let failures = 0;

function isPrivatePath(file, specifier) {
  if (/^@researchdatabox\/redbox-core\/dist(?:\/|$)/.test(specifier)) return true;
  if (/^(?:\.{1,2}\/)*packages\/redbox-core\/dist(?:\/|$)/.test(specifier)) return true;
  if (!specifier.startsWith('.') && !path.isAbsolute(specifier)) return false;
  const target = path.resolve(path.dirname(file), specifier);
  return target === coreDist || target.startsWith(coreDist + path.sep);
}

function isIdentifier(node, name) {
  return ts.isIdentifier(node) && node.text === name;
}

function isImportMeta(node) {
  return ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword && node.name.text === 'meta';
}

function isRequireLoader(node) {
  if (isIdentifier(node, 'require')) return true;
  if (!ts.isCallExpression(node)) return false;
  const factory = node.expression;
  if (isIdentifier(factory, 'createRequire')) return true;
  if (!ts.isPropertyAccessExpression(factory) || factory.name.text !== 'createRequire') return false;
  const module = factory.expression;
  if (!ts.isCallExpression(module) || !isIdentifier(module.expression, 'require')) return false;
  const [specifier] = module.arguments;
  return specifier && ts.isStringLiteralLike(specifier) && ['module', 'node:module'].includes(specifier.text);
}

function moduleSpecifier(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference))
    return node.moduleReference.expression;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  if (!ts.isCallExpression(node)) return undefined;

  const callee = node.expression;
  const resolvesModule =
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === 'resolve' &&
    (isImportMeta(callee.expression) || isRequireLoader(callee.expression));
  if (callee.kind === ts.SyntaxKind.ImportKeyword || isRequireLoader(callee) || resolvesModule)
    return node.arguments[0];
}

function filePathFromUrl(url, base) {
  try {
    return fileURLToPath(new URL(url, base));
  } catch {
    // Non-file URLs and invalid module URLs do not resolve into the checkout.
    return undefined;
  }
}

function checkFile(file) {
  const relativeFile = path.relative(root, file).split(path.sep).join('/');
  const allowed = allowedImports.get(relativeFile) ?? [];
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  function report(specifier, location, target = specifier) {
    if (allowed.includes(specifier) || !isPrivatePath(file, target)) return;
    const { line } = source.getLineAndCharacterOfPosition(location.getStart(source));
    console.error(`${relativeFile}:${line + 1}: import redbox-core through its package entry (${specifier})`);
    failures++;
  }
  function visit(node) {
    const specifier = moduleSpecifier(node);
    if (specifier && ts.isStringLiteralLike(specifier)) {
      const target = specifier.text.startsWith('file:') ? filePathFromUrl(specifier.text) : specifier.text;
      if (target !== undefined) report(specifier.text, specifier, target);
    }
    if (specifier && ts.isNewExpression(specifier) && isIdentifier(specifier.expression, 'URL')) {
      const [relative, base] = specifier.arguments ?? [];
      if (
        relative &&
        ts.isStringLiteralLike(relative) &&
        base &&
        ts.isPropertyAccessExpression(base) &&
        base.name.text === 'url' &&
        isImportMeta(base.expression)
      ) {
        const target = filePathFromUrl(relative.text, pathToFileURL(file));
        if (target !== undefined) report(relative.text, relative, target);
      }
    }
    // A workspace-root path is also private when built with path.join/resolve.
    if (specifier && ts.isCallExpression(specifier) && ts.isPropertyAccessExpression(specifier.expression)) {
      const { expression, name } = specifier.expression;
      if (
        ts.isIdentifier(expression) &&
        expression.text === 'path' &&
        (name.text === 'join' || name.text === 'resolve')
      ) {
        const pieces = specifier.arguments.filter(ts.isStringLiteralLike);
        if (pieces.length) report(pieces.map(piece => piece.text).join('/'), pieces[0]);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

function visitDirectory(directory, recursive = true) {
  if (historicalEvidence.test(path.relative(root, directory).split(path.sep).join('/'))) return;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (recursive && entry.isDirectory() && !entry.name.startsWith('.') && !ignoredDirectories.has(entry.name))
      visitDirectory(file);
    else if (entry.isFile() && codeExtension.test(entry.name)) checkFile(file);
  }
}

visitDirectory(root, false);
visitDirectory(path.join(root, 'scripts'));
visitDirectory(path.join(root, 'support'));
for (const entry of fs.readdirSync(path.join(root, 'packages'), { withFileTypes: true })) {
  if (entry.isDirectory() && entry.name !== 'redbox-core') visitDirectory(path.join(root, 'packages', entry.name));
}
if (failures) process.exitCode = 1;
else console.log('PASS cross-package core imports use the package entry');
