import { createHash } from 'node:crypto';
import type { Db, Document } from 'mongodb';
import type { UpgradeRule } from './ReviewedUpgrade';

// Scope by the transform, so correcting a consumer decision after a blocked
// run still uses the original rows. Never replace a snapshot on resume.
export function consumerSnapshot(db: Db, rules: UpgradeRule[]) {
  const prefix = 'upgradeBefore_' + createHash('sha256').update(JSON.stringify(rules)).digest('hex');
  const records = db.collection(prefix + '_record');
  async function capture(model: string, row: Document, required = false) {
    const collection = db.collection(prefix + '_' + model);
    const saved = await collection.findOne({ _id: row._id });
    if (saved) return saved;
    if (required) throw Error('CONSUMER_REVIEW');
    await collection.insertOne({ ...row });
    return row;
  }
  return { records, capture };
}
export type ConsumerSnapshot = ReturnType<typeof consumerSnapshot>;
