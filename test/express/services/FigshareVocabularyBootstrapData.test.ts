import { escapeRegExp } from 'lodash';
const { current: selected, service } = require('../../helpers/portalFixture.cjs');
const runtime: typeof import('@researchdatabox/redbox-core/dist/persistence/runtime') =
  require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
const { prismaModelFilter } = require('@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter.js');
async function cleanAll(...tasks: Array<() => Promise<unknown>>) {
  let failed = 0;
  for (const task of tasks) {
    try { await task(); } catch { failed++; }
  }
  if (failed) throw new Error('Failed fixture cleanups ' + failed);
}
const aliases: Record<string, string> = { RBReport: 'report' };
const collection = (name: string) => aliases[name] ?? name.toLowerCase();
async function model(name: string): Promise<any> {
  const storage = [
    'IntegrationAudit',
    'BrandingConfigHistory',
    'RecordAudit',
    'Record',
    'DeletedRecord',
    'RecordSchemaArtifact',
    'RecordSchemaReference',
  ].includes(name);
  const client = storage ? await runtime.prismaDatabase(selected().owner, 'redboxStorage') : await runtime.prismaDatabase(selected().owner, 'mongodb');
  return client.orm[collection(name)];
}
function predicate(input: any = {}): any {
  if (typeof input === 'string') return { _id: input };
  return Object.fromEntries(
    Object.entries(input.where ?? input).map(([key, value]: [string, any]) => {
      if (['or', 'and'].includes(key)) return ['$' + key, value.map(predicate)];
      if (Array.isArray(value)) value = { $in: value };
      else if (value && typeof value.startsWith === 'string') value = { $regex: '^' + escapeRegExp(value.startsWith) };
      else if (value && typeof value === 'object' && typeof value.contains === 'string')
        value = { $regex: escapeRegExp(value.contains) };
      else if (value && typeof value === 'object' && !(value instanceof Date))
        value = Object.fromEntries(
          Object.entries(value).map(([op, v]) => [
            { in: '$in', nin: '$nin', '!=': '$ne', '>': '$gt', '>=': '$gte', '<': '$lt', '<=': '$lte' }[op] ?? op,
            v,
          ])
        );
      return [key === 'id' ? '_id' : key, value];
    })
  );
}
function snapshot(row: any): any {
  if (!row) return null;
  const { _id, ...values } = row;
  return { ...values, id: _id };
}
async function fixtureRows(name: string, where: any = {}): Promise<any[]> {
  const query = (await model(name)).where(prismaModelFilter(predicate(where)));
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureRow(name: string, where: any): Promise<any> {
  return (await fixtureRows(name, where))[0] ?? null;
}
async function fixtureCount(name: string, where: any = {}): Promise<number> {
  return (await fixtureRows(name, where)).length;
}
async function fixtureRemove(name: string, where: any): Promise<any[]> {
  const rows = await fixtureRows(name, where),
    entity = await model(name);
  await cleanAll(...rows.map(row => async () => {
    if (name === 'User') await runtime.getIdentityRepositories(selected().owner).replaceMemberships('user', row.id, []);
    await entity.where(prismaModelFilter({ _id: row.id })).delete();
  }));
  return rows;
}
import { expect } from 'chai';
import sinon from 'sinon';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Exercises the declarative Figshare import end to end against the real datastore.
 *
 * The catalogue is served by the built-in fixture client (`selected().config.figshareDev`), so no
 * live Figshare call is made. What matters here is the shape of what lands in the database:
 * a read-only mirror, an editable clone, and an *approved* crosswalk - publishing rejects a
 * crosswalk that has no approved revision, so a draft one would make the bootstrap pointless.
 */
describe('Figshare vocabulary bootstrap data integration', function () {
  const SCOPE = 'public';
  const TAXONOMY_ID = '77';
  const CLONE_NAME = 'Bootstrap Figshare Clone';
  const CLONE_SLUG = 'bootstrap-figshare-clone';
  const CROSSWALK_NAME = 'Bootstrap Figshare Crosswalk';

  const CATEGORIES = [
    { id: 9001, title: 'Bootstrap Root', parent_id: 0, source_id: '77-A', taxonomy_id: 77, is_selectable: false, has_children: true },
    { id: 9002, title: 'Bootstrap Child One', parent_id: 9001, source_id: '77-A1', taxonomy_id: 77, is_selectable: true, has_children: false },
    { id: 9003, title: 'Bootstrap Child Two', parent_id: 9001, source_id: '77-A2', taxonomy_id: 77, is_selectable: true, has_children: false }
  ];

  let tempDir: string;
  let brandId: string;
  let brandName: string;
  let originalBootstrap: any;
  let owned = false;
  let configured = false;
  let originalFigshareDev: unknown;
  let originalBootstrapFigshareImports: boolean | undefined;
  let appConfigStub: sinon.SinonStub | undefined;

  const getService = (): { bootstrapData: () => Promise<void> } => {
    return service('FigshareVocabularyService') as { bootstrapData: () => Promise<void> };
  };

  const writeManifest = async (imports: unknown[]): Promise<void> => {
    await fs.writeFile(
      path.join(tempDir, 'vocabularies', 'figshare-imports.json'),
      JSON.stringify({ imports }),
      'utf8'
    );
  };

  const cleanup = async (): Promise<void> => {
    const sources = await fixtureRows("FigshareVocabularySource", { scope: SCOPE, taxonomyId: TAXONOMY_ID });
    const sourceIds = sources.map((source: { id: string }) => String(source.id));
    const mirrorVocabularyIds = sources
      .map((source: { vocabulary?: string }) => source.vocabulary)
      .filter((id): id is string => Boolean(id))
      .map(String);
    const crosswalks = sourceIds.length > 0
      ? await fixtureRows("FigshareVocabularyCrosswalk", { figshareSource: sourceIds })
      : [];
    const crosswalkIds = crosswalks.map((crosswalk: { id: string }) => String(crosswalk.id));

    if (crosswalkIds.length > 0) {
      await fixtureRemove("FigshareVocabularyCrosswalkMapping", { crosswalk: crosswalkIds });
      await fixtureRemove("FigshareVocabularyCrosswalk", { id: crosswalkIds });
    }
    if (sourceIds.length > 0) {
      await fixtureRemove("FigshareVocabularyCategory", { source: sourceIds });
      await fixtureRemove("FigshareVocabularySource", { id: sourceIds });
    }
    await fixtureRemove("FigshareVocabularySyncRun", { scope: SCOPE, taxonomyId: TAXONOMY_ID });

    const vocabularies = await fixtureRows("Vocabulary", {
      or: [
        { slug: CLONE_SLUG },
        { id: mirrorVocabularyIds }
      ]
    });
    const vocabularyIds = vocabularies.map((vocabulary: { id: string }) => String(vocabulary.id));
    if (vocabularyIds.length > 0) {
      await fixtureRemove("VocabularyEntry", { vocabulary: vocabularyIds });
      await fixtureRemove("Vocabulary", { id: vocabularyIds });
    }
  };

  before(async function () {
    this.timeout(60000);

    const defaultBrand = service('BrandingService').getDefault();
    brandId = String(defaultBrand.id);
    brandName = String(defaultBrand.name);

    if (await fixtureCount('FigshareVocabularySource', { scope: SCOPE, taxonomyId: TAXONOMY_ID }) ||
        await fixtureCount('FigshareVocabularySyncRun', { scope: SCOPE, taxonomyId: TAXONOMY_ID }) ||
        await fixtureCount('Vocabulary', { slug: CLONE_SLUG }) ||
        await fixtureCount('FigshareVocabularyCrosswalk', { name: CROSSWALK_NAME }))
      throw new Error('Figshare bootstrap fixture keys already occupied');
    owned = true;
    await cleanup();

    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'figshare-bootstrap-'));
    await fs.mkdir(path.join(tempDir, 'vocabularies'), { recursive: true });
    await writeManifest([{
      scope: SCOPE,
      taxonomyId: TAXONOMY_ID,
      localCloneName: CLONE_NAME,
      localCloneSlug: CLONE_SLUG,
      crosswalkName: CROSSWALK_NAME
    }]);

    originalBootstrap = selected().config.bootstrap;
    originalFigshareDev = selected().config.figshareDev;
    originalBootstrapFigshareImports = selected().config.vocab.bootstrapFigshareImports;

    configured = true;
    selected().config.bootstrap = { ...(selected().config.bootstrap ?? {}), bootstrapDataPath: tempDir };
    selected().config.vocab.bootstrapFigshareImports = true;
    selected().config.figshareDev = {
      enabled: true,
      mode: 'fixture',
      fixtures: { categories: CATEGORIES }
    };

    // resolveFigshareVocabularyConfig() reads the per-brand application configuration, so the
    // brand needs a figsharePublishing block before the importer will do anything at all.
    const appConfig = service('AppConfigService');
    const getConfig = appConfig.getAppConfigurationForBrand.bind(appConfig);
    const originalBrandConfig = getConfig(brandName);
    appConfigStub = sinon.stub(appConfig, 'getAppConfigurationForBrand').callsFake((name: string) =>
      name === brandName ? {
        ...originalBrandConfig,
        figsharePublishing: {
          enabled: false,
          connection: { baseUrl: 'https://api.figshare.example/v2', token: '' }
        }
      } : getConfig(name)
    );
  });

  after(async function () {
    this.timeout(60000);

    await cleanAll(
      async () => appConfigStub?.restore(),
      async () => {
        if (!configured) return;
        selected().config.bootstrap = originalBootstrap;
        selected().config.figshareDev = originalFigshareDev;
        selected().config.vocab.bootstrapFigshareImports = originalBootstrapFigshareImports;
      },
      async () => { if (owned) await cleanup(); },
      async () => { if (tempDir) await fs.rm(tempDir, { recursive: true, force: true }); }
    );
  });

  it('creates the mirror, the editable clone and an approved crosswalk', async function () {
    this.timeout(60000);

    await getService().bootstrapData();

    const source = await fixtureRow("FigshareVocabularySource", {
      branding: brandId,
      scope: SCOPE,
      taxonomyId: TAXONOMY_ID
    });
    expect(source, 'FigshareVocabularySource').to.exist;

    const mirror = await fixtureRow("Vocabulary", { id: source.vocabulary });
    expect(mirror.source).to.equal('external');
    expect(mirror.figshareSourceKey).to.equal(`${brandId}:${SCOPE}:${TAXONOMY_ID}`);

    const categoryCount = await fixtureCount("FigshareVocabularyCategory", { source: source.id });
    expect(categoryCount).to.equal(CATEGORIES.length);

    const clone = await fixtureRow("Vocabulary", { slug: CLONE_SLUG });
    expect(clone, 'clone vocabulary').to.exist;
    expect(clone.source).to.not.equal('external');
    const cloneEntryCount = await fixtureCount("VocabularyEntry", { vocabulary: clone.id });
    expect(cloneEntryCount).to.equal(CATEGORIES.length);

    const crosswalk = await fixtureRow("FigshareVocabularyCrosswalk", { figshareSource: source.id });
    expect(crosswalk, 'crosswalk').to.exist;
    expect(crosswalk.name).to.equal(CROSSWALK_NAME);
    expect(String(crosswalk.localVocabulary)).to.equal(String(clone.id));
    expect(crosswalk.status).to.equal('approved');
    expect(Number(crosswalk.approvedRevision)).to.equal(Number(crosswalk.workingRevision));

    const approvedMappings = await fixtureCount("FigshareVocabularyCrosswalkMapping", {
      crosswalk: crosswalk.id,
      revision: crosswalk.approvedRevision,
      status: 'approved'
    });
    expect(approvedMappings).to.equal(CATEGORIES.length);
  });

  it('resolves record codes to Figshare category ids through the bootstrapped crosswalk', async function () {
    this.timeout(60000);

    const source = await fixtureRow("FigshareVocabularySource", { scope: SCOPE, taxonomyId: TAXONOMY_ID });
    const crosswalk = await fixtureRow("FigshareVocabularyCrosswalk", { figshareSource: source.id });

    const resolved = await service('FigshareVocabularyService').resolveCategories({
      brandId,
      crosswalkId: String(crosswalk.id),
      sourceVocabularyId: String(crosswalk.localVocabulary),
      codes: ['77-A1', '77-A2']
    });

    expect(resolved.categoryIds).to.deep.equal([9002, 9003]);
    expect(resolved.unresolvedCodes).to.deep.equal([]);
  });

  it('is idempotent when bootstrapData is called repeatedly', async function () {
    this.timeout(60000);

    await getService().bootstrapData();

    const sourceCount = await fixtureCount("FigshareVocabularySource", { scope: SCOPE, taxonomyId: TAXONOMY_ID });
    const cloneCount = await fixtureCount("Vocabulary", { slug: CLONE_SLUG });
    const crosswalkCount = await fixtureCount("FigshareVocabularyCrosswalk", { name: CROSSWALK_NAME });

    expect(sourceCount).to.equal(1);
    expect(cloneCount).to.equal(1);
    expect(crosswalkCount).to.equal(1);
  });
});
