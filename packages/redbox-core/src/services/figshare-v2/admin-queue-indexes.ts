import type { Db } from 'mongodb';

/** Reuse the scoped record search and worker indexes, even before the first
 * dispatch. The sync store still owns global namespace/article uniqueness. */
export async function ensureFigshareQueueIndexes(db: Db, recordTable: string, syncDb: Db = db) {
  await syncDb.collection('figsharesync').createIndexes([
    { key: { oid: 1 }, unique: true },
    { key: { brandId: 1, 'binding.articleId': 1, oid: 1 }, partialFilterExpression: { 'binding.articleId': { $exists: true } } }
  ]);
  await db.collection(recordTable).createIndex({ 'metaMetadata.brandId': 1, redboxOid: 1 });
}
