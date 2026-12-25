import { themeFile, themeMigration } from './theme';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { merge } from 'lodash';
import { json, safePath } from './files';
import type { Contribution, Report } from './discovery';
import { Config, credentialPath, credentialUrl, lookup, object, visitValues } from './static-config';
import { textualCredential } from './port-checks';
import { vocabularySlug } from '@researchdatabox/redbox-core/dist/vocabulary-slug';
import { seeds, stockLabel, testSeed } from './seed-inventory';
import { renderTemplate } from './renderers';
import { Blocked } from './bootstrap';

const head = 'views/default/default/layout/head-extra.ejs';
const image = /^assets\/(?:images|fonts)\/(?:[\w-]+\/)*[\w-][\w.-]*\.(?:png|gif|jpe?g|webp|woff2?|ttf)$/i;
const language = /^language-defaults\/(?:(?:demo\/)?[a-z][\w-]*\/[\w-]+|meta|language-names)\.json$/;
const email = /^views\/emailTemplates\/[\w-][\w.-]*\.hbs$/;
const style = /^assets\/styles\/[\w-]+-branding\.css$/;
const seed = /^(?:support\/)?bootstrap-data\/(?:reports|vocabularies|namedqueries)\/[\w-]+\.json$/;
export function resource(file: string) {
  return (
    file === head || image.test(file) || language.test(file) || email.test(file) || style.test(file) || seed.test(file)
  );
}

export function resourceCredential(text: string) {
  if (textualCredential(text) || credentialUrl(text) || /BEGIN .*PRIVATE KEY/.test(text)) return true;
  for (const [, key, value] of text.matchAll(/(?:^|[\s;,?&])([\w.-]+)\s*[:=]\s*([^\s,;<>]+)/g))
    if (credentialPath([key], value)) return true;
  return false;
}

function assertSafe(value: Config, file = '') {
  visitValues(value, (keys, item) => {
    if (stockLabel(file, keys, item)) return;
    if (
      keys.some(k => ['constructor', '__proto__', 'prototype'].includes(k)) ||
      credentialPath(keys, item) ||
      credentialUrl(item) ||
      (typeof item === 'string' && resourceCredential(item))
    )
      throw new Blocked('SECRET_REVIEW');
  });
}

// v4 ConfigService.csvToi18Next reads the Key and Message columns.
function messages(text: string) {
  const rows: string[][] = [[]];
  const token = /(?:"((?:[^"]|"")*)"|([^,"\r\n]*))(,|\r?\n|$)/gy;
  while (token.lastIndex < text.length) {
    const match = token.exec(text);
    if (!match || !match[0]) throw Error();
    rows.at(-1)!.push(match[1]?.replace(/""/g, '"') ?? match[2]);
    if (match[3] !== ',') rows.push([]);
  }
  const header = rows.shift()!;
  const out: Config = Object.create(null);
  for (const row of rows.filter(row => row.length)) {
    const key = row[header.indexOf('Key')];
    if (!key || Object.hasOwn(out, key) || !header.includes('Message') || row.length !== header.length) throw Error();
    out[key] = row[header.indexOf('Message')];
  }
  if (!Object.keys(out).length) throw Error();
  return out;
}

export function checkLanguage(file: string, value: Config) {
  if (file === 'language-defaults/en/translation.json') {
    visitValues(seeds.english, (keys, item) => {
      if (typeof item === 'string' && typeof lookup(value, keys) !== 'string')
        throw new Blocked('CORE_TRANSLATION_MISSING');
    });
  }
}

export function checkStyle(css: string) {
  // Simple flat selectors and declarations only. No Sass, imports, executable
  // URLs or nested rules. Unknown syntax must be reviewed in the client theme.
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  const rule =
    /[\w.#> +,:~-]+\s*\{(?:\s*[a-z-]+\s*:\s*(?:[\w#.,% -]|var\(--rb-[\w-]+,\s*#[\da-fA-F]{3,8}\))+\s*;\s*)+\}\s*/gy;
  if (!plain || /[$@&]|#\{|\/\//.test(plain)) throw new Blocked('CSS_REVIEW');
  while (rule.lastIndex < plain.length) if (!rule.exec(plain)) throw new Blocked('CSS_REVIEW');
}

function reportData(value: Config, config: Config, queries: Set<string>) {
  const query = lookup(value, ['databaseQuery', 'queryName']);
  if (
    !value.title ||
    typeof value.title !== 'string' ||
    value.reportSource !== 'database' ||
    typeof query !== 'string' ||
    (!Object.hasOwn(seeds.namedQueries, query + '.json') &&
      !queries.has(query) &&
      !object(lookup(config, ['namedQuery', query]))) ||
    !Array.isArray(value.columns) ||
    !value.columns.length
  )
    throw Error();
  if (
    !Array.isArray(value.filter) ||
    Object.keys(value).some(k => !['title', 'reportSource', 'databaseQuery', 'columns', 'filter'].includes(k))
  )
    throw Error();
  for (const filter of value.filter)
    if (
      !object(filter) ||
      !filter.paramName ||
      !filter.message ||
      !['date-range', 'text'].includes(String(filter.type))
    )
      throw Error();
  for (const column of value.columns) {
    if (
      !object(column) ||
      typeof column.label !== 'string' ||
      !column.label.trim() ||
      typeof column.property !== 'string' ||
      !column.property.trim() ||
      Object.keys(column).some(
        key => !['label', 'property', 'format', 'valueLabels', 'template', 'exportTemplate', 'hide'].includes(key)
      )
    )
      throw Error();
    for (const field of ['template', 'exportTemplate']) {
      const template = column[field];
      if (typeof template === 'string') column[field] = renderTemplate(template, { plain: field === 'exportTemplate' });
      else if (template !== undefined) throw Error();
    }
  }
  visitValues(value, (_, item) => {
    if (typeof item === 'string' && /<%|\$\{/.test(item)) throw Error();
  });
  return json(value);
}

export function resources(
  from: string,
  contributions: Contribution[],
  config: Config,
  owned: Config,
  report: Report,
  pkg: string
) {
  const queries = new Set(
    contributions.flatMap(c => {
      const match = /^bootstrap-data\/namedqueries\/([\w-]+)\.json$/.exec(c.file);
      return match ? [match[1]] : [];
    })
  );
  const files = new Map<string, string | Buffer>();
  const sources = new Set<string>();
  let theme: ReturnType<typeof themeMigration> | undefined;
  const links: string[] = [];
  function add(file: string, target: string, data: string | Buffer) {
    if (!resource(target) || files.has(target)) return report(file, 'DESTINATION_CONFLICT');
    files.set(target, data);
    sources.add(file);
    for (const c of contributions) if (c.file === file && c.group !== 'config') c.target = target;
  }
  for (const file of new Set(contributions.map(c => c.file))) {
    if (!/^(?:assets|views|locales|language-defaults|(?:support\/)?bootstrap-data)\//.test(file)) continue;
    const bytes = fs.readFileSync(safePath(path.join(from, file)));
    const text = bytes.toString('utf8');
    const translation = /^(?:(?:assets\/)?locales|language-defaults)\//.test(file);
    if (!translation && resourceCredential(text)) {
      report(file, 'SECRET_REVIEW');
      continue;
    }
    try {
      if (/^assets\/styles\/_?variables\.scss$/.test(file)) {
        if (theme) throw Error();
        theme = themeMigration(text, pkg);
        sources.add(file);
        for (const c of contributions)
          if (c.file === file) {
            c.target = themeFile;
            c.registration = 'registerRedboxMigrations';
          }
      } else if (image.test(file)) {
        const ext = path.extname(file).toLowerCase();
        const signature = {
          '.png': '89504e470d0a1a0a',
          '.gif': '47494638',
          '.jpg': 'ffd8ff',
          '.jpeg': 'ffd8ff',
          '.webp': '52494646',
          '.woff': '774f4646',
          '.woff2': '774f4632',
          '.ttf': '00010000',
        }[ext];
        if (!signature || !bytes.subarray(0, 8).toString('hex').startsWith(signature)) throw Error();
        if (/(?:^|\/)(?:test|tests|fixtures|demo)(?:\/|\.)/i.test(file) || seeds.assets.includes(file)) throw Error();
        add(file, file, bytes);
      } else if (/^assets\/styles\/[\w-]+\.css$/.test(file)) {
        checkStyle(text);
        const target = file.replace(/(?:-branding)?\.css$/, '-branding.css');
        add(file, target, text);
        links.push(
          '<link rel="stylesheet" href="<%= BrandingService.getBrandAndPortalPath(req) %>/' + target.slice(7) + '">'
        );
      } else if (email.test(file.replace(/\.ejs$/, '.hbs'))) {
        add(file, file.replace(/\.ejs$/, '.hbs'), renderTemplate(text, { email: true }));
      } else if (translation) {
        const target = file
          .replace(/^(?:assets\/)?locales\//, 'language-defaults/')
          .replace(/\/translation\.csv$/, '/translation.json');
        const data = file.endsWith('.csv') ? messages(text) : JSON.parse(text);
        if (!object(data) || !language.test(target)) throw Error();
        assertSafe(data, file);
        if (target.endsWith('/translation.json'))
          visitValues(data, (_, item) => {
            if (!object(item) && typeof item !== 'string') throw new Blocked('TRANSLATION_REVIEW');
          });
        visitValues(data, (keys, item) => {
          if (!stockLabel(file, keys, item) && typeof item === 'string' && /<[^>]+\bclass\s*=/i.test(item))
            throw new Blocked('I18N_ALLOWED_CLASSES_REVIEW');
        });
        const value = target === 'language-defaults/en/translation.json' ? merge({}, seeds.english, data) : data;
        checkLanguage(target, value);
        add(file, target, json(value));
      } else if (seed.test(file)) {
        if (testSeed(file))
          throw new Blocked('TEST_SEED_REVIEW');
        const value = JSON.parse(text);
        if (!object(value)) throw Error();
        assertSafe(value);
        if (file.includes('/namedqueries/')) {
          const id = path.basename(file, '.json');
          if (
            file.startsWith('support/') ||
            object(lookup(config, ['namedQuery', id])) ||
            value.collectionName !== 'record' ||
            value.brandIdFieldPath !== 'metaMetadata.brandId' ||
            !object(value.mongoQuery) ||
            Object.keys(value.mongoQuery).length ||
            !object(value.queryParams) ||
            Object.keys(value.queryParams).length ||
            !object(value.resultObjectMapping)
          )
            throw new Blocked('NAMED_QUERY_SEED_REVIEW');
          add(file, file, json(value));
        } else if (file.includes('/reports/')) add(file, file, reportData(value, config, queries));
        else {
          if (
            value.type !== 'flat' ||
            typeof value.name !== 'string' ||
            !value.name.trim() ||
            typeof value.slug !== 'string' ||
            !value.slug || vocabularySlug(value.slug) !== value.slug ||
            !Array.isArray(value.entries) ||
            !value.entries.length ||
            !value.entries.every(
              e =>
                object(e) &&
                typeof e.label === 'string' &&
                !!e.label.trim() &&
                typeof e.value === 'string' &&
                !!e.value.trim() &&
                e.value.trim() === e.value &&
                !e.children &&
                !e.parent
            ) ||
            new Set(value.entries.map(e => object(e) && e.value)).size !== value.entries.length
          )
            throw Error();
          add(file, file, json(value));
        }
      } else if (/\.s[ac]ss$/i.test(file)) report(file, 'BRANDING_THEME_REVIEW');
      else if (/\/(layout\/menu|researcher\/home)\.ejs$/.test(file)) report(file, 'BRANDING_NAVIGATION_REVIEW');
      else if (file.startsWith('views/')) report(file, 'EJS_OVERRIDE_REVIEW');
    } catch (e) {
      report(file, e instanceof Blocked ? e.message : 'RESOURCE_REVIEW');
    }
  }
  if (links.length) files.set(head, links.join('\n') + '\n');
  for (const id of Object.keys(owned.reports ?? {})) {
    const target = 'bootstrap-data/reports/' + id + '.json';
    if (testSeed(target)) {
      report('config', 'TEST_SEED_REVIEW', 1, id, ['reports', id]);
      continue;
    }
    try {
      const value = structuredClone(lookup(config, ['reports', id]));
      if (!object(value) || !seed.test(target) || !/^[\w-]+$/.test(id)) throw Error();
      assertSafe(value);
      add('config', target, reportData(value, config, queries));
    } catch {
      report('config', 'REPORT_BOOTSTRAP_REVIEW', 1, id, ['reports', id]);
    }
  }
  return { files, sources, theme };
}
