import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import domPurify = require('dompurify');
import type { OniMetadataConfig } from '../../configmodels/OniPublishing';
import type { AnyRecord, OniCrateBuildResult, OniPublishInput } from './types';

export const CANONICAL_JSONLD_FILENAME = 'ro-crate-metadata.json';
export const LEGACY_JSONLD_FILENAME = 'ro-crate-metadata.jsonld';

const PREVIEW_NAVIGATION = `
    {%- macro propertyValue(value, label) -%}
      {%- if label === 'url' and (value.startsWith('https://') or value.startsWith('http://')) -%}
        <a href="{{ value }}">{{ value }}</a>
      {%- else -%}
        {{ value }}
      {%- endif -%}
    {%- endmacro -%}

    {%- macro fileHref(id) -%}
      {%- if id.startsWith('https://') or id.startsWith('http://') -%}
        {{ id }}
      {%- else -%}
        {%- for segment in id.split('/') -%}
          {{ '/' if not loop.first }}{{ segment | urlencode }}
        {%- endfor -%}
      {%- endif -%}
    {%- endmacro -%}

    {%- macro crateNav() %}
      <nav class="nav" aria-label="Browse by type of entity">
        <p>Browse by type of entity</p>
        <ul>
          {%- for type, list in data.types %}
            <li><a href="#types_{{ type | urlencode }}">{{ type }}</a></li>
          {%- endfor %}
        </ul>
      </nav>
    {%- endmacro %}`;

type PreviewRenderer = {
  ROCrate: new (data: AnyRecord, options?: AnyRecord) => unknown;
  renderTemplate: (options: { crate: unknown; template: string; layout: unknown[] }) => Promise<string>;
  template: string;
};

let cachedRenderer: PreviewRenderer | undefined;
let cachedPurifier: ReturnType<typeof domPurify> | undefined;

function getPreviewRenderer(): PreviewRenderer {
  if (!cachedRenderer) {
    const fromVocabs = createRequire(require.resolve('language-data-commons-vocabs'));
    const fromRenderer = createRequire(fromVocabs.resolve('ro-crate-html-lite'));
    const { ROCrate } = fromRenderer('ro-crate') as { ROCrate: PreviewRenderer['ROCrate'] };
    const { renderTemplate } = fromRenderer('./lib/preview.js') as {
      renderTemplate: PreviewRenderer['renderTemplate'];
    };
    // Render metadata through autoescaping and link only HTTP(S) URL properties.
    const template = readFileSync(fromRenderer.resolve('./template.html'), 'utf8')
      .replaceAll(/\{\{\s*(val(?:\.value)?)\s*\|\s*urlize\s*\|\s*safe\s*\}\}/g, '{{ propertyValue($1, propData.label) }}')
      // Keep navigation functional after sanitization removes scripts and inline handlers.
      .replace(/{%- macro typeNav\(\) %}[\s\S]*?{%- macro crateNav\(\) %}[\s\S]*?{%- endmacro %}/, PREVIEW_NAVIGATION)
      .replaceAll(/{%- if isLong %}[\s\S]*?{%- endif %}/g, '')
      .replaceAll('href="{{ item.id | urlencode }}"', 'href="{{ fileHref(item.id) }}"');
    cachedRenderer = { ROCrate, renderTemplate, template };
  }
  return cachedRenderer;
}

function getPurifier(): ReturnType<typeof domPurify> {
  if (!cachedPurifier) {
    const { JSDOM } = require('jsdom') as typeof import('jsdom');
    cachedPurifier = domPurify(new JSDOM('').window);
  }
  return cachedPurifier;
}

export function rewriteDescriptorReferences(crate: AnyRecord, aliases: Set<string>, filename: string): AnyRecord {
  const rewrite = (value: unknown, reference = false): unknown => {
    if (typeof value === 'string') {
      return reference && aliases.has(value.replace(/^\.\//, '')) ? filename : value;
    }
    if (Array.isArray(value)) {
      return value.map(item => rewrite(item, reference));
    }
    if (value == null || typeof value !== 'object') {
      return value;
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, rewrite(item, key === '@id' || key === 'identifier')])
    );
  };
  return rewrite(crate) as AnyRecord;
}

export async function renderOniPreviewHtml(crate: AnyRecord): Promise<string> {
  const { ROCrate, renderTemplate, template } = getPreviewRenderer();
  const graph = new ROCrate(
    {
      ...crate,
      '@context': [crate['@context']].flat().concat({ '@vocab': 'http://schema.org/' }),
    },
    { array: true, link: true, merge: true }
  );
  const html = await renderTemplate({ crate: graph, template, layout: [] });
  const sanitized = getPurifier().sanitize(html, {
    WHOLE_DOCUMENT: true,
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed'],
  });
  return `<!doctype html>\n${sanitized}`;
}

function datasetSnapshot(graph: AnyRecord[], root: AnyRecord): { dataset: AnyRecord; entities: AnyRecord[] } {
  const entities = new Map(graph.map(entity => [entity['@id'], entity]));
  const { datePublished: _date, yearPublished: _year, ...dataset } = root;
  const related = new Map<unknown, AnyRecord>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (value == null || typeof value !== 'object') {
      return;
    }
    const id = Reflect.get(value, '@id');
    const entity = id !== root['@id'] && entities.get(id);
    if (entity && !related.has(id)) {
      related.set(id, entity);
      Object.values(entity).forEach(visit);
    }
    Object.values(value).forEach(visit);
  };
  visit(dataset);
  return { dataset, entities: [...related.values()] };
}

function stringifyDeterministic(snapshot: AnyRecord): string {
  return JSON.stringify(
    snapshot,
    (_key, value: unknown) => {
      if (value == null || typeof value !== 'object' || Array.isArray(value)) {
        return value;
      }
      return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    },
    2
  );
}

export function buildDatapubSnapshot(
  crate: OniCrateBuildResult,
  input: OniPublishInput,
  doiPlaceholder: string
): string {
  const graph = Array.isArray(crate.crateJson['@graph']) ? (crate.crateJson['@graph'] as AnyRecord[]) : [];
  const root = graph.find(entity => entity['@id'] === crate.rootId) ?? {};
  const snapshot = datasetSnapshot(graph, root);
  const { dataset } = snapshot;
  const payloadPaths = new Set(crate.attachments.map(({ logicalPath }) => logicalPath));
  const parts = Array.isArray(dataset.hasPart) ? (dataset.hasPart as Array<{ '@id': string }>) : [];
  const metadata = input.record?.metadata ?? {};
  const citationDoi = metadata.citation_doi;
  return stringifyDeterministic({
    oid: input.oid,
    title: dataset.name,
    datasetUrl: crate.datasetUrl,
    citation_doi:
      typeof citationDoi === 'string' && doiPlaceholder ? citationDoi.replace(doiPlaceholder, crate.datasetUrl) : citationDoi,
    citation_publication_date: metadata.citation_publication_date,
    accessRights_text: metadata.accessRights_text,
    accessRights_url: metadata.accessRights_url,
    license_statement: metadata.license_statement,
    license_statement_url: metadata.license_statement_url,
    metadataOnly: parts.length === 0,
    dataLocations: parts.map(({ '@id': location }) => ({
      type: payloadPaths.has(location) ? 'attachment' : 'url',
      location,
    })),
    ...snapshot,
  });
}

export async function writeCrateMetadataArtifacts(
  write: (filename: string, contents: string) => Promise<void>,
  crate: AnyRecord,
  metadataConfig: OniMetadataConfig
): Promise<void> {
  const primaryFilename = metadataConfig.jsonldFilename;
  const filenames = new Set<string>([primaryFilename]);
  if (metadataConfig.writeLegacyJsonld === true) {
    filenames.add(CANONICAL_JSONLD_FILENAME);
    filenames.add(LEGACY_JSONLD_FILENAME);
  }

  const previewTarget = filenames.has(CANONICAL_JSONLD_FILENAME) ? CANONICAL_JSONLD_FILENAME : primaryFilename;
  const needsRewrite = filenames.size > 1;
  const previewCrate = needsRewrite ? rewriteDescriptorReferences(crate, filenames, previewTarget) : crate;

  for (const name of filenames) {
    const content =
      !needsRewrite ? crate : name === previewTarget ? previewCrate : rewriteDescriptorReferences(crate, filenames, name);
    await write(name, JSON.stringify(content, null, 2));
  }

  const previewFilename = typeof metadataConfig.htmlPreviewFilename === 'string' ? metadataConfig.htmlPreviewFilename.trim() : '';
  if (previewFilename !== '') {
    await write(previewFilename, await renderOniPreviewHtml(previewCrate));
  }
}
