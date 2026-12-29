const fs = require('node:fs');
const brunoLang = require("@usebruno/lang");

function check(ok) {
  if (!ok) throw new Error('Invalid Bruno selection or report');
}

function selection(suite, args) {
  const path = require('node:path');
  const general = ['1 - REST API', '2 - AJAX calls', '3 - OpenID Connect', '4 - General'];
  const oidc = ['5 - OpenID Connect Denied', '6 - OpenID Connect Allowed'];
  const s3 = ['7 - S3 Attachment Storage'];
  const roots = { general, oidc, s3, core: [...general, ...oidc, ...s3] }[suite];
  check(Array.isArray(roots));
  const paths = [];
  function visit(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'environments', '.git'].includes(entry.name)) continue;
      const file = path.join(dir, entry.name);
      check(!entry.isSymbolicLink());
      if (entry.isDirectory()) visit(file);
      else if (file.endsWith('.bru') && !['folder.bru', 'collection.bru'].includes(entry.name)) {
        check(entry.isFile());
        paths.push(file);
      }
    }
  }
  visit('.');
  const selected = new Set();
  for (const arg of args.length ? args : ['.']) {
    check(arg && !arg.startsWith('-') && !arg.split('/').includes('..'));
    const key = path.relative(process.cwd(), path.resolve(arg));
    if (!key) check(roots.every(root => paths.some(file => file.startsWith(root + '/'))));
    const matches = paths.filter(file => !key || file === key || file.startsWith(key + '/'));
    check(matches.length);
    for (const file of matches) {
      check(!selected.has(file));
      selected.add(file);
    }
  }
  return selected;
}

function verifyReport(file, pending, failed) {
  const stat = fs.lstatSync(file);
  check(stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= 32 * 1024 * 1024);
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file));
  const parser = require('sax').parser(true, { strictEntities: true });
  const stack = [];
  let root = false, declaration = false, sawFailure = false, bailed = false;
  let suite, counts, status, detail;
  parser.onerror = parser.ondoctype = parser.onsgmldeclaration = parser.oncomment = () => check(false);
  parser.onprocessinginstruction = pi => {
    check(!root && !declaration && pi.name === 'xml');
    declaration = true;
  };
  parser.ontext = parser.oncdata = text => check(!text.trim() || ['error', 'failure'].includes(stack.at(-1)));
  parser.onopentag = ({ name, attributes: a }) => {
    const parent = stack.at(-1);
    if (!parent) {
      check(!root && name === 'testsuites' && !Object.keys(a).length);
      root = true;
    } else if (parent === 'testsuites') {
      check(name === 'testsuite' && pending.delete(a.file));
      suite = a;
      counts = { tests: 0, errors: 0, failures: 0, skipped: 0 };
    } else if (parent === 'testsuite' && name === 'skipped') {
      check(failed && sawFailure && !counts.tests && !counts.skipped);
      counts.skipped++;
      bailed = true;
    } else if (parent === 'testsuite') {
      check(!bailed && name === 'testcase' && a.name?.trim() && ['pass', 'fail'].includes(a.status));
      counts.tests++;
      status = a.status;
      detail = false;
    } else {
      check(parent === 'testcase' && !detail && status === 'fail' && ['failure', 'error'].includes(name));
      counts[name === 'failure' ? 'failures' : 'errors']++;
      detail = sawFailure = true;
    }
    stack.push(name);
  };
  parser.onclosetag = name => {
    check(stack.pop() === name);
    if (name === 'testcase') check(detail === (status === 'fail'));
    if (name === 'testsuite') {
      check(counts.tests || counts.skipped);
      for (const [key, value] of Object.entries(counts)) check(suite[key] === String(value));
    }
  };
  parser.write(xml).close();
  check(root && !stack.length && !pending.size && failed === sawFailure);
}

if (process.argv[2] === '--report') {
  try {
    const [suite, file, code, ...args] = process.argv.slice(3);
    const pending = selection(suite, args);
    if (file !== '-') verifyReport(file, pending, code !== '0');
    process.exit(0);
  } catch {
    console.error('Bruno selection or JUnit validation failed');
    process.exit(1);
  }
}

function validateBru(filePath) {
  try {
    const content = fs.readFileSync(filePath, "utf8");
    brunoLang.bruToJsonV2(content);
    return true;
  } catch (err) {
    console.error(`❌ ${filePath} is invalid: ${err}`);
    return false;
  }
}

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("Usage: validate-bruno-files <file1.bru> [file2.bru...]");
  process.exit(1);
}

const allValid = files.every((file) => validateBru(file));
console.log(`Parsed ${files.length} bru files.`);
process.exit(allValid ? 0 : 1);
