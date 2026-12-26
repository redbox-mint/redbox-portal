import { approvalHashes } from './review-inputs';
import { readScenarios, runRecordPortal, type RuntimeSamples } from './record-runtime';
import { upgradeFile } from './upgrade';
import { recordEvidence } from './records';
import { checkTheme, themeFile } from './theme';
import { checkStyle, checkLanguage, resourceCredential } from './presentation';
import { stockLabel, testSeed } from './seed-inventory';
import { createRequire } from 'node:module';
import { verifyServiceRuntime } from './service-runtime';
import { credentialComment, credentialExpression, credentialSink, propertyKey, textualCredential } from './port-checks';
import { withProviders } from './registrations';
import { verifyBootstrap } from './bootstrap';
import * as fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isEqual } from 'lodash';
import * as ts from 'typescript';
import { checkHookDependencies } from '../hook-dependencies';
import { isExactVersion } from '../templates/hook-archetype';
import { checkSummary, reviewed } from './apply';
import { Blocked, blockers, convert, verifyConfig, verifyForms } from './convert';
import { hash, inventory, readJson, safePath } from './files';
import {
  credentialPath,
  credentialUrl,
  isDiscoveryList,
  legacyTemplate,
  normalizeUrlPlaceholders,
  providerCredential,
  urlLiteral,
  visitValues,
} from './static-config';
import { lockPath } from './transaction';

function npm(cwd: string, args: string[], project?: string) {
  const result = spawnSync('npm', args, {
    cwd,
    encoding: 'utf8',
    timeout: project ? 900000 : 180000,
    maxBuffer: 8 * 1024 * 1024,
    env: {
      ...process.env,
      ...(project ? { COMPOSE_PROJECT_NAME: project } : {}),
      LOAD_DEFAULT_FORMS: 'false',
      NODE_ENV: 'development',
    },
  });
  if (result.status !== 0) {
    // Compiler prose can include values from source. Keep only file coordinates and diagnostic IDs.
    const diagnostics =
      args[1] === 'compile'
        ? [...(result.stdout ?? '').matchAll(/^(src\/[\w./-]+\.ts)\((\d+),(\d+)\): error (TS\d+):/gm)]
            .slice(0, 20)
            .map(([, file, line, column, code]) => code + ' ' + file + ':' + line + ':' + column)
        : [];
    throw new Blocked(['CHECK_FAILED npm ' + args.join(' '), ...diagnostics].join('\n'));
  }
  return result.stdout;
}

function checkPackedUrls(name: string, value: unknown) {
  if (typeof value !== 'string' || (!value.includes('?') && !value.includes('@'))) return;
  function check(url: string) {
    if (credentialUrl(url)) throw new Blocked('PACKAGE_SECRET_REVIEW ' + name);
    if (credentialUrl(url, true)) throw new Blocked('SECRET_REVIEW ' + name);
  }
  check(value);
  // URLs can also occur inside prose, HTML or serialized config.
  for (const match of normalizeUrlPlaceholders(value).matchAll(/(?:https?:)?\/\/[^\s<>"'`]+/gi)) check(match[0]);
}

// Decode escaped property names and values in both named and default
// exports without evaluating any JavaScript from the target package.
function checkPackedConfig(name: string, source: string) {
  const module = /^dist\/config\/([^/]+)\.js$/.exec(name);
  if (!/\.[cm]?js$/i.test(name)) return;
  function inspect(node: ts.Node, keys: string[], endpoint?: string) {
    if (!ts.isPropertyAssignment(node) && credentialSink(node)) throw new Blocked('PACKAGE_SECRET_REVIEW ' + name);
    if (ts.isObjectLiteralExpression(node) && keys.length === 3 && keys[0] === 'vocab' && keys[1] === 'external') {
      for (const property of node.properties) {
        if (!ts.isPropertyAssignment(property)) continue;
        const key = ts.isComputedPropertyName(property.name) ? property.name.expression : property.name;
        if ((ts.isIdentifier(key) || ts.isStringLiteralLike(key)) && key.text === 'url')
          endpoint = urlLiteral(property.initializer);
      }
    }
    if (ts.isPropertyAssignment(node)) {
      const key = propertyKey(node.name);
      if (module && key === undefined) throw new Blocked('PACKAGE_CONFIG_REVIEW ' + name);
      if (key !== undefined) keys = [...keys, key];
      const provider = endpoint && keys[3] === 'options' && keys.length === 5
        ? (literal: string) => providerCredential({ url: endpoint, options: { [keys[4]]: literal } }, true)
        : undefined;
      if (credentialExpression(keys, node.initializer, provider)) throw new Blocked('PACKAGE_SECRET_REVIEW ' + name);
      inspect(node.initializer, keys, endpoint);
      return;
    }
    if (ts.isArrayLiteralExpression(node) && isDiscoveryList(keys.at(-1) ?? '')) {
      node.elements.forEach((child, index) => inspect(child, [...keys, String(index)], endpoint));
      return;
    }
    const literal = ts.isNumericLiteral(node) ? node.text : urlLiteral(node);
    checkPackedUrls(name, literal);
    if (module && (ts.isTemplateExpression(node) || legacyTemplate(keys, literal)))
      throw new Blocked('LEGACY_TEMPLATE_REVIEW ' + name);
    ts.forEachChild(node, child => inspect(child, keys, endpoint));
  }
  const ast = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (credentialComment(ast) !== undefined) throw new Blocked('PACKAGE_SECRET_REVIEW ' + name);
  inspect(ast, module ? [module[1]] : []);
}

function packedFiles(root: string) {
  const [pack] = JSON.parse(npm(root, ['pack', '--dry-run', '--ignore-scripts', '--json']));
  const names: string[] = pack.files.map((entry: { path: string }) => entry.path);
  if (
    names.some(
      n => testSeed(n) ||
        /(^|\/)(?:(?:support|legacy-form-config|tests?|fixtures?|review)\/|\.env|\.npmrc|Example(Service|Controller)|manifest\.json|plan\.json)/i.test(
          n
        ) || /\.(pem|key|p12|scss|sass)$/i.test(n)
    )
  )
    throw new Blocked('PACKAGE_CONTENTS');
  for (const name of names) {
    // Scan every shipped extension, including source maps and custom assets.
    const source = fs.readFileSync(safePath(path.join(root, name)), 'utf8');
    checkPackedConfig(name, source);
    if (/^(?:assets|views)\//.test(name) && !name.endsWith('.json') && resourceCredential(source))
      throw new Blocked('PACKAGE_SECRET_REVIEW ' + name);
    if (name.endsWith('.json')) {
      const data = JSON.parse(source);
      visitValues(data, (keys, value) => {
        // Stock translation labels include credential field names.
        if (stockLabel(name, keys, value)) return;
        checkPackedUrls(name, value);
        if (credentialPath(keys, value) || providerCredential(value, true))
          throw new Blocked('PACKAGE_SECRET_REVIEW ' + name);
      });
    }
    if (!/\.(?:[cm]?js|json)$/i.test(name)) for (const line of source.split(/\r?\n/)) checkPackedUrls(name, line);
    if (
      /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/.test(source) ||
      !/\.(?:[cm]?js|json)$/i.test(name) && textualCredential(source)
    ) {
      throw new Blocked('PACKAGE_SECRET_REVIEW ' + name);
    }
  }
  return names;
}

// Use the same npm file selection and byte checks during verification and cutover.
export function publicationHash(root: string, names = packedFiles(root)) {
  const pkg = readJson(path.join(root, 'package.json'));
  const entry = 'dist/index.js';
  if (!names.includes(entry) || ![entry, './' + entry].includes(pkg.main)) return null;
  if (pkg.exports !== undefined) {
    // The hook is loaded via require(). Reject alternate or ambiguous roots.
    const rootExport = pkg.exports?.['.'] ?? pkg.exports;
    const resolvesEntry = (value: any): boolean => {
      if (typeof value === 'string') return value === './' + entry;
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      const condition = Object.keys(value).find(k => ['node', 'require', 'default', 'node-addons'].includes(k));
      return !!condition && resolvesEntry(value[condition]);
    };
    const packed = (value: any): boolean => typeof value === 'string'
      ? value.startsWith('./dist/') && names.includes(value.slice(2))
      : !!value && typeof value === 'object' && Object.values(value).every(packed);
    if (!resolvesEntry(rootExport) || !packed(pkg.exports)) return null;
  }
  return hash(JSON.stringify([...names].sort().map(name => [name, hash(fs.readFileSync(safePath(path.join(root,name))))])));
}

// Inspect npm's real publication set, including files excluded from the build inventory.
export function verifyPackage(to: string, build: string, modules: string[] = [], resources: string[] = []) {
  const actual = packedFiles(to);
  const clean = packedFiles(build);
  for (const file of resources) {
    if (file.startsWith('support/')) continue;
    if (!actual.includes(file) || !clean.includes(file)) throw new Blocked('PACKAGE_CONTENTS ' + file);
    const bytes = fs.readFileSync(safePath(path.join(to, file)));
    if (!bytes.equals(fs.readFileSync(safePath(path.join(build, file))))) throw new Blocked('RESOURCE_MISMATCH');
    if (file.endsWith('.css')) checkStyle(bytes.toString());
    if (file.startsWith('language-defaults/')) checkLanguage(file, JSON.parse(bytes.toString()));
    if (file.endsWith('.ejs')) {
      const ejs = createRequire(require.resolve('@researchdatabox/redbox-core'))('ejs');
      try { ejs.compile(bytes.toString()); } catch { throw new Blocked('EJS_REVIEW'); }
    }
  }
  if (!clean.includes('dist/index.js') || modules.some(file => !clean.includes('dist/' + file.slice(4, -3) + '.js')))
    throw new Blocked('PACKAGE_CONTENTS');
  const dist = (names: string[]) => names.filter(n => n.startsWith('dist/')).sort();
  const present = dist(actual);
  // A fresh target can still be uncompiled. Existing output must be complete and current.
  if (
    present.length &&
    (!isEqual(present, dist(clean)) ||
      present.some(
        name =>
          !fs.readFileSync(safePath(path.join(to, name))).equals(fs.readFileSync(safePath(path.join(build, name))))
      ))
  )
    throw new Blocked('STALE_DIST');
  return publicationHash(to, actual);
}

// Load only during trusted verification. Project npm's file list into a clean
// directory so an unpublished local source file cannot satisfy a require.
function loadPublication(to: string, build: string) {
  const root = fs.mkdtempSync(path.join(build, '.packed-'));
  for (const name of packedFiles(to)) {
    const dest = path.join(root, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(safePath(path.join(to, name)), dest);
  }
  const result = spawnSync(process.execPath, ['-e', 'require(process.cwd())'], {
    cwd: root, timeout: 30000, stdio: 'ignore'
  });
  if (result.status !== 0) throw new Blocked('PACKED_HOOK_LOAD_FAILED');
}

export async function verify(file: string, scoped: boolean | 'presentation', integration: boolean, records?: string, scenarios?: string, diagnosticShadow = false) {
  let shadow: ReturnType<typeof runRecordPortal> = undefined;
  let evidence;
  let verifiedPublication: string | null;
  const { review, manifest, applied, planHash } = reviewed(file);
  const { plan } = review;
  const { to, out } = plan;
  const approvals = approvalHashes(plan);
  if (!manifest || !applied) throw new Blocked('Run migrate-hook apply --plan ' + JSON.stringify(file));
  if (fs.existsSync(lockPath(to)) || fs.existsSync(path.join(out, 'journal.json')))
    throw new Blocked('APPLY_IN_PROGRESS');
  checkSummary(out, manifest);
  const issues = blockers(review, scoped);
  if (issues.length) throw new Blocked(issues.join('\n'));
  const pkg = readJson(path.join(to, 'package.json'));
  if (
    checkHookDependencies(to).length ||
    ['dependencies', 'devDependencies', 'peerDependencies'].some(section =>
      Object.values(pkg[section] ?? {}).some(v => typeof v !== 'string' || !isExactVersion(v))
    )
  )
    throw new Blocked('DEPENDENCY_CONTRACT');
  for (const name of ['redbox-core', 'redbox-dev-tools']) {
    const dep = '@researchdatabox/' + name;
    const location = path.join(to, 'node_modules', dep, 'package.json');
    if (
      !fs.existsSync(location) ||
      JSON.parse(fs.readFileSync(location, 'utf8')).version !== pkg.devDependencies[dep]
    ) {
      throw new Blocked(
        'Install ' +
          dep +
          '@' +
          pkg.devDependencies[dep] +
          ' with cd ' +
          JSON.stringify(to) +
          ' && npm install --ignore-scripts'
      );
    }
  }
  const expected = await convert(review);
  for (const [name, source] of expected.files) {
    if (manifest.files[name]?.hash !== hash(source)) throw new Blocked('GENERATED_FILE_MISMATCH ' + name);
  }
  // Never follow a pre-existing dist tree or compile over human work.
  const build = fs.mkdtempSync(path.join(out, '.verify-'));
  try {
    for (const input of inventory(to, new Set(['.npmrc']))) {
      if (!input.hash) continue;
      const target = path.join(build, input.file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(safePath(path.join(to, input.file)), target);
    }
    fs.symlinkSync(path.join(to, 'node_modules'), path.join(build, 'node_modules'), 'dir');
    npm(build, ['run', 'compile']);
    npm(build, ['run', 'test:unit']);
    const hook = require(path.join(build, 'dist/index.js'));
    const permitted = [
      'registerRedboxConfig',
      'registerRedboxFormConfigs',
      'registerFormConfig',
      'registerRedboxServices',
      'registerRedboxControllers',
      'registerRedboxWebserviceControllers',
      'registerRedboxPolicies',
      'registerRedboxModels',
      'registerRedboxBootstrap',
      'registerHookApiRoutes',
      'registerRedboxMigrations',
    ];
    for (const key of Object.keys(hook))
      if (key.startsWith('register') && !permitted.includes(key)) throw new Blocked('UNEXPECTED_REGISTRATION');
    const config = hook.registerRedboxConfig?.() ?? {};
    const forms = hook.registerRedboxFormConfigs?.() ?? {};
    if (
      !!pkg.sails.hasApiRoutes !== !!expected.apiRoutes.length ||
      !!hook.registerHookApiRoutes !== !!expected.apiRoutes.length ||
      !isEqual(hook.registerHookApiRoutes?.() ?? [], expected.apiRoutes) ||
      pkg.sails.hasConfig !== !!hook.registerRedboxConfig ||
      pkg.sails.hasFormConfigs !== !!hook.registerRedboxFormConfigs ||
      !isEqual(config, expected.config) ||
      !isEqual(forms, hook.FormConfigExports ?? {}) ||
      !isEqual(forms, hook.registerFormConfig?.() ?? {}) ||
      !isEqual(
        Object.keys(forms),
        plan.registrations.map(r => r.id)
      )
    )
      throw new Blocked('REGISTRATION_MISMATCH');
    for (const [id, form] of Object.entries(expected.emitted))
      if (!isEqual(forms[id], form)) throw new Blocked('FORM_MISMATCH ' + id);
    const core = withProviders(require('@researchdatabox/redbox-core'), plan.providers, hook, pkg);
    await checkTheme(hook, pkg.sails.hasMigrations, review.presentation.theme, core, expected.upgradeName);
    const merged = verifyConfig(core, review, config);
    await verifyServiceRuntime(build, plan.providers, config);
    await verifyForms(core, forms, merged, review.bootstrapSeeds);
    await verifyBootstrap(core, review, config, merged, forms);
    verifiedPublication = verifyPackage(
      to,
      build,
      [...plan.providers.map(p => p.target), ...(review.presentation.theme ? [themeFile] : []), ...(expected.upgradeName ? [upgradeFile] : [])],
      [...review.presentation.files.keys()]
    );
    if (verifiedPublication) loadPublication(to, build);
    const summary = readJson(path.join(out, 'summary.json'));
    if (!isEqual(summary.forms, JSON.parse(JSON.stringify(expected.summary)))) throw new Blocked('STALE_SUMMARY');
    const probes = scenarios ?? path.join(out, 'record-scenarios.json');
    const runtime: RuntimeSamples | undefined = integration && records && (diagnosticShadow || scenarios || fs.existsSync(probes))
      ? { cases: scenarios || fs.existsSync(probes) ? readScenarios(probes) : [], records: [], diagnosticShadow } : undefined;
    evidence = await recordEvidence(core, plan, expected.summary, forms, merged, records, false, runtime);
    if (runtime && diagnosticShadow) {
      const covered = runtime.records.filter(r => runtime.cases.some(c => c.type === r.type && c.from === r.step));
      const skipped = runtime.records.length - covered.length;
      shadow = covered.length ? runRecordPortal(build, { ...runtime, records: covered }) : [];
      if (skipped) shadow?.push({ operation: 'update', rule: 'uncovered', count: skipped });
    } else if (runtime && !evidence.blocked) runRecordPortal(build, runtime);
    if (integration && !records) {
      const project = 'migration-' + randomUUID();
      try {
        npm(build, ['run', 'test:integration:mocha'], project);
      } finally {
        npm(build, ['run', 'test:integration:mocha:clean'], project);
      }
    }
  } catch (error) {
    if (error instanceof Blocked) throw error;
    if ((error as NodeJS.ErrnoException).code?.startsWith('E')) throw error;
    throw new Blocked('REGISTRATION_OR_PACKAGE_CHECK_FAILED');
  } finally {
    fs.rmSync(build, { recursive: true, force: true });
  }
  const current = reviewed(file);
  if (!current.applied || current.planHash !== planHash || current.review.plan.destinationHash !== plan.destinationHash)
    throw new Blocked('STALE_RESULT');
  if (!isEqual(approvals, approvalHashes(current.review.plan))) throw new Blocked('STALE_RESULT');
  return { ...evidence, publicationHash: verifiedPublication, ...approvals, planHash, destinationHash: plan.destinationHash, live: plan.live, shadow, runtimeChecked: !diagnosticShadow && evidence.runtimeRequested && !evidence.blocked };
}
