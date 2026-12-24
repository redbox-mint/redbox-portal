import {
  prismaModelFilter,
  prismaRecordFieldOperations,
  decodeRecordMetadata,
  prismaRecordValues,
  prismaRecordSnapshot,
} from '@researchdatabox/redbox-core/extensions/storage';
import type { StoragePrismaClient } from '@researchdatabox/redbox-core/extensions/storage';
import type { Document } from 'mongodb';
import type { RecordDocuments } from './RecordDocuments';

/** Record CRUD uses model APIs, including atomic returning updates.
 * The atomic removed snapshot uses a typed plan to preserve field presence.
 * The private operator-shaped port retains the existing lifecycle protocol;
 * no raw commands, driver calls or native update pipelines are executed here.
 */
export function prismaRecordDocuments(
  client: StoragePrismaClient,
  name: 'record' | 'deletedrecord' | 'recordidentity'
): RecordDocuments {
  const model = client.orm[name];
  const decode = <T extends Document | null>(row: T) => (name === 'recordidentity' ? row : decodeRecordMetadata(row));
  const list: RecordDocuments['list'] = async <T = Document>(
    where: Document,
    options: Parameters<RecordDocuments['list']>[1] = {}
  ): Promise<T[]> => {
    const { sort: order, limit } = options;
    if (name !== 'recordidentity' || (order && Object.keys(order).some(field => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(field)))) {
      // The typed builder supports dotted sorts and preserves the declared field codecs.
      const matched = client.query.from(name).match(prismaModelFilter(where, ['_id']));
      const sorted = order ? matched.sort(order as Record<string, 1 | -1>) : matched;
      const skipped = options.skip ? sorted.skip(options.skip) : sorted;
      const bounded = limit ? skipped.limit(limit) : skipped;
      let plan = bounded.build();
      if (name !== 'recordidentity') {
        // Preserve absent wrapper fields without suppressing explicit nulls or bypassing field codecs.
        const shape = plan.resultShape;
        if (shape?.kind !== 'document' || shape.fields.revision?.kind !== 'leaf') {
          throw new TypeError('Record lists require a declared revision field.');
        }
        const fields = { ...shape.fields };
        fields.revision = { ...shape.fields.revision, nullable: false };
        if (name === 'deletedrecord') {
          const brand = shape.fields.brandId;
          if (brand?.kind !== 'leaf') throw new TypeError('Expected a deleted record brand leaf');
          fields.brandId = { ...brand, nullable: false };
        }
        plan = { ...plan, resultShape: { ...shape, fields } };
      }
      const rows = await (await client.runtime()).query(plan).toArray();
      return rows.map(row => {
        const missingRevision = name !== 'recordidentity' && 'revision' in row && row.revision === undefined;
        const missingBrand = name === 'deletedrecord' && 'brandId' in row && row.brandId === undefined;
        if (missingRevision || missingBrand) {
          const copy: Document = { ...row };
          if (missingRevision) delete copy.revision;
          if (missingBrand) delete copy.brandId;
          return decode(copy);
        }
        return decode(row);
      }) as T[];
    }
    let query = model.where(prismaModelFilter(where));
    if (order) query = query.orderBy(order as Record<string, 1 | -1>);
    if (options.skip) query = query.offset(options.skip);
    if (limit) query = query.limit(limit);
    // Only the declared model fields can be returned. T is private protocol
    // projection typing, never an alternative database representation.
    return (await query.all().toArray()).map(decode) as T[];
  };
  return {
    list,
    findOne: async where =>
      name === 'deletedrecord'
        ? (await list(where, { limit: 1 }))[0] ?? null
        : decode(await model.where(prismaModelFilter(where)).first()),
    insertOne: values => model.create(prismaRecordValues(values)),
    findOneAndUpdate: async (where, update) =>
      decode(await model.where(prismaModelFilter(where)).update(() => prismaRecordFieldOperations(update))),
    findOneAndDelete: async where =>
      name === 'record'
        ? prismaRecordSnapshot(client, where, true)
        : decode(await model.where(prismaModelFilter(where)).delete()),
    async updateOne(where, update) {
      const row = await model.where(prismaModelFilter(where)).update(() => prismaRecordFieldOperations(update));
      return { matchedCount: row ? 1 : 0 };
    },
    async updateMany(where, update) {
      return {
        modifiedCount: await model
          .where(prismaModelFilter(where))
          .updateAndCount(() => prismaRecordFieldOperations(update)),
      };
    },
    deleteOne: where => model.where(prismaModelFilter(where)).delete(),
    async count(where) {
      const plan = client.query
        .from(name)
        .match(prismaModelFilter(where, ['_id']))
        .count('total')
        .build();
      return (await (await client.runtime()).query(plan).toArray())[0]?.total ?? 0;
    },
  };
}
