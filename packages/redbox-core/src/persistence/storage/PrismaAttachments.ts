import { prismaModelRow } from '../prisma/modelRow.js';
import { normalizeMetadataRow, optionalIdentifier, normalizeAccessEvent, optionalString } from './attachmentValues.js';
import { createHash, randomUUID } from 'node:crypto';
import type { Document } from 'mongodb';
import type { CorePrismaClient } from '../prisma/client.js';
import type { PostgresqlDocumentPage } from '../prisma/postgresqlDocuments.js';
import { prismaModelValues } from '../prisma/modelValues.js';
import { prismaModelFilter } from '../prisma/modelFilter.js';
import { attachmentObjectId, encodeAttachment, encodeAttachmentAudit } from './attachmentPhysical.js';
import type { AttachmentAccessAuditAttributes, AttachmentMetadataAttributes } from '../rows/index.js';
import { normalizeAttachmentStagingFileId } from '../../AttachmentStagingIdentity.js';

import type {
  AttachmentMetadataInput,
  AttachmentAccessEvent,
  AttachmentAccessAuditInput,
  AttachmentStagingCleanupClaim,
  AttachmentMutationState,
} from './StorageRepositories.js';

export interface AttachmentAuditInput {
  readonly log: { error(message: string): void };
  emitAccessEvent?(event: AttachmentAccessAuditInput & { brandId?: string }): Promise<unknown>;
  retainFollowup?(work: Promise<void>): Promise<void>;
}
export interface AttachmentDocuments {
  list(collection: 'attachmentmetadata', criteria: Document, page?: PostgresqlDocumentPage): Promise<Document[]>;
  find(collection: 'attachmentmetadata', criteria: Document): Promise<Document | null>;
  create(collection: 'attachmentmetadata' | 'attachmentaccessaudit', data: Document): Promise<Document>;
  update(collection: 'attachmentmetadata', criteria: Document, data: Document): Promise<Document | null>;
  updateAll(collection: 'attachmentmetadata', criteria: Document, data: Document): Promise<unknown>;
  delete(collection: 'attachmentmetadata', criteria: Document, many: false): Promise<unknown>;
}
function mongoAttachmentDocuments(client: CorePrismaClient): AttachmentDocuments {
  const model = client.orm.attachmentmetadata;
  return {
    async list(_collection, criteria, page = {}) {
      let query = model.where(prismaModelFilter(criteria));
      if (page.sort && Object.keys(page.sort).length) query = query.orderBy(page.sort);
      if (page.rows !== undefined) query = query.limit(page.rows);
      return query.all().toArray();
    },
    find: (_collection, criteria) => model.where(prismaModelFilter(criteria)).first(),
    create: (collection, data) =>
      collection === 'attachmentmetadata'
        ? model.create(prismaModelValues(data))
        : client.orm.attachmentaccessaudit.create(prismaModelValues(data)),
    update: (_collection, criteria, data) => model.where(prismaModelFilter(criteria)).update(prismaModelValues(data)),
    updateAll: (_collection, criteria, data) => model.where(criteria).updateAndCount(data),
    delete: (_collection, criteria) => model.where(criteria).delete(),
  };
}
export namespace Services {
  const STAGING_COORDINATOR_OID = '__global_attachment_staging__';
  const STAGING_COORDINATOR_LEASE_MS = 5 * 60 * 1000;
  export class PrismaAttachmentRepository {
    private readonly documents: AttachmentDocuments;
    constructor(
      client: CorePrismaClient | AttachmentDocuments,
      private readonly audit: AttachmentAuditInput
    ) {
      this.documents = 'orm' in client ? mongoAttachmentDocuments(client) : client;
    }
    public async rebindOid(fromOid: string, toOid: string): Promise<void> {
      const from = String(fromOid ?? '').trim(),
        to = String(toOid ?? '').trim();
      if (!from || !to || from === to) return;
      await this.documents.updateAll(
        'attachmentmetadata',
        { oid: from },
        { oid: to, updatedAt: new Date().toISOString() }
      );
    }
    private decode(row: Document | null): AttachmentMetadataAttributes | null {
      return prismaModelRow<AttachmentMetadataAttributes>(row);
    }
    private async metadataRows(
      criteria: Document,
      order: Record<string, 1 | -1> = {},
      limit?: number
    ): Promise<AttachmentMetadataAttributes[]> {
      return (await this.documents.list('attachmentmetadata', criteria, { sort: order, rows: limit })).map(row =>
        this.decode(row)!
      );
    }
    private async readMetadata(criteria: Document): Promise<AttachmentMetadataAttributes | null> {
      return this.decode(await this.documents.find('attachmentmetadata', criteria));
    }
    private async insertMetadata(values: object): Promise<AttachmentMetadataAttributes> {
      return this.decode(await this.documents.create('attachmentmetadata', encodeAttachment(values, false)))!;
    }
    private async patchMetadata(criteria: Document, values: object): Promise<AttachmentMetadataAttributes | null> {
      return this.decode(await this.documents.update('attachmentmetadata', criteria, encodeAttachment(values, true)));
    }
    private async appendAccessAudit(values: object): Promise<void> {
      await this.documents.create('attachmentaccessaudit', encodeAttachmentAudit(values));
    }
    private readonly logHeader = 'AttachmentMetadataService::';

    public async upsert(row: AttachmentMetadataInput): Promise<void> {
      const storageKey = String(row.storageKey ?? '').trim();
      if (!storageKey) {
        throw new Error('AttachmentMetadataService.upsert requires storageKey');
      }

      const payload = normalizeMetadataRow(row);
      const oid = String(payload.oid ?? '').trim();
      const fileId = String(payload.fileId ?? '').trim();
      let existing = (await this.readMetadata({ storageKey })) as AttachmentMetadataAttributes | null;
      // A journal key may be upgraded from the original attachment-only form
      // to the mutation-specific form. Reuse that row when its mutation
      // identity is otherwise unchanged instead of leaving an unresolved
      // legacy row behind on the next retry.
      if (
        !existing &&
        payload.isJournal === true &&
        payload.attachmentId &&
        payload.generation &&
        payload.mutationFileId
      ) {
        existing = (await this.readMetadata({
          oid,
          attachmentId: payload.attachmentId,
          generation: payload.generation,
          mutationFileId: payload.mutationFileId,
          isJournal: true,
        })) as AttachmentMetadataAttributes | null;
      }
      // A physical row may retain its identity if a storage prefix changes,
      // but journal rows must never claim the physical {oid,fileId} row.
      if (!existing && payload.isJournal !== true && oid && fileId) {
        const sameFileRows = await this.metadataRows({ oid, fileId });
        existing = (sameFileRows ?? []).find(candidate => candidate.isJournal !== true) ?? null;
      }
      if (existing?.id) {
        // Create defaults never become an omitted-field patch on an existing row.
        const supplied = new Set(
          Object.entries(row)
            .filter(([, value]) => value !== undefined)
            .map(([field]) => field)
        );
        await this.patchMetadata(
          { _id: attachmentObjectId(existing.id) },
          Object.fromEntries(Object.entries(payload).filter(([field]) => supplied.has(field)))
        );
        return;
      }
      await this.insertMetadata(payload);
    }

    public async findByOid(oid: string): Promise<AttachmentMetadataAttributes[]> {
      const normalizedOid = String(oid ?? '').trim();
      if (!normalizedOid) {
        return [];
      }
      const rows = await this.metadataRows({ oid: normalizedOid }, { createdAt: 1 });
      // Journal rows are retained for reconciliation, but prepared/pending
      // work is not a confirmed physical attachment and must not appear in
      // the listing API. Legacy rows without a mutationState remain visible.
      return rows.filter(row => {
        const mutationState = String(row.mutationState ?? '').trim();
        return (
          row.isJournal !== true &&
          row.operation !== 'delete' &&
          mutationState !== 'cancelled' &&
          (!mutationState || mutationState === 'applied')
        );
      });
    }

    public async findUnresolvedByOid(oid: string): Promise<AttachmentMetadataAttributes[]> {
      const normalizedOid = String(oid ?? '').trim();
      if (!normalizedOid) {
        return [];
      }
      const rows = await this.metadataRows({ oid: normalizedOid }, { createdAt: 1 });
      return rows.filter(
        row =>
          row.isJournal === true &&
          (row.mutationState === 'prepared' ||
            row.mutationState === 'pending' ||
            row.mutationState === 'incomplete' ||
            row.mutationState === 'unknown')
      );
    }

    public async findUnresolvedByStagingFileId(fileId: string): Promise<AttachmentMetadataAttributes[]> {
      const normalizedFileId = normalizeAttachmentStagingFileId(fileId);
      if (!normalizedFileId) return [];
      return this.metadataRows({
        mutationFileId: normalizedFileId,
        isJournal: true,
        mutationState: { $in: ['prepared', 'pending', 'incomplete', 'unknown'] },
      });
    }

    public async prepareMutations(rows: readonly AttachmentMetadataInput[]): Promise<void> {
      for (const row of rows) {
        const attachmentId = String(row.attachmentId ?? '').trim();
        const generation = String(row.generation ?? '').trim();
        const oid = String(row.oid ?? '').trim();
        const mutationFileId = normalizeAttachmentStagingFileId(row.mutationFileId ?? row.fileId);
        if (!oid || !attachmentId || !generation || !mutationFileId) {
          throw new Error('Attachment mutation preparation requires bounded journal identity.');
        }
        if (await this.hasCleanupClaim(oid, mutationFileId)) {
          throw new Error('Attachment staging cleanup already owns this mutation.');
        }
        const token = randomUUID();
        if (
          !(await this.acquireStagingCoordinator(
            oid,
            mutationFileId,
            attachmentId,
            generation,
            token,
            'staging-preparing'
          ))
        ) {
          throw new Error('Attachment staging identity is already reserved.');
        }
        try {
          // The coordinator is held until the prepared row is durable. Cleanup
          // must acquire the same row before its reference scan, so it cannot
          // pass that scan and remove the blob during this preparation window.
          if (await this.hasCleanupClaim(oid, mutationFileId)) {
            throw new Error('Attachment staging cleanup already owns this mutation.');
          }
          const storageKey = String(row.storageKey ?? '').trim();
          const existing = (await this.readMetadata({ storageKey })) as AttachmentMetadataAttributes | null;
          if (existing) {
            throw new Error('Attachment mutation generation already exists.');
          }
          if (
            !(await this.acquireStagingCoordinator(
              oid,
              mutationFileId,
              attachmentId,
              generation,
              token,
              'staging-preparing'
            ))
          ) {
            throw new Error('Attachment staging preparation lease was lost.');
          }
          await this.upsert({
            ...row,
            fileId: this.journalFileId(attachmentId, generation, mutationFileId),
            mutationFileId,
            isJournal: true,
            mutationState: 'prepared',
          });
        } finally {
          if (
            !(await this.releaseStagingCoordinator(
              mutationFileId,
              attachmentId,
              generation,
              token,
              'staging-preparing'
            ))
          ) {
            throw new Error('Attachment staging preparation ownership could not be released safely.');
          }
        }
      }
    }

    public async markMutation(
      oid: string,
      attachmentId: string,
      generation: string,
      mutationState: AttachmentMutationState,
      codeOrMutationFileId?: string,
      legacyMutationFileId?: string
    ): Promise<boolean> {
      const mutationFileId =
        legacyMutationFileId ??
        (mutationState === 'pending' || mutationState === 'applied' ? codeOrMutationFileId : undefined);
      const lastSafeErrorCode =
        legacyMutationFileId === undefined && mutationFileId !== undefined ? undefined : codeOrMutationFileId;
      const criteria = {
        oid: String(oid ?? '').trim(),
        attachmentId: String(attachmentId ?? '').trim(),
        generation: String(generation ?? '').trim(),
        isJournal: true,
        ...(String(mutationFileId ?? '').trim() ? { mutationFileId: String(mutationFileId).trim() } : {}),
      };
      if (!criteria.oid || !criteria.attachmentId || !criteria.generation) {
        return false;
      }
      const existing = (await this.readMetadata(criteria)) as AttachmentMetadataAttributes | null;
      if (!existing?.id) {
        return false;
      }
      const allowedSources: Record<AttachmentMutationState, readonly AttachmentMutationState[]> = {
        prepared: [],
        pending: ['prepared'],
        applied: ['pending'],
        incomplete: ['applied', 'unknown'],
        unknown: ['prepared', 'pending', 'applied'],
        cancelled: ['prepared', 'incomplete'],
        'cleanup-pending': ['cancelled'],
        'cleanup-removing': [],
        cleaned: [],
      };
      const existingState = existing.mutationState as AttachmentMutationState | undefined;
      if (!existingState || !allowedSources[mutationState].includes(existingState)) {
        return false;
      }
      const updated = await this.patchMetadata(
        {
          _id: attachmentObjectId(existing.id),
          mutationState: existing.mutationState,
        },
        {
          mutationState,
          attemptCount:
            mutationState === 'pending' ? Number(existing.attemptCount ?? 0) + 1 : Number(existing.attemptCount ?? 0),
          lastAttemptAt: new Date().toISOString(),
          ...(lastSafeErrorCode
            ? { lastSafeErrorCode }
            : mutationState === 'applied'
              ? { lastSafeErrorCode: undefined }
              : {}),
        }
      );
      return Boolean(updated);
    }

    public async hasCleanupClaim(oid: string, fileId: string): Promise<boolean> {
      const normalizedFileId = normalizeAttachmentStagingFileId(fileId);
      if (!String(oid ?? '').trim() || !normalizedFileId) return false;
      return Boolean(
        await this.readMetadata({
          mutationFileId: normalizedFileId,
          isJournal: true,
          mutationState: { $in: ['cleanup-pending', 'cleanup-checking', 'cleanup-removing', 'cleaned'] },
        })
      );
    }

    public async claimExpiredStagingCleanup(before: string, limit = 100): Promise<AttachmentStagingCleanupClaim[]> {
      const beforeDate = new Date(before);
      if (Number.isNaN(beforeDate.getTime())) return [];
      const boundedLimit = Number.isSafeInteger(limit) ? Math.min(1000, Math.max(1, limit)) : 100;
      const beforeIso = beforeDate.toISOString();
      const rows = await this.metadataRows(
        { isJournal: true, mutationState: 'cancelled', updatedAt: { $lt: beforeIso } },
        { updatedAt: 1 },
        boundedLimit
      );
      const claims: AttachmentStagingCleanupClaim[] = [];
      for (const row of rows) {
        const oid = String(row.oid ?? '').trim();
        const attachmentId = String(row.attachmentId ?? '').trim();
        const fileId = normalizeAttachmentStagingFileId(row.mutationFileId);
        const generation = String(row.generation ?? '').trim();
        if (!row.id || !oid || !attachmentId || !fileId || !generation) continue;
        const token = randomUUID();
        const claimed = await this.patchMetadata(
          {
            _id: attachmentObjectId(row.id),
            mutationState: 'cancelled',
            updatedAt: { $lt: beforeIso },
          },
          {
            mutationState: 'cleanup-pending',
            coordinationToken: token,
            coordinationLeaseExpiresAt: this.coordinationLeaseExpiresAt(),
            lastAttemptAt: new Date().toISOString(),
            lastSafeErrorCode: undefined,
          }
        );
        if (claimed)
          claims.push({
            oid,
            attachmentId,
            fileId,
            generation,
            token,
            phase: 'checking',
            actorId: row.stagingActorId,
            brandId: row.stagingBrandId,
          });
      }
      const staleRows = await this.metadataRows(
        {
          isJournal: true,
          mutationState: { $in: ['cleanup-pending', 'cleanup-checking', 'cleanup-removing'] },
          coordinationLeaseExpiresAt: { $lt: new Date().toISOString() },
        },
        { coordinationLeaseExpiresAt: 1 },
        boundedLimit
      );
      for (const row of staleRows) {
        if (claims.length >= boundedLimit) break;
        const oid = String(row.oid ?? '').trim();
        const attachmentId = String(row.attachmentId ?? '').trim();
        const fileId = normalizeAttachmentStagingFileId(row.mutationFileId);
        const generation = String(row.generation ?? '').trim();
        const previousToken = String(row.coordinationToken ?? '').trim();
        const previousLease = row.coordinationLeaseExpiresAt
          ? new Date(row.coordinationLeaseExpiresAt).toISOString()
          : undefined;
        if (!row.id || !oid || !attachmentId || !fileId || !generation || !previousToken || !previousLease) continue;
        const token = randomUUID();
        const phase = row.mutationState === 'cleanup-removing' ? 'removing' : 'checking';
        const reclaimed = await this.patchMetadata(
          {
            _id: attachmentObjectId(row.id),
            mutationState: row.mutationState,
            coordinationToken: previousToken,
            coordinationLeaseExpiresAt: previousLease,
          },
          {
            mutationState: phase === 'removing' ? 'cleanup-removing' : 'cleanup-pending',
            coordinationToken: token,
            coordinationLeaseExpiresAt: this.coordinationLeaseExpiresAt(),
            lastAttemptAt: new Date().toISOString(),
          }
        );
        if (reclaimed)
          claims.push({
            oid,
            attachmentId,
            fileId,
            generation,
            token,
            phase,
            actorId: row.stagingActorId,
            brandId: row.stagingBrandId,
          });
      }
      return claims;
    }

    public async beginStagingCleanup(claim: AttachmentStagingCleanupClaim): Promise<boolean> {
      const normalized = this.normalizeCleanupClaim(claim);
      if (!normalized) return false;
      if (
        !(await this.acquireStagingCoordinator(
          normalized.oid,
          normalized.fileId,
          normalized.attachmentId,
          normalized.generation,
          normalized.token,
          'staging-cleanup'
        ))
      ) {
        return false;
      }
      const updated = await this.patchMetadata(
        {
          ...this.cleanupClaimCriteria(normalized),
          isJournal: true,
          mutationState: 'cleanup-pending',
        },
        {
          mutationState: 'cleanup-checking',
          coordinationLeaseExpiresAt: this.coordinationLeaseExpiresAt(),
          lastAttemptAt: new Date().toISOString(),
        }
      );
      if (updated) return true;
      const alreadyBegun = await this.readMetadata({
        ...this.cleanupClaimCriteria(normalized),
        isJournal: true,
        mutationState: { $in: ['cleanup-checking', 'cleanup-removing'] },
      });
      if (alreadyBegun) return true;
      await this.releaseStagingCoordinator(
        normalized.fileId,
        normalized.attachmentId,
        normalized.generation,
        normalized.token,
        'staging-cleanup'
      );
      return false;
    }

    public async authorizeStagingCleanup(claim: AttachmentStagingCleanupClaim): Promise<boolean> {
      const normalized = this.normalizeCleanupClaim(claim);
      if (
        !normalized ||
        !(await this.acquireStagingCoordinator(
          normalized.oid,
          normalized.fileId,
          normalized.attachmentId,
          normalized.generation,
          normalized.token,
          'staging-cleanup'
        ))
      ) {
        return false;
      }
      const updated = await this.patchMetadata(
        {
          ...this.cleanupClaimCriteria(normalized),
          isJournal: true,
          mutationState: 'cleanup-checking',
        },
        {
          mutationState: 'cleanup-removing',
          coordinationLeaseExpiresAt: this.coordinationLeaseExpiresAt(),
          lastAttemptAt: new Date().toISOString(),
        }
      );
      if (updated) return true;
      return Boolean(
        await this.readMetadata({
          ...this.cleanupClaimCriteria(normalized),
          isJournal: true,
          mutationState: 'cleanup-removing',
        })
      );
    }

    public async releaseStagingCleanup(claim: AttachmentStagingCleanupClaim, code: string): Promise<boolean> {
      const normalized = this.normalizeCleanupClaim(claim);
      if (!normalized) return false;
      const safeCode = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(code) ? code : 'attachment-cleanup-failed';
      const updated = await this.patchMetadata(
        {
          ...this.cleanupClaimCriteria(normalized),
          isJournal: true,
          mutationState: { $in: ['cleanup-pending', 'cleanup-checking'] },
        },
        {
          mutationState: 'cancelled',
          coordinationLeaseExpiresAt: undefined,
          lastAttemptAt: new Date().toISOString(),
          lastSafeErrorCode: safeCode,
        }
      );
      const claimReleased =
        Boolean(updated) ||
        Boolean(
          await this.readMetadata({
            ...this.cleanupClaimCriteria(normalized),
            isJournal: true,
            mutationState: 'cancelled',
          })
        );
      if (!claimReleased) return false;
      return this.releaseStagingCoordinator(
        normalized.fileId,
        normalized.attachmentId,
        normalized.generation,
        normalized.token,
        'staging-cleanup'
      );
    }

    public async completeStagingCleanup(claim: AttachmentStagingCleanupClaim): Promise<boolean> {
      const normalized = this.normalizeCleanupClaim(claim);
      if (!normalized) return false;
      const completed = await this.patchMetadata(
        {
          ...this.cleanupClaimCriteria(normalized),
          isJournal: true,
          mutationState: 'cleanup-removing',
        },
        {
          mutationState: 'cleaned',
          coordinationLeaseExpiresAt: undefined,
          lastAttemptAt: new Date().toISOString(),
          lastSafeErrorCode: 'attachment-cleanup-completed',
        }
      );
      const claimCompleted =
        Boolean(completed) ||
        Boolean(
          await this.readMetadata({
            ...this.cleanupClaimCriteria(normalized),
            isJournal: true,
            mutationState: 'cleaned',
          })
        );
      if (!claimCompleted) return false;
      return this.releaseStagingCoordinator(
        normalized.fileId,
        normalized.attachmentId,
        normalized.generation,
        normalized.token,
        'staging-cleanup'
      );
    }

    public async recoverStagingCleanup(
      claim: AttachmentStagingCleanupClaim,
      stagedObjectExists: boolean
    ): Promise<'completed' | 'retained' | 'lost'> {
      const normalized = this.normalizeCleanupClaim(claim);
      if (
        !normalized ||
        !(await this.acquireStagingCoordinator(
          normalized.oid,
          normalized.fileId,
          normalized.attachmentId,
          normalized.generation,
          normalized.token,
          'staging-cleanup'
        ))
      ) {
        return 'lost';
      }
      if (!stagedObjectExists) {
        return (await this.completeStagingCleanup(normalized)) ? 'completed' : 'lost';
      }
      // Presence is ambiguous after a crash: it may be the old object or a
      // newly uploaded object using the same key. Never delete or release the
      // global identity in that state. The bounded lease allows another
      // worker to reconcile it later, while hasCleanupClaim keeps preparation
      // fail-closed until absence is observed.
      const retained = await this.patchMetadata(
        {
          ...this.cleanupClaimCriteria(normalized),
          isJournal: true,
          mutationState: 'cleanup-removing',
        },
        {
          coordinationLeaseExpiresAt: this.coordinationLeaseExpiresAt(),
          lastAttemptAt: new Date().toISOString(),
          lastSafeErrorCode: 'attachment-cleanup-removal-unconfirmed',
        }
      );
      return retained ? 'retained' : 'lost';
    }

    private journalFileId(attachmentId: string, generation: string, mutationFileId: string): string {
      const identity = `${attachmentId}\u0000${generation}\u0000${mutationFileId}`;
      const suffix = createHash('sha256').update(identity).digest('hex').slice(0, 32);
      return `journal-${attachmentId}-${generation}-${suffix}`;
    }

    public async markDeleted(row: AttachmentMetadataInput): Promise<void> {
      await this.upsert({
        ...row,
        isJournal: false,
        operation: 'delete',
        mutationState: 'applied',
        lastAttemptAt: new Date().toISOString(),
      });
    }

    public async findOneByStorageKey(storageKey: string): Promise<AttachmentMetadataAttributes | undefined> {
      const normalizedStorageKey = String(storageKey ?? '').trim();
      if (!normalizedStorageKey) {
        return undefined;
      }
      return (await this.readMetadata({ storageKey: normalizedStorageKey })) ?? undefined;
    }

    public async deleteByStorageKey(storageKey: string): Promise<void> {
      const normalizedStorageKey = String(storageKey ?? '').trim();
      if (!normalizedStorageKey) {
        return;
      }
      await this.documents.delete('attachmentmetadata', { storageKey: normalizedStorageKey }, false);
    }

    public async recordAccess(event: AttachmentAccessEvent): Promise<void> {
      try {
        const normalizedEvent = normalizeAccessEvent(event);
        if (!normalizedEvent.oid || !normalizedEvent.action) {
          return;
        }

        if (normalizedEvent.storageKey && normalizedEvent.action !== 'list') {
          const existing = (await this.readMetadata({
            storageKey: normalizedEvent.storageKey,
          })) as AttachmentMetadataAttributes | null;
          if (existing?.id) {
            const currentCount = Number(existing.accessCount ?? 0);
            const nextCount = this.shouldIncrementAccessCount(normalizedEvent.action) ? currentCount + 1 : currentCount;
            await this.patchMetadata(
              { _id: attachmentObjectId(existing.id) },
              {
                lastAccessedAt: normalizedEvent.accessedAt,
                lastAccessedBy: normalizedEvent.accessedBy,
                accessCount: nextCount,
              }
            );
          }
        }

        await this.appendAccessAudit(normalizedEvent as AttachmentAccessAuditAttributes);
        try {
          if (this.audit.emitAccessEvent) {
            const followup = this.audit
              .emitAccessEvent({ ...normalizedEvent, brandId: optionalString(event.brandId) })
              .then(
                () => undefined,
                () => {
                  this.audit.log.error(`${this.logHeader} SIEM attachment audit emit failed`);
                }
              );
            await (this.audit.retainFollowup ? this.audit.retainFollowup(followup) : followup);
          }
        } catch {
          this.audit.log.error(`${this.logHeader} SIEM attachment audit emit failed`);
        }
      } catch (err) {
        this.audit.log.error(`${this.logHeader} recordAccess() failed`);
        throw err;
      }
    }

    private async acquireStagingCoordinator(
      oid: string,
      fileId: string,
      attachmentId: string,
      generation: string,
      token: string,
      ownerState: 'staging-preparing' | 'staging-cleanup'
    ): Promise<boolean> {
      const identity = this.stagingCoordinatorIdentity(fileId);
      const coordinator = await this.ensureStagingCoordinator(fileId, identity);
      if (
        coordinator.mutationState === ownerState &&
        coordinator.coordinationToken === token &&
        coordinator.attachmentId === attachmentId &&
        coordinator.generation === generation
      ) {
        return this.renewStagingCoordinator(coordinator, token, ownerState);
      }
      const reclaiming = coordinator.mutationState !== 'staging-available';
      if (reclaiming && !this.coordinationLeaseExpired(coordinator.coordinationLeaseExpiresAt)) return false;
      const updated = await this.patchMetadata(
        {
          _id: attachmentObjectId(coordinator.id),
          oid: STAGING_COORDINATOR_OID,
          fileId: identity.fileId,
          storageKey: identity.storageKey,
          mutationFileId: fileId,
          isJournal: true,
          mutationState: coordinator.mutationState,
          ...(reclaiming
            ? {
                coordinationToken: coordinator.coordinationToken,
                coordinationLeaseExpiresAt: coordinator.coordinationLeaseExpiresAt,
              }
            : {}),
        },
        {
          mutationState: ownerState,
          attachmentId,
          generation,
          coordinationToken: token,
          coordinationLeaseExpiresAt: this.coordinationLeaseExpiresAt(),
          lastAttemptAt: new Date().toISOString(),
        }
      );
      if (updated) return true;
      const raced = (await this.readMetadata({
        storageKey: identity.storageKey,
      })) as AttachmentMetadataAttributes | null;
      return Boolean(
        this.isExpectedStagingCoordinator(raced, fileId, identity) &&
        raced?.mutationState === ownerState &&
        raced.coordinationToken === token &&
        raced.attachmentId === attachmentId &&
        raced.generation === generation
      );
    }

    private async ensureStagingCoordinator(
      fileId: string,
      identity: { fileId: string; storageKey: string }
    ): Promise<AttachmentMetadataAttributes> {
      let coordinator = (await this.readMetadata({
        storageKey: identity.storageKey,
      })) as AttachmentMetadataAttributes | null;
      if (!coordinator) {
        try {
          coordinator = (await this.insertMetadata({
            oid: STAGING_COORDINATOR_OID,
            fileId: identity.fileId,
            storageKey: identity.storageKey,
            mutationFileId: fileId,
            isJournal: true,
            mutationState: 'staging-available',
          })) as AttachmentMetadataAttributes;
        } catch (error) {
          if (!this.isUniqueConstraintError(error)) throw error;
          coordinator = (await this.readMetadata({
            storageKey: identity.storageKey,
          })) as AttachmentMetadataAttributes | null;
        }
      }
      if (!coordinator || !this.isExpectedStagingCoordinator(coordinator, fileId, identity)) {
        throw new Error('Attachment staging coordinator is unavailable or malformed.');
      }
      return coordinator;
    }

    private async releaseStagingCoordinator(
      fileId: string,
      attachmentId: string,
      generation: string,
      token: string,
      ownerState: 'staging-preparing' | 'staging-cleanup'
    ): Promise<boolean> {
      const identity = this.stagingCoordinatorIdentity(fileId);
      const coordinator = (await this.readMetadata({
        storageKey: identity.storageKey,
      })) as AttachmentMetadataAttributes | null;
      if (!coordinator || !this.isExpectedStagingCoordinator(coordinator, fileId, identity)) return false;
      const leaseExpiresAt = coordinator.coordinationLeaseExpiresAt;
      if (
        coordinator.mutationState !== ownerState ||
        coordinator.coordinationToken !== token ||
        coordinator.attachmentId !== attachmentId ||
        coordinator.generation !== generation ||
        !leaseExpiresAt ||
        this.coordinationLeaseExpired(leaseExpiresAt)
      ) {
        return false;
      }
      const released = await this.patchMetadata(
        {
          _id: attachmentObjectId(coordinator.id),
          oid: STAGING_COORDINATOR_OID,
          fileId: identity.fileId,
          storageKey: identity.storageKey,
          mutationFileId: fileId,
          isJournal: true,
          mutationState: ownerState,
          coordinationToken: token,
          coordinationLeaseExpiresAt: leaseExpiresAt,
          attachmentId,
          generation,
        },
        {
          mutationState: 'staging-available',
          coordinationToken: undefined,
          coordinationLeaseExpiresAt: undefined,
          lastAttemptAt: new Date().toISOString(),
        }
      );
      return Boolean(released);
    }

    private stagingCoordinatorIdentity(fileId: string): { fileId: string; storageKey: string } {
      const digest = createHash('sha256').update(fileId).digest('hex');
      return {
        fileId: `staging-coordinator-${digest}`,
        storageKey: `journal/staging-coordinator/${digest}`,
      };
    }

    private isExpectedStagingCoordinator(
      row: AttachmentMetadataAttributes | null,
      fileId: string,
      identity: { fileId: string; storageKey: string }
    ): boolean {
      return Boolean(
        row?.id &&
        row.oid === STAGING_COORDINATOR_OID &&
        row.fileId === identity.fileId &&
        row.storageKey === identity.storageKey &&
        row.mutationFileId === fileId &&
        row.isJournal === true &&
        (row.mutationState === 'staging-available' ||
          row.mutationState === 'staging-preparing' ||
          row.mutationState === 'staging-cleanup')
      );
    }

    private coordinationLeaseExpiresAt(): string {
      return new Date(Date.now() + STAGING_COORDINATOR_LEASE_MS).toISOString();
    }

    private coordinationLeaseExpired(value: unknown): boolean {
      const expiresAt = new Date(value as string | number | Date).getTime();
      return !Number.isFinite(expiresAt) || expiresAt <= Date.now();
    }

    private async renewStagingCoordinator(
      coordinator: AttachmentMetadataAttributes,
      token: string,
      ownerState: 'staging-preparing' | 'staging-cleanup'
    ): Promise<boolean> {
      const currentExpiry = new Date(coordinator.coordinationLeaseExpiresAt as string | number | Date).getTime();
      if (Number.isFinite(currentExpiry) && currentExpiry > Date.now() + 60_000) return true;
      return Boolean(
        await this.patchMetadata(
          {
            _id: attachmentObjectId(coordinator.id),
            mutationState: ownerState,
            coordinationToken: token,
            coordinationLeaseExpiresAt: coordinator.coordinationLeaseExpiresAt,
          },
          {
            coordinationLeaseExpiresAt: this.coordinationLeaseExpiresAt(),
            lastAttemptAt: new Date().toISOString(),
          }
        )
      );
    }

    private isUniqueConstraintError(error: unknown): boolean {
      const details = error as { code?: unknown; raw?: { code?: unknown }; cause?: { code?: unknown } } | null;
      return (
        details?.code === 11000 ||
        details?.code === 'E_UNIQUE' ||
        details?.raw?.code === 11000 ||
        details?.cause?.code === 11000
      );
    }

    private normalizeCleanupClaim(claim: AttachmentStagingCleanupClaim): AttachmentStagingCleanupClaim | undefined {
      const oid = String(claim?.oid ?? '').trim();
      const attachmentId = optionalIdentifier(claim?.attachmentId);
      const fileId = normalizeAttachmentStagingFileId(claim?.fileId);
      const generation = optionalIdentifier(claim?.generation);
      const token = optionalIdentifier(claim?.token);
      if (!oid || !attachmentId || !fileId || !generation || !token) return undefined;
      return { oid, attachmentId, fileId, generation, token, phase: claim.phase };
    }

    private cleanupClaimCriteria(claim: AttachmentStagingCleanupClaim): Record<string, unknown> {
      return {
        oid: claim.oid,
        attachmentId: claim.attachmentId,
        generation: claim.generation,
        mutationFileId: claim.fileId,
        coordinationToken: claim.token,
      };
    }

    private shouldIncrementAccessCount(action: string): boolean {
      return action === 'download' || action === 'access';
    }
  }
}
