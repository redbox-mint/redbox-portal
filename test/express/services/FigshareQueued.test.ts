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
async function fixtureRemove(name: string, where: any): Promise<any[]> {
  const rows = await fixtureRows(name, where),
    entity = await model(name);
  await cleanAll(...rows.map(row => async () => {
    if (name === 'User') await runtime.getIdentityRepositories(selected().owner).replaceMemberships('user', row.id, []);
    await entity.where(prismaModelFilter({ _id: row.id })).delete();
  }));
  return rows;
}
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { type RecordWriteOptions } from '@researchdatabox/redbox-core';
import type { FigshareSyncRepository } from '@researchdatabox/redbox-core/dist/persistence/figshare/FigshareSyncRepository';

/** Runs with the selected Express application and real configured core/record datastores. */
describe('Figshare durable intent integration', function () {
  this.timeout(30000);
  const created: string[] = [];
  let store:FigshareSyncRepository;
  before(async () => {
    store=runtime.getFigshareSyncRepository(selected().owner);
    await store.assertReady();
  });
  after(async () => {
    const storage = service('RecordsService').getFigshareIntentStorage();
    await cleanAll(...created.flatMap(oid => [
      () => fixtureRemove('FigshareSync', { oid }), () => storage.delete(oid, true)
    ]));
  });
  it('persists an intent before queue submission, imports it once, and protects partial writes', async () => {
    const storage = service('RecordsService').getFigshareIntentStorage();
    const brand = service('BrandingService').getDefault();
    const options: RecordWriteOptions = { figshareIntent: { saveToken: randomUUID(), readiness: 'initialising', requestedBy: 'integration-test', intents: [{ kind: 'sync', policyId: 'test', condition: '' }] } };
    const response = await storage.create(brand, { metadata: { title: 'Figshare integration fixture' }, metaMetadata: { brandId: brand.id, type: 'rdmp' }, workflow: { stage: 'draft' }, authorization: {} }, {}, {}, options);
    assert.equal(response.success, true); created.push(response.oid);
    let record = await storage.getMeta(response.oid);
    assert.equal(record.figshareSyncIntent?.readiness, 'initialising');
    assert.equal(await storage.readyFigshareIntent!(response.oid, options.figshareIntent!.saveToken), true);
    record = await storage.getMeta(response.oid);
    await store.importSource(response.oid, String(brand.id), record.figshareSyncIntent!);
    await store.importSource(response.oid, String(brand.id), record.figshareSyncIntent!);
    assert.equal((await store.get(response.oid))?.work.sync.requested, 1);
    assert.equal(await storage.acknowledgeFigshareIntent!(response.oid, 1), true);
    const results = await Promise.all(['one', 'two'].map(owner => store.claim(response.oid, String(brand.id), owner, 30000)));
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal((await storage.setRecordFields!(response.oid, { 'metadata.figshare_article_id': '51' }, record.recordVersion ?? 0, ['metadata.figshare_article_id'])).updated, true);
    assert.equal((await storage.setRecordFields!(response.oid, { 'metadata.figshare_article_id': '52' }, record.recordVersion ?? 0, ['metadata.figshare_article_id'])).updated, false);
    assert.equal((await storage.getMeta(response.oid)).metadata.title, 'Figshare integration fixture');
  });
});
