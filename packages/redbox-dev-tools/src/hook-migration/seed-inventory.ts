import * as fs from 'node:fs';
import * as path from 'node:path';

// Use the portal shipped alongside this CLI, never the user's working directory.
// The compiled CLI carries the same inventory when installed from npm.
const bundle = path.join(__dirname, 'bootstrap-seeds.json');
function portalSeeds() {
  const root = path.resolve(__dirname, '../../../../bootstrap-data');
  function files(dir: string) {
    return fs.readdirSync(path.join(root, dir)).filter(file => file.endsWith('.json')).sort();
  }
  function read(dir: string, file: string) {
    return JSON.parse(fs.readFileSync(path.join(root, dir, file), 'utf8'));
  }
  const namedQueries = Object.fromEntries(files('namedqueries').map(file => [file, read('namedqueries', file)]));
  const vocabularies: Record<string, string> = Object.create(null);
  for (const file of files('vocabularies')) {
    const slug = read('vocabularies', file).slug;
    if (typeof slug === 'string') vocabularies[slug] = file;
  }
  // RVA imports have no local vocabulary JSON. These stock registry IDs
  // supply the two ANZSRC 2020 slugs used by the v4 forms.
  const imports = read('vocabularies', 'rva-imports.json').imports;
  const rvaRefs = ['316', '317'].every(id => imports.some((entry: { rvaId: string }) => entry.rvaId === id))
    ? ['anzsrc-2020-for', 'anzsrc-2020-seo'] : [];
  const dockerfile = fs.readFileSync(path.join(root, '../Dockerfile'), 'utf8');
  const portalNode = /^FROM node:(\d+\.\d+\.\d+)[^\s]* AS runtime\s*$/im.exec(dockerfile)?.[1];
  if (!portalNode) throw Error('Cannot identify the portal runtime Node version');
  const english = read('../language-defaults/en', 'translation.json');
  // Verbatim v4.6.1 assets/locales/<locale>/translation.json fixtures.
  const legacy = path.resolve(__dirname, '../../test/resources/hook-migration/v4.6.1');
  const labels: Record<string, Record<string, unknown>[]> = Object.create(null);
  for (const file of fs.readdirSync(legacy).filter(name => name.endsWith('.json')))
    labels[path.basename(file, '.json')] = [JSON.parse(fs.readFileSync(path.join(legacy, file), 'utf8'))];
  const defaults = path.resolve(root, '../language-defaults');
  for (const dir of [defaults, path.join(defaults, 'demo')]) for (const locale of fs.readdirSync(dir)) {
    const file = path.join(dir, locale, 'translation.json');
    if (fs.existsSync(file)) (labels[locale] ??= []).push(JSON.parse(fs.readFileSync(file, 'utf8')));
  }
  const assets = fs.readdirSync(path.join(root, '../assets'), { recursive: true, encoding: 'utf8' })
    .filter(name => /^(images|fonts)[/\\]/.test(name)).map(name => 'assets/' + name.split(path.sep).join('/')).sort();
  const emails = fs.readdirSync(path.join(root, '../views/emailTemplates')).filter(name => name.endsWith('.hbs')).sort();
  // Bundle names only. v4.6.1's direct redboxSession aliases are also present in v5.
  const config = path.resolve(root, '../packages/redbox-core/src/config');
  const direct = [...new Set(fs.readdirSync(config).filter(f => f.endsWith('.config.ts')).flatMap(f =>
    fs.readFileSync(path.join(config,f),'utf8').match(/sails__[a-zA-Z0-9_]+/g) ?? []))].sort();
  return { direct, english, labels, assets, emails, portalNode, namedQueries, rvaRefs, reports: files('reports'), vocabularies, vocabularyFiles: files('vocabularies') };
}

if (require.main === module) fs.writeFileSync(bundle, JSON.stringify(portalSeeds()) + '\n');

export const seeds: ReturnType<typeof portalSeeds> = __filename.endsWith('.ts')
  ? portalSeeds() : JSON.parse(fs.readFileSync(bundle, 'utf8'));

export function stockLabel(file: string, keys: string[], value: unknown) {
  const locale = /^(?:(?:assets\/)?locales|language-defaults)\/(?:demo\/)?([\w-]+)\/translation\.(json|csv)$/.exec(file)?.[1];
  return !!locale && keys.length === 1 && Object.hasOwn(seeds.labels, locale) &&
    seeds.labels[locale].some(bundle => Object.hasOwn(bundle, keys[0]) && bundle[keys[0]] === value);
}

export function testSeed(file: string) {
  return /^bootstrap-data\/(reports|vocabularies|namedqueries)\/(demo|fixture|test)(?:[-_.]|s?\.)/i.test(file);
}
