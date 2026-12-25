import { createRequire } from 'node:module';
import type { Collection, Document } from 'mongodb';

// v4.6.1 package-lock.json. Use the adapter's own find/count machines for
// Waterline criteria, projections and BSON conversion. Only the cursor reads
// are redirected to the preserved originals in the target datastore.
export async function legacyModel(kind: string, records: Collection, originals: Collection) {
  if (require('waterline/package.json').version !== '0.15.2' || require('sails-mongo/package.json').version !== '2.1.2')
    throw Error();
  const { ObjectId } = createRequire(require.resolve('sails-mongo'))('mongodb');
  const Waterline = require('waterline');
  const orm = new Waterline();
  const attributes =
    kind === 'record'
      ? {
          redboxOid: 'string',
          harvestId: 'string',
          metadata: 'json',
          metaMetadata: 'json',
          workflow: 'json',
          authorization: 'json',
          dateCreated: { type: 'string', autoCreatedAt: true },
          lastSaveDate: { type: 'string', autoUpdatedAt: true },
        }
      : {
          username: 'string',
          type: 'string',
          name: 'string',
          email: 'string',
          lastLogin: 'string',
          createdAt: 'string',
          updatedAt: 'string',
        };
  orm.registerModel(
    Waterline.Collection.extend({
      identity: kind,
      primaryKey: 'id',
      attributes: {
        id: { type: 'string', columnName: '_id' },
        ...Object.fromEntries(Object.entries(attributes).map(([k, v]) => [k, typeof v === 'string' ? { type: v } : v])),
      },
    })
  );
  const dryOrm: Document = {};
  const pipeline = (where: Document) => [
    { $replaceWith: { current: '$$ROOT' } },
    { $lookup: { from: originals.collectionName, localField: 'current._id', foreignField: '_id', as: 'prior' } },
    { $replaceWith: { $ifNull: [{ $first: '$prior' }, '$current'] } },
    { $match: where },
  ];
  const connection = {
    collection: () => ({
      async countDocuments(where: Document) {
        const result = await records.aggregate([...pipeline(where), { $count: 'count' }]).next();
        return result?.count ?? 0;
      },
      find(where: Document) {
        const stages: Document[] = [];
        let limit = 0;
        return {
          limit(n: number) {
            limit = n;
            return this;
          },
          sort(entries: [string, number][]) {
            stages.push({ $sort: Object.fromEntries(entries) });
            return this;
          },
          project(fields: Document) {
            stages.push({ $project: fields });
            return this;
          },
          skip(n: number) {
            stages.push({ $skip: n });
            return this;
          },
          async toArray() {
            const rows = await records
              .aggregate([...pipeline(where), ...stages, { $limit: limit }], { allowDiskUse: true })
              .toArray();
            for (const row of rows) {
              // The portal and adapter may have separate copies of BSON.
              if (row._id?._bsontype === 'ObjectId') row._id = new ObjectId(row._id.toHexString());
              else if (typeof row._id !== 'string' || !row._id) throw Error();
            }
            return rows;
          },
        };
      },
    }),
  };
  const execute = (machine: Document) => (_: string, query: Document, done: Function) =>
    machine.fn({ connection, query, dryOrm }, { success: (rows: unknown) => done(null, rows), error: done });
  const adapter = {
    identity: 'snapshot',
    adapterApiVersion: 1,
    datastores: { default: { driver: {} } },
    registerDatastore(_: unknown, models: Document, done: Function) {
      dryOrm.models = Object.values(models).map(m => ({ ...m, attributes: m.definition }));
      done();
    },
    find: execute(require('sails-mongo/lib/private/machines/find-records')),
    count: execute(require('sails-mongo/lib/private/machines/count-records')),
  };
  const model = await new Promise<Document>((resolve, reject) =>
    orm.initialize(
      { adapters: { snapshot: adapter }, datastores: { default: { adapter: 'snapshot' } } },
      (error: Error, result: Document) => (error ? reject(error) : resolve(result.collections[kind]))
    )
  );
  // Waterline's advisory schema warnings print whole documents. Preserve
  // adapter conversion and column mapping, suppress only those diagnostics.
  return {
    count: (criteria: Document) => model.count(criteria),
    find: (criteria: Document) => ({
      meta: (options: Document) => model.find(criteria).meta({ ...options, skipRecordVerification: true }),
    }),
  };
}
