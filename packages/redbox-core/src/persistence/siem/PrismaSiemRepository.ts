import { prismaModelRow } from '../prisma/modelRow.js';
import { randomUUID } from 'node:crypto';
import {
  coercePersistenceQueryScalar,
  persistenceQueryFields,
  persistenceStringBounds,
  assertPersistencePatch,
} from '../scalars.js';
import { assertPersistencePage } from '../pagination.js';
import type { CorePrismaClient } from '../prisma/client.js';
import { mongoRepositoryDocuments } from '../prisma/mongoRepositoryDocuments.js';
import type { PostgresqlDocumentPage } from '../prisma/postgresqlDocuments.js';
import type { SiemRepository, SecurityEventRow, DeliveryAttemptRow } from './SiemRepository.js';
import type { SiemCollection } from './physical.js';
import { encodeSiem, siemOperation, siemFields } from './physical.js';
import { PersistenceError } from '../errors.js';

/** The same eligible predicate covers polling and the atomic claim. Null matches legacy absence. */
function readyFilter(brandId: string, now: string) {
  return {
    brandId,
    $and: [
      { $or: [{ nextEligibleAt: null }, { nextEligibleAt: { $lte: now } }] },
      {
        $or: [
          { deliveryState: { $in: ['pending', 'failed', 'partial'] } },
          { deliveryState: 'processing', leaseExpiresAt: { $lte: now } },
          { deliveryState: 'processing', leaseExpiresAt: null },
        ],
      },
    ],
  };
}
type Values = Record<string, unknown>;
interface SiemDocuments {
  create(collection: SiemCollection, values: Values): Promise<Values>;
  find(collection: SiemCollection, where: Values): Promise<Values | null>;
  list(collection: SiemCollection, where: Values, page?: PostgresqlDocumentPage): Promise<Values[]>;
  update(collection: SiemCollection, where: Values, values: Values): Promise<Values | null>;
  count(collection: SiemCollection, where: Values): Promise<number>;
  delete(collection: SiemCollection, where: Values, many: boolean): Promise<unknown>;
}
export function prismaSiemRepository(client: CorePrismaClient): SiemRepository {
  return siemRepository(mongoRepositoryDocuments(client));
}
export function siemRepository(documents: SiemDocuments): SiemRepository {
  const events = 'securityevent';
  const attempts = 'siemdeliveryattempt';
  const event = (row: Record<string, unknown> | null) => prismaModelRow<SecurityEventRow>(row);
  const history = (row: Record<string, unknown>) => prismaModelRow<DeliveryAttemptRow>(row)!;
  const filter = (value: object, kind: 'events' | 'attempts') => {
    const allowed =
      kind === 'events'
        ? ['brandId', 'eventId', 'eventType', 'category', 'severity', 'deliveryState', 'occurredAt']
        : ['brandId', 'eventId', 'destinationId', 'status', 'startedAt'];
    const result: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value)) {
      if (v === undefined) continue;
      if (!allowed.includes(key)) throw new PersistenceError('invalid-siem', 'Unsupported SIEM filter.');
      result[key] =
        key === 'occurredAt' || key === 'startedAt'
          ? persistenceStringBounds(v)
          : coercePersistenceQueryScalar(v, 'string');
    }
    return result;
  };
  return {
    capture: input =>
      siemOperation(async () => {
        const values = encodeSiem(events, input);
        try {
          await documents.create(events, values);
        } catch (error) {
          if (
            !error ||
            typeof error !== 'object' ||
            !('code' in error) ||
            ![11000, 'E_UNIQUE'].includes(error.code as string | number)
          )
            throw error;
          if (!(await documents.find(events, { eventId: values.eventId, brandId: values.brandId }))) throw error;
        }
      }),
    findEvent: (eventId, brandId) =>
      siemOperation(async () => event(await documents.find(events, persistenceQueryFields({ eventId, brandId })))),
    listEvents: (where, skip, limit) =>
      siemOperation(async () => {
        assertPersistencePage([skip, limit], 'invalid-siem');
        const query = filter(where, 'events');
        if (limit === 0) return [];
        const rows = await documents.list(events, query, { sort: { occurredAt: -1 }, start: skip, rows: limit });
        return rows.map(row => event(row)!);
      }),
    countEvents: where => siemOperation(() => documents.count(events, filter(where, 'events'))),
    appendAttempt: input =>
      siemOperation(async () => {
        await documents.create(attempts, encodeSiem(attempts, input));
      }),
    listAttempts: (where, skip, limit) =>
      siemOperation(async () => {
        assertPersistencePage([skip, limit], 'invalid-siem');
        const query = filter(where, 'attempts');
        if (limit === 0) return [];
        const rows = await documents.list(attempts, query, { sort: { startedAt: -1 }, start: skip, rows: limit });
        return rows.map(history);
      }),
    countAttempts: where => siemOperation(() => documents.count(attempts, filter(where, 'attempts'))),
    readyEvents: (brandId, limit) =>
      siemOperation(async () => {
        const rows = await documents.list(events, readyFilter(brandId, new Date().toISOString()), {
          sort: { occurredAt: 1 },
          rows: limit ? Math.abs(limit) : undefined,
        });
        return rows.map(row => event(row)!);
      }),
    claimDelivery: (candidate, leaseMs) =>
      siemOperation(async () => {
        if (!Number.isFinite(leaseMs) || leaseMs <= 0)
          throw new PersistenceError('invalid-siem', 'SIEM lease duration must be positive milliseconds.');
        const now = new Date().toISOString(),
          token = randomUUID();
        const saved = await documents.update(
          events,
          { ...readyFilter(candidate.brandId, now), eventId: candidate.eventId },
          {
            deliveryState: 'processing',
            leaseToken: token,
            leaseExpiresAt: new Date(Date.now() + leaseMs).toISOString(),
            updatedAt: now,
          }
        );
        if (!saved) return null;
        // Read back the live owner before authorizing an external delivery.
        return event(
          await documents.find(events, {
            eventId: candidate.eventId,
            brandId: candidate.brandId,
            leaseToken: token,
            leaseExpiresAt: { $gt: new Date().toISOString() },
          })
        );
      }),
    saveDelivery: (owned, values) =>
      siemOperation(async () => {
        if (!owned.leaseToken) return false;
        assertPersistencePatch(values);
        for (const field of Object.keys(values))
          if (!Object.hasOwn(siemFields.securityevent, field) && !['createdAt', 'updatedAt'].includes(field))
            throw new PersistenceError(
              'invalid-siem',
              'Declare real stored SIEM fields in the Prisma contract before writing them.'
            );
        const now = new Date().toISOString();
        return !!(await documents.update(
          events,
          {
            eventId: owned.eventId,
            brandId: owned.brandId,
            leaseToken: owned.leaseToken,
            leaseExpiresAt: { $gt: now },
          },
          { ...values, updatedAt: now }
        ));
      }),
    cleanupDeadLetters: (brandId, cutoff, limit) =>
      siemOperation(async () => {
        const filter = {
          brandId,
          deliveryState: 'deadLetter',
          $or: [
            { terminalAt: { $lte: cutoff, $type: 'string' } },
            { terminalAt: { $exists: false }, updatedAt: { $lte: cutoff } },
          ],
        };
        const rows = await documents.list(events, filter, {
          sort: { occurredAt: 1 },
          rows: limit ? Math.abs(limit) : undefined,
        });
        for (const row of rows) {
          await documents.delete(attempts, { eventId: row.eventId, brandId }, true);
          await documents.delete(events, { ...filter, eventId: row.eventId }, true);
        }
      }),
  };
}
