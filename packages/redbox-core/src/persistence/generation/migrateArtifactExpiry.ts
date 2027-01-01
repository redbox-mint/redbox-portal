import type { PersistenceOwner } from '../owner.js';
import { mongoDatabase, persistenceOperation } from '../runtime.js';
import { postgresqlRepositoryUrl } from '../prisma/postgresqlSelection.js';

/** Released Mongo installations can have an ISO expiry without its native TTL companion.
 * Run once through the application migration ledger, after the new TTL index is ready.
 * PostgreSQL starts with a non-null timestamp in migration 028.
 */
export async function migrateGenerationArtifactExpiry(owner: PersistenceOwner): Promise<void> {
  if (postgresqlRepositoryUrl(owner, 'generation')) return;
  await persistenceOperation(owner, async () => {
    // Use a server-side conversion so the migration never reads ciphertext into application memory.
    const artifacts = (await mongoDatabase(owner, 'mongodb')).collection('generationrunartifact');
    const deadline = { $convert: { input: '$expiresAt', to: 'date', onError: null, onNull: null } };
    await artifacts.updateMany({ $expr: { $ne: ['$expiresAtDate', deadline] } }, [
      { $set: { expiresAtDate: deadline } },
    ]);
    // Diagnostic payloads without a usable retention deadline cannot be retained.
    await artifacts.deleteMany({ $expr: { $eq: [deadline, null] } });
  });
}
