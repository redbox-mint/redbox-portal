import { RBValidationError } from '../../model/RBValidationError.js';
import { isHttpUrl, previewFileHref } from './links.js';
import { ONI_PREVIEW_TEMPLATE } from './previewTemplate.js';
import domPurify from 'dompurify';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import { CANONICAL_JSONLD_FILENAME, type OniOutputPlan } from './outputPaths.js';
import type { AnyRecord, OniCrateBuildResult, OniPublishInput } from './types.js';

type PreviewRenderer = {
  ROCrate: new (data: AnyRecord, options?: AnyRecord) => unknown;
  renderTemplate: (options: {
    crate: unknown;
    template: string;
    layout: { isHttpUrl: typeof isHttpUrl; fileHref(id: string): string | undefined };
  }) => Promise<string>;
};

let cachedRenderer: PreviewRenderer | undefined;
let cachedPurifier: ReturnType<typeof domPurify> | undefined;

function getPreviewRenderer(): PreviewRenderer {
  if (!cachedRenderer) {
    // The package's top-level renderSinglePage always uses its built-in template.
    const { ROCrate } = require('ro-crate') as Pick<PreviewRenderer, 'ROCrate'>;
    const { renderTemplate } = require('ro-crate-html-lite/lib/preview.js') as Pick<PreviewRenderer, 'renderTemplate'>;
    cachedRenderer = { ROCrate, renderTemplate };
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

function artifactConflict(path: string, expected: string): never {
  const message = `Expected ${expected} at '${path}'. Choose another path or migrate the existing root file.`;
  throw new RBValidationError({
    message,
    displayErrors: [
      {
        code: 'oni-root-artifact-conflict',
        title: 'Conflicting Oni root artifact',
        detail: message,
        meta: { path },
      },
    ],
  });
}

export function parseRootDescriptor(text: string, path: string, rootId: string): AnyRecord {
  const expected = 'an RO-Crate descriptor for this collection';
  let crate: AnyRecord;
  try {
    crate = JSON.parse(text);
  } catch {
    artifactConflict(path, expected);
  }
  const graph = crate?.['@graph'];
  if (!crate?.['@context'] || !Array.isArray(graph)) artifactConflict(path, expected);
  const descriptor = graph.find(entity => entity?.['@id'] === path || entity?.['@id'] === './' + path);
  const root = graph.find(entity => entity?.['@id'] === rootId);
  if (
    ![descriptor?.['@type']].flat().includes('CreativeWork') ||
    ![descriptor?.about].flat().some(reference => reference?.['@id'] === rootId) ||
    ![root?.['@type']].flat().includes('Dataset')
  ) {
    artifactConflict(path, expected);
  }
  return crate;
}

export function validateRootPreview(html: string, path: string, rootId: string): void {
  const { JSDOM } = require('jsdom') as typeof import('jsdom');
  const main = JSDOM.fragment(html).querySelector('main[data-oni-preview]');
  if (main?.getAttribute('data-oni-preview') !== rootId) {
    artifactConflict(path, 'an Oni preview for this collection');
  }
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

export async function renderOniPreviewHtml(crate: AnyRecord, filename = 'ro-crate-preview.html'): Promise<string> {
  const { ROCrate, renderTemplate } = getPreviewRenderer();
  const graph = new ROCrate(
    {
      ...crate,
      '@context': [crate['@context']].flat().concat({ '@vocab': 'http://schema.org/' }),
    },
    { array: true, link: true, merge: true }
  );
  const html = await renderTemplate({
    crate: graph,
    template: ONI_PREVIEW_TEMPLATE,
    layout: { isHttpUrl, fileHref: id => previewFileHref(filename, id) },
  });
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
      typeof citationDoi === 'string' && doiPlaceholder
        ? citationDoi.replace(doiPlaceholder, crate.datasetUrl)
        : citationDoi,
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
  plan: OniOutputPlan,
  existing = new Set<string>(),
  sourceFilename?: string
): Promise<void> {
  const aliases = new Set(plan.descriptors);
  if (sourceFilename) aliases.add(sourceFilename);
  const previewTarget = plan.descriptors.has(CANONICAL_JSONLD_FILENAME)
    ? CANONICAL_JSONLD_FILENAME
    : [...plan.descriptors][0];
  const descriptor = (name: string) => (aliases.size > 1 ? rewriteDescriptorReferences(crate, aliases, name) : crate);
  for (const name of plan.descriptors) {
    if (!existing.has(name)) await write(name, JSON.stringify(descriptor(name), null, 2));
  }
  if (plan.preview && !existing.has(plan.preview)) {
    await write(plan.preview, await renderOniPreviewHtml(descriptor(previewTarget), plan.preview));
  }
}
