'use strict';
// Read-only SR-055 closure: committed source, or an extracted/installed artifact.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const git = (...args) => execFileSync('git', ['--no-replace-objects', '-c', 'core.quotePath=false', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
function committedFiles(id) {
  if (!/^[0-9a-f]{40}$/.test(id || '') || git('cat-file', '-t', id) !== 'commit\n')
    throw new Error('Expected full commit OID');
  if (git('rev-parse', '--show-prefix') !== '\n') throw new Error('Run from repository root');
  const names = git('ls-tree', '-rz', '--name-only', id).split('\0');
  if (names.pop() !== '' || !names.length || names.some(name => /[:\x00-\x1f"\\\ufffd]/.test(name)))
    throw new Error('Empty tree or ambiguous Git path');
  return names;
}
function grep(...args) {
  try {
    return git('grep', '--no-color', '--full-name', ...args)
      .split('\n')
      .filter(Boolean);
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
}
const artifact = process.argv[2] === '--tree';
if (process.argv.length !== (artifact ? 4 : 3) || (artifact && !process.argv[3]))
  throw new Error('Specify one commit or --tree directory');
const tree = artifact ? fs.realpathSync(process.argv[3]) : null;
const commit = artifact ? null : process.argv[2];
const violations = [],
  classified = [],
  dependencies = [];
const forbidden = name => {
  if (!name) return false;
  const leaf = name.split('/').at(-1);
  const historical = new Set([
    '@researchdatabox/sails-ng-common',
    '@researchdatabox/sails-hook-redbox-storage-mongo',
    '@researchdatabox/sails-hook-redbox-pdfgen',
  ]);
  return (
    /^@sailshq\//.test(name) ||
    leaf === 'sails' ||
    leaf === 'sails.io.js' ||
    leaf === 'skipper' ||
    leaf.startsWith('skipper-') ||
    (leaf.startsWith('sails-') && !historical.has(name)) ||
    leaf === 'waterline' ||
    leaf.startsWith('waterline-')
  );
};
const script = file => /\.(?:[cm]?[jt]s|[jt]sx)(?:\.hbs)?$/i.test(file);
const artifactFile = file => script(file) || /\.(?:json|hbs|sh|ya?ml|ejs|template)$/i.test(file);
const aliasScripts = new Set();
const acceptanceFile = 'test/fixtures/sails-retirement/http-acceptance.current.json';
const promotionFiles = new Map([
  ['support/specs/waterline-retirement/evidence/p8-v/runners/run-promotion.sh', 'ac753fe09206113429a20cea482ad3ab11e74dfb384e7a97ecd4fb345908e1ac'],
  ['support/specs/waterline-retirement/evidence/p9-b/runners/run-promotion.sh', '397d3ac01ac89ba9e9ecd415b6a3c5b4aa608fb6ae29fca11f8cbddb1b27ee17'],
]);
const digest = text => require('node:crypto').createHash('sha256').update(text).digest('hex');
// Independent #5077 route and input projection. Never derive the expected hash from the audited tree.
function inspectAcceptance(source) {
  const snapshot = JSON.parse(source);
  // Require the generator's encoding, including unique keys and unescaped source excerpts.
  if (JSON.stringify(snapshot, null, 2) + '\n' !== source || !Array.isArray(snapshot.rows))
    throw new Error('Invalid HTTP acceptance serialization');
  const identity = snapshot.rows.map(row => [
    ...['id', 'method', 'path', 'controller', 'action'].map(key => Object.hasOwn(row, key) ? [row[key]] : []),
    ...['file', 'action', 'line', 'inputs'].map(key => Object.hasOwn(row.baseline, key) ? [row.baseline[key]] : []),
  ]);
  if (digest(JSON.stringify([snapshot.baseline, identity])) !== 'a3022e1983b5cba441642756fe7f0d06c621650a2f575b09a69e9ad08fdab707')
    throw new Error('Changed HTTP acceptance route or input identity');
  let excerpts = 0;
  for (const row of snapshot.rows) {
    for (const input of row.baseline.inputs ?? []) {
      if (/\bsails\.(?:config|log)\b/.test(input.context)) {
        excerpts++;
        input.context = '';
      }
    }
  }
  // Inspect keys and values before HTML and shell comment handling. JSON has neither.
  const remainder = JSON.stringify(snapshot);
  if (/\b(?:sails|Sails)\.[A-Za-z]|\bsails_[A-Za-z_]|sails (?:lift|lower)/.test(remainder))
    throw new Error('Unexpected legacy content outside frozen HTTP excerpts');
  return { excerpts, remainder };
}
let files, read;
if (!tree) {
  files = committedFiles(commit);
  const candidates = new Set(
    grep(
      '-l',
      '-I',
      '-E',
      '(^|[^[:alnum:]_$])(req|res|io)([^[:alnum:]_$]|$)|sails|Sails|waterline|skipper|@sailshq|req\\.(file|param|allParams|validate)|res\\.(view|ok|badRequest|serverError|notFound|forbidden|negotiate|jsonx)|io\\.socket|declare[[:space:]]+((const|var|let)[[:space:]]+[[:alnum:]_]*Service|global)',
      commit,
      '--',
      '.'
    ).map(file => file.slice(commit.length + 1))
  );
  const tracked = new Set(files);
  for (const file of candidates) if (!tracked.has(file)) throw new Error('Untracked grep result');
  files = files.filter(file => file === acceptanceFile || promotionFiles.has(file) || candidates.has(file) || /package(?:-lock)?\.json$/.test(file));
  read = file => git('show', `${commit}:${file}`);
} else {
  const selected = new Set();
  const relativeName = real => path.relative(tree, real).split(path.sep).join('/');
  const seen = new Set();
  const manifestDirs = new Set();
  // Only resolve a child after checking its parent. Broken links fail closed.
  function checked(full, optional = false) {
    if (optional && !fs.lstatSync(full, { throwIfNoEntry: false })) return null;
    const real = fs.realpathSync(full);
    const rel = path.relative(tree, real);
    if (path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep))
      throw new Error('Artifact link escapes root: ' + full);
    return real;
  }
  function walk(directory) {
    const real = checked(directory);
    if (seen.has(real)) return;
    seen.add(real);
    const relative = relativeName(real);
    for (const item of fs.readdirSync(real, { withFileTypes: true })) {
      if (['.git', 'coverage', 'test-results', 'playwright-report'].includes(item.name)) continue;
      const name = relative ? relative + '/' + item.name : item.name;
      const full = checked(path.join(real, item.name));
      if (item.name === '.tmp') {
        const assets = checked(path.join(full, 'public'), true);
        if (assets) walk(assets);
      } else if (fs.statSync(full).isDirectory()) {
        if (item.name === 'node_modules') manifests(full);
        else walk(full);
      } else {
        const physical = relativeName(full);
        if (artifactFile(physical)) selected.add(physical);
        if (physical !== name && artifactFile(name)) {
          // An alias may introduce a script suffix or a manifest role. Never
          // borrow a location-specific fixture exception from the link name.
          if (script(name) && !script(physical)) {
            aliasScripts.add(name);
            selected.add(name);
          } else if (!script(name)) selected.add(name);
        }
      }
    }
  }
  function manifests(directory, scoped = false) {
    const real = checked(directory);
    const key = (scoped ? 'scope:' : 'modules:') + real;
    if (manifestDirs.has(key)) return;
    manifestDirs.add(key);
    const relative = relativeName(real);
    for (const item of fs.readdirSync(real, { withFileTypes: true })) {
      if (item.name.startsWith('.')) continue;
      const full = checked(path.join(real, item.name));
      const name = relative ? relative + '/' + item.name : item.name;
      if (!fs.statSync(full).isDirectory()) continue;
      if (!scoped && item.name.startsWith('@')) {
        manifests(full, true);
        continue;
      }
      const manifest = checked(path.join(full, 'package.json'), true);
      if (manifest) {
        const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'));
        if (forbidden(pkg.name || item.name))
          dependencies.push({ file: name + '/package.json', name: pkg.name || item.name,
            version: pkg.version, reason: 'Installed package' });
        if (pkg.redbox || /^(?:redbox-hook-|@researchdatabox\/)/.test(pkg.name || '')) walk(full);
      }
      const nested = checked(path.join(full, 'node_modules'), true);
      if (nested) manifests(nested);
    }
  }
  walk(tree);
  files = [...selected].sort();
  read = file => fs.readFileSync(checked(path.join(tree, file)), 'utf8');
}
const sassPin = 'npm:sass@2.2.0';
function sassSection(file, name) {
  if (file === 'package.json' && name === 'redbox-portal') return 'devDependencies';
  if (file === 'packages/redbox-core/package.json' && name === '@researchdatabox/redbox-core') return 'dependencies';
  return null;
}
const fixtureFiles = new Set(['record-hook-names.cjs', 'persisted-record-hooks.cjs', 'portal-reference.cjs']);
const wsuConversionNames = {
  'sails.services.planattachmentservice.preserveIds': 'wsu.plan.preserveIds',
  'sails.services.publicationembargoservice.releaseOnTransition': 'wsu.publication.releaseOnTransition',
  'sails.services.publicationembargoservice.validatePublication': 'wsu.publication.validatePublication',
  'sails.services.metadataoutputstriggerservice.produceMetadataFiles': 'wsu.publication.produceMetadataFiles',
};
// These permanent JSON inputs contain historical source data, never executable code.
const dataFixtures = new Set([
  'test/fixtures/sails-retirement/configuration-inventory.json',
  'test/fixtures/sails-retirement/configuration-acceptance.json',
  'test/fixtures/sails-retirement/http-acceptance.json',
  'test/fixtures/sails-retirement/released-v5-upgrade-fixture.json',
  'test/fixtures/sails-retirement/released-v5-p4-results.json',
  'support/tooling/sails-retirement/source-inventory.json',
]);
const doc = file => /(^|\/)(?:support\/(?:specs|wiki|docs)\/|skills\/)/.test(file) || /\.md(?:\.hbs)?$/.test(file);
for (const input of files) {
  let source = read(input);
  const file = aliasScripts.has(input) ? 'linked-source/' + Buffer.from(input).toString('hex') + path.extname(input.replace(/\.hbs$/i, '')) : input;
  if (file === acceptanceFile) {
    try {
      const { excerpts, remainder } = inspectAcceptance(source);
      classified.push({ file, reason: 'Pinned #5077 HTTP baseline input contexts', excerpts });
      source = remainder;
    } catch {
      violations.push({ file, reason: 'Invalid or changed HTTP acceptance evidence' });
      continue;
    }
  }
  if (promotionFiles.has(file)) {
    if (digest(source) !== promotionFiles.get(file)) {
      violations.push({ file, reason: 'Changed historical promotion executable' });
      continue;
    } else {
      // Only the frozen environment reset is evidence. Scan the remaining script normally.
      source = source.replace(/^unset sails_persistence__groups__(?:vocabulary|branding)__backend RBPORTAL_(?:VOCABULARY|BRANDING)_BACKEND$/m, '');
      classified.push({ file, reason: 'Pinned #5077 promotion environment reset' });
    }
  }
  if (dataFixtures.has(file)) {
    try {
      JSON.parse(source);
      classified.push({ file, reason: 'Parsed historical JSON fixture data; no executable source is exempted' });
    } catch {
      violations.push({ file, reason: 'Historical data fixture must remain valid JSON' });
    }
    continue;
  }
  if (/package\.json$/.test(file)) {
    const pkg = JSON.parse(source);
    const ownerSection = sassSection(file, pkg.name);
    if (ownerSection && !Object.hasOwn(pkg[ownerSection] ?? {}, 'redbox-sass'))
      violations.push({ file, reason: 'Missing owned Sass alias' });
    // Only owned manifests must pin declared dependencies. Third-party manifests are not rewritten.
    for (const group of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'])
      for (const [name, version] of Object.entries(pkg[group] || {})) {
        if (forbidden(name)) dependencies.push({ file, group, name, version });
        if (name === 'redbox-sass'
          ? group !== ownerSection || version !== sassPin
          : !/^(?:file:|\.\.?\/|workspace:|\d+\.\d+\.\d+(?:-[\w.-]+)?$)/.test(version))
          violations.push({ file, reason: 'Owned dependency is not exactly pinned', name, version });
      }
    continue;
  }
  if (/package-lock\.json$/.test(file)) {
    const { packages = {} } = JSON.parse(source);
    const section = sassSection(file.replace('package-lock.json', 'package.json'), packages['']?.name);
    if (section) {
      const compiler = packages['node_modules/redbox-sass'];
      if (
        packages[''][section]?.['redbox-sass'] !== sassPin ||
        compiler?.name !== 'sass' || compiler.version !== '2.2.0' || compiler.link ||
        compiler.resolved !== 'https://registry.npmjs.org/sass/-/sass-2.2.0.tgz' ||
        compiler.integrity !== 'sha512-+siJGE7GCLFbsU2n1E0QsqE0qwCqDRFTkCV12yfjTvHGT5i/n5GRYQia+IdbSQgKmAi6kxiZbd9ePPKqPA2RkA=='
      ) violations.push({ file, reason: 'Invalid Sass alias lock or registry artifact' });
    }
    for (const [entry, item] of Object.entries(packages)) {
      const name = item.name || entry.split('node_modules/').at(-1);
      if (forbidden(name)) dependencies.push({ file, entry, name, version: item.version });
      for (const name of Object.keys(item.dependencies || {}))
        if (forbidden(name)) dependencies.push({ file, entry, name, reason: 'Required dependency edge' });
    }
    continue;
  }
  if (
    !(script(file) && /\b(?:req|res|io)\b/.test(source)) &&
    !/sails|Sails|waterline|skipper|@sailshq|req\.(?:file|param|allParams|validate)|res\.(?:view|ok|badRequest|serverError|notFound|forbidden|negotiate|jsonx)|io\.socket|declare\s+(?:(?:const|var|let)\s+\w+Service|global)/.test(
      source
    )
  )
    continue;
  if (doc(file) && !script(file) && !/\.(?:sh|ejs|template|hbs)$/i.test(file)) {
    classified.push({ file, reason: 'Documentation/historical evidence or agent guidance' });
    continue;
  }
  if (file === '.gitignore') {
    classified.push({ file, reason: 'Ignored historical artifact names' });
    continue;
  }
  if (!script(file)) {
    let executableText = source;
    let previous;
    // Removing one comment can join fragments into another opening delimiter.
    do {
      previous = executableText;
      executableText = executableText.replace(/<!--[\s\S]*?-->/g, '');
    } while (executableText !== previous);
    executableText = executableText.replace(/<!--[\s\S]*$/, '').replace(/^\s*#.*$/gm, '');
    if (/\bsails\.[A-Za-z]|\bSails\.[A-Za-z]|\bsails_[A-Za-z_]|sails lift|sails lower/.test(executableText)) {
      if (file === 'support/integration-testing/rehearse-sails-retirement-recovery.sh')
        classified.push({
          file,
          reason:
            'Historical released-v5 process inputs for source/recovery proof only; never v6 application configuration',
        });
      else violations.push({ file, reason: 'Non-JavaScript executable/template legacy path requires review' });
    } else
      classified.push({ file, reason: 'Historical package/task names, styles, schema descriptions or HTML comments' });
    continue;
  }
  const ast = ts.createSourceFile(file.replace(/\.hbs$/, ''), source, ts.ScriptTarget.Latest, true);
  let findings = 0;
  function classify(node, reason) {
    classified.push({ file, line: ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1, reason });
    findings++;
  }
  function fail(node, reason) {
    violations.push({ file, line: ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1, reason });
    findings++;
  }
  function assertion(node) {
    for (let n = node.parent; n; n = n.parent) {
      if (ts.isExpressionStatement(n)) return n.getText(ast);
      if (ts.isStatement(n)) return '';
    }
    return '';
  }
  function visit(node) {
    if (ts.isStringLiteralLike(node)) {
      const parent = node.parent;
      const moduleSpecifier =
        ((ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) && parent.moduleSpecifier === node) ||
        (ts.isExternalModuleReference(parent) && parent.expression === node) ||
        (ts.isCallExpression(parent) &&
          parent.arguments[0] === node &&
          ((ts.isIdentifier(parent.expression) && parent.expression.text === 'require') ||
            parent.expression.kind === ts.SyntaxKind.ImportKeyword));
      const parts = node.text.split('/');
      const packageName = node.text.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
      if (moduleSpecifier && forbidden(packageName)) {
        fail(node, 'Retired framework module import');
        return;
      }
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const unwrap = expression => {
        while (ts.isParenthesizedExpression(expression) || ts.isNonNullExpression(expression) ||
          ts.isAsExpression(expression) || ts.isTypeAssertionExpression(expression) ||
          ts.isSatisfiesExpression(expression)) expression = expression.expression;
        return expression;
      };
      const receiver = unwrap(node.expression);
      const key = ts.isElementAccessExpression(node) && node.argumentExpression
        ? unwrap(node.argumentExpression) : undefined;
      const member = ts.isPropertyAccessExpression(node) ? node.name.text
        : key && ts.isStringLiteralLike(key) ? key.text : undefined;
      const oldHelpers = {
        req: /^(?:file|param|allParams|validate)$/,
        res: /^(?:view|ok|badRequest|serverError|notFound|forbidden|negotiate|jsonx)$/,
        io: /^socket$/,
      };
      if (ts.isIdentifier(receiver) && Object.hasOwn(oldHelpers, receiver.text) &&
          oldHelpers[receiver.text].test(member)) {
        const ownedParameterInput =
          /\/redbox-core\/(?:src|dist)\/(?:forms\/ContextVariables|queries\/Reports)\.[jt]s$/.test(file);
        const fixtureParameterInput =
          /\/redbox-core\/test\/(?:controllers\/(?:AdminController|webservice\/UserManagementController)|services\/(?:ReportsService|TranslationService))\.test\.ts$/.test(
            file
          );
        if (
          ts.isPropertyAccessExpression(node) && !node.questionDotToken &&
          ts.isIdentifier(node.expression) && node.expression.text === 'req' &&
          node.name.text === 'param' &&
          (ownedParameterInput || fixtureParameterInput)
        )
          classify(node, 'Explicit finite parameter input or fixture data reader; no framework request/helper binding');
        else fail(node, 'Retired framework request/response/socket helper');
      }
    }
    if (ts.isIdentifier(node) && /^(?:sails|Sails)$/.test(node.text)) {
      const check = assertion(node);
      if (
        /(?:assert\.(?:equal|strictEqual)\([^,]+,\s*undefined(?:\s*[,)]|$)|expect\([^;]+\.sails\)\.to\.equal\(undefined\))/.test(
          check
        )
      )
        classify(node, 'Assertion that the retired global is absent');
      else if (
        ts.isPropertyAssignment(node.parent) &&
        node.parent.name === node &&
        node.parent.initializer.kind === ts.SyntaxKind.FalseKeyword
      )
        classify(node, 'Diagnostic records the absent runtime');
      else if (
        /^(?:packages|node_modules\/@researchdatabox)\/redbox-core\/test\/loader\/retirement\.test\.ts$/.test(file) &&
        ts.isPropertyAssignment(node.parent) &&
        node.parent.name === node
      )
        classify(node, 'Negative stale registration metadata fixture; module must not execute');
      else if (
        /\/redbox-dev-tools\/(?:src|dist)\/cli\.[jt]s$/.test(file) &&
        ts.isPropertyAccessExpression(node.parent) &&
        node.parent.name === node &&
        node.parent.getText(ast) === 'pkg.sails' &&
        ts.isBinaryExpression(node.parent.parent) &&
        node.parent.parent.getText(ast) === 'pkg.sails != null' &&
        ts.isIfStatement(node.parent.parent.parent) &&
        node.parent.parent.parent.thenStatement.getText(ast) ===
          "findings.push('sails: remove legacy hook discovery metadata');"
      )
        classify(node, 'Offline manifest rejection check; legacy metadata is never loaded');
      else if (
        /\/redbox-dev-tools\/test\/cli\.test\.ts$/.test(file) &&
        ((ts.isPropertyAssignment(node.parent) && node.parent.name === node) ||
          (ts.isPropertyAccessExpression(node.parent) &&
            node.parent.name === node &&
            node.parent.getText(ast) === 'pkg.sails'))
      )
        classify(node, 'Negative CLI manifest fixture; subprocess must reject v6 legacy metadata');
      else if (
        file === 'support/tooling/sails-retirement/inventory.cjs' &&
        ((ts.isPropertyAssignment(node.parent) &&
          node.parent.name.getText(ast) === 'sails' &&
          node.parent.initializer.getText(ast) === 'pkg.sails ?? null') ||
          (ts.isPropertyAccessExpression(node.parent) &&
            node.parent.getText(ast) === 'pkg.sails' &&
            ts.isBinaryExpression(node.parent.parent) &&
            node.parent.parent.getText(ast) === 'pkg.sails ?? null' &&
            ts.isPropertyAssignment(node.parent.parent.parent) &&
            node.parent.parent.parent.name.getText(ast) === 'sails'))
      )
        classify(node, 'Offline inventory records a manifest metadata value; no runtime loading');
      else fail(node, 'Executable/type Sails identifier');
    }
    if (ts.isVariableStatement(node)) {
      let globalAugmentation = false;
      for (let scope = node.parent; scope; scope = scope.parent)
        if (ts.isModuleDeclaration(scope) && scope.flags & ts.NodeFlags.GlobalAugmentation) globalAugmentation = true;
      const declared = node.modifiers?.some(m => m.kind === ts.SyntaxKind.DeclareKeyword);
      const moduleExport =
        ts.isExternalModule(ast) &&
        !globalAugmentation &&
        node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword);
      if (declared || globalAugmentation)
        for (const declaration of node.declarationList.declarations)
          if (ts.isIdentifier(declaration.name) && /Service$/.test(declaration.name.text)) {
            if (moduleExport) classify(declaration, 'Explicit module export declaration; no ambient global');
            else fail(declaration, 'Ambient service global declaration');
          }
    }
    if (
      (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) &&
      /\bsails\.[A-Za-z]|\bSails\.[A-Za-z]|generateAllShims|(?:globalThis|global)\.sails\s*=|(?:require|import)\(['"]sails['"]\)/.test(
        ts.isStringLiteralLike(node) ? node.text : node.getText(ast)
      )
    ) {
      const ownAudit = file === 'support/tooling/sails-retirement/retirement-closure.cjs';
      const comparisonConstants = new Set([
        'sails.io.js',
        '<%= sails.config.appUrl %>',
        'sails,sails.io.js,skipper,waterline',
        'sails.services.synthetic.unregistered',
      ]);
      const staticComparison =
        ts.isStringLiteralLike(node) &&
        ts.isBinaryExpression(node.parent) &&
        node.parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
        comparisonConstants.has(node.text);
      const comparisonTable =
        ts.isStringLiteralLike(node) &&
        ts.isArrayLiteralExpression(node.parent) &&
        node.parent.elements.length === comparisonConstants.size &&
        node.parent.elements.every(item => ts.isStringLiteralLike(item) && comparisonConstants.has(item.text)) &&
        ts.isNewExpression(node.parent.parent) &&
        node.parent.parent.expression.getText(ast) === 'Set' &&
        ts.isVariableDeclaration(node.parent.parent.parent) &&
        node.parent.parent.parent.name.getText(ast) === 'comparisonConstants';
      const mappingConstant =
        ts.isStringLiteralLike(node) &&
        ts.isPropertyAssignment(node.parent) &&
        node.parent.name === node &&
        ts.isStringLiteralLike(node.parent.initializer) &&
        Object.hasOwn(wsuConversionNames, node.text) &&
        wsuConversionNames[node.text] === node.parent.initializer.text &&
        ts.isObjectLiteralExpression(node.parent.parent) &&
        ts.isVariableDeclaration(node.parent.parent.parent) &&
        node.parent.parent.parent.name.getText(ast) === 'wsuConversionNames';
      if (ownAudit && (staticComparison || comparisonTable || mappingConstant))
        classify(node, 'Exact offline auditor comparison/conversion constant; never executed as source');
      else if (/\/(?:src|dist)\/recordTypes\/RecordHookNames\.[cm]?[jt]s$/.test(file))
        classify(node, 'Finite persisted-declaration conversion key or rejected legacy prefix; never evaluated');
      else if (
        /\/redbox-dev-tools\/test\/cli\.test\.ts$/.test(file) &&
        ts.isStringLiteralLike(node) &&
        node.text === '<%= sails.config.appUrl %>' &&
        ts.isCallExpression(node.parent) &&
        node.parent.expression.getText(ast) === 'fs.writeFileSync' &&
        node.parent.arguments[1] === node
      )
        classify(node, 'Exact negative EJS fixture written for offline v6 rejection; never rendered');
      else if (
        file.endsWith('/test/qualification/installed-dependency-graph.cjs') &&
        ts.isStringLiteralLike(node) &&
        node.text === 'sails.io.js' &&
        ts.isArrayLiteralExpression(node.parent) &&
        node.parent.elements.every(element => ts.isStringLiteralLike(element)) &&
        node.parent.elements.map(element => element.text).join(',') === 'sails,sails.io.js,skipper,waterline' &&
        ts.isPropertyAccessExpression(node.parent.parent) &&
        node.parent.parent.name.text === 'includes' &&
        ts.isCallExpression(node.parent.parent.parent) &&
        node.parent.parent.parent.arguments.length === 1 &&
        node.parent.parent.parent.arguments[0].getText(ast) === 'leaf'
      )
        classify(node, 'Exact forbidden installed-package membership table; never imported');
      else if (
        /(?:^|\/)redbox-hook-wsu\/(?:src|dist)\/migration-data\.[jt]s$/.test(file) &&
        ts.isStringLiteralLike(node) &&
        ts.isPropertyAssignment(node.parent) &&
        node.parent.name === node &&
        ts.isStringLiteralLike(node.parent.initializer) &&
        Object.hasOwn(wsuConversionNames, node.text) &&
        wsuConversionNames[node.text] === node.parent.initializer.text
      )
        classify(
          node,
          'Finite WSU persisted-declaration conversion key to its explicit named operation; never evaluated'
        );
      else if (/\/test\/qualification\//.test(file) && fixtureFiles.has(path.basename(file)))
        classify(node, 'Persisted conversion fixture/opaque-value preservation and rejection assertions');
      else if (
        /\/redbox-core\/test\/queues\/QueueMongo\.test\.ts$/.test(file) &&
        ts.isStringLiteralLike(node) &&
        /^sails\.services\.[A-Za-z][A-Za-z0-9_.]*$/.test(node.text)
      )
        classify(node, 'Persisted queue migration fixture/opaque-value preservation and rejection assertions');
      else if (
        /^(?:packages|node_modules\/@researchdatabox)\/redbox-core\/test\/configuration\/legacyInventoryTypes\.ts$/.test(
          file
        ) &&
        ts.isStringLiteralLike(node) &&
        /^sails\.services\.[A-Za-z][A-Za-z0-9_.]*$/.test(node.text)
      )
        classify(node, 'Baseline configuration literal table; persisted operation names are data, never evaluated');
      else if (/(^|\/)test\/tooling\/retirement-closure\.test\.cjs$/.test(file) && ts.isStringLiteralLike(node))
        classify(node, 'Auditor positive/negative control source strings; never imported by the application');
      else if (
        /\/test\/qualification\/(?:portal-application|workflow-triggers|wsu)\.cjs$/.test(file) &&
        (assertion(node).includes('assert.throws') || node.text === 'sails.services.synthetic.unregistered')
      )
        classify(node, 'Explicit unknown-operation rejection fixture');
      else fail(node, 'Legacy runtime/generated path in a literal');
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  if (!findings)
    classified.push({
      file,
      reason: 'Comments, historical package/import names or assertions of removed configuration',
    });
}
const result = {
  commit,
  tree,
  scannedFiles: files.length,
  executableViolations: violations.length,
  forbiddenDependencyEntries: dependencies.length,
  method:
    'AST identifier/literal and ambient declaration checks; structural manifest/lock and recursive installed-package checks. Complements original SR-001 text candidates.',
  violations,
  dependencies,
  classified,
};
console.log(JSON.stringify(result, null, 2));
if (violations.length || dependencies.length) process.exitCode = 1;
