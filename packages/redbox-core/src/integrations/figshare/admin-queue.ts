import type { FigshareAdminInput } from './worker-input.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { FigshareSyncModel } from '../../model/storage/FigshareSyncModel.js';
import { FigshareAdminError, type FigshareAdminPrincipal } from '../../services/figshare-v2/admin-decision.js';
import type { createFigshareInspection } from './admin-inspection.js';
import {
  queueInput,
  queueSchema,
  waitingReason,
  type QueueInput,
  type QueuePage,
  type QueueRow,
} from '../../services/figshare-v2/admin-panel.js';
import type { createFigshareRecord } from './admin-record.js';
import type { BrandingModel } from '../../model/storage/BrandingModel.js';
import type { RecordModel, UserModel } from '../../services/figshare-v2/types.js';
interface QueueRead {
  brand: BrandingModel;
  user: UserModel;
  after: string;
  filters: QueueInput;
  exactOnly?: boolean;
  configurationError?: boolean;
}

interface QueueCandidate {
  record: RecordModel;
  state: FigshareSyncModel | null;
  scanBoundary?: true;
}

class QueueBoundaryUnavailable extends FigshareAdminError {
  constructor() {
    super('service_unavailable');
  }
}

const publicationWaits = ['manual_publication', 'review', 'curation', 'publication_confirmation'];

export function createFigshareQueue(
  dependencies: FigshareAdminInput,
  inspection: ReturnType<typeof createFigshareInspection>,
  record: ReturnType<typeof createFigshareRecord>
) {
  const { configurationUnavailable, queueSummary } = inspection;
  const { hasFigshareBrandAdmin, requireFigshareAdmin } = record;
  async function queueRecordAllowed({ brand, user }: QueueRead, record: RecordModel) {
    const roles = user.roles.map(role => Object.assign({} as Record<string, unknown>, role));
    return (
      (await Promise.resolve(dependencies.records.hasViewAccess(brand, user, roles, record))) &&
      (await Promise.resolve(dependencies.records.hasEditAccess(brand, user, roles, record)))
    );
  }

  async function* queueRecords(request: QueueRead): AsyncGenerator<QueueCandidate> {
    const storage = dependencies.records.getFigshareIntentStorage();
    if (!storage.scanFigshareRecords) throw new FigshareAdminError('service_unavailable');
    let after = request.after;
    let scanned = 0;
    const accessible: string[] = [];
    for (;;) {
      const page = await storage.scanFigshareRecords(after, 100, request.brand.id);
      for (const row of page) {
        if (!row.redboxOid || Buffer.compare(Buffer.from(row.redboxOid), Buffer.from(after)) <= 0)
          throw new FigshareAdminError('service_unavailable');
        after = row.redboxOid;
        if (row.metaMetadata.brandId !== request.brand.id || !(await queueRecordAllowed(request, row))) continue;
        accessible.push(after);
        const state = await dependencies.store().get(after);
        if (
          state ||
          request.filters.query === after ||
          (row.figshareSyncIntent?.pending && row.figshareSyncIntent.readiness === 'ready')
        )
          yield { record: row, state };
      }
      scanned += page.length;
      if (page.length < 100) return;
      if (scanned >= 500 && accessible.length) {
        for (const oid of accessible.reverse()) {
          const row = await dependencies.records.getMeta(oid);
          if (!row || row.metaMetadata.brandId !== request.brand.id || !(await queueRecordAllowed(request, row)))
            continue;
          yield { record: row, state: null, scanBoundary: true };
        }
        throw new QueueBoundaryUnavailable();
      }
    }
  }

  const needsRepair = (status: string) => ['repair_required', 'failed', 'configuration_error'].includes(status);
  const position = z.strictObject({
    version: z.literal(1),
    // oxlint-disable-next-line no-control-regex -- same OID bounds as the record routes
    oid: z
      .string()
      .min(1)
      .max(256)
      .regex(/^(?!.*[\s/\\])[\x20-\x7e\u00a0-\uffff]+$/),
    digest: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  });

  // The digest detects mismatched filters and scope across nodes. A position is
  // only a lower bound on OIDs, never an authority to read any record.
  function cursors({ user, brandId }: FigshareAdminPrincipal, { cursor, ...filters }: QueueInput) {
    const scope = [brandId, user.id, user.username, user.roles.map(role => role.id).sort(), filters];
    function write(oid: string) {
      const digest = createHash('sha256')
        .update(JSON.stringify([1, scope, oid]))
        .digest('base64url');
      return Buffer.from(JSON.stringify({ version: 1, oid, digest })).toString('base64url');
    }
    function read(): string {
      if (!cursor) return '';
      try {
        const { oid } = position.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString()));
        if (write(oid) === cursor) return oid;
      } catch {
        /* Give all malformed or mismatched positions the same response. */
      }
      throw new FigshareAdminError('invalid_input');
    }
    return { read, write };
  }

  function project(summary: ReturnType<typeof queueSummary>, state: FigshareSyncModel | null): QueueRow {
    const { blocked, queued, duplicate, ...row } = summary;
    const waiting = waitingReason.safeParse(state?.waitingReason).data;
    const publication = state?.publish && state.publish.outcome !== 'observed';
    const publicationWait = row.status === 'waiting' && waiting && publicationWaits.includes(waiting);
    const files = state?.receipts.filter(
      receipt => receipt.articleId === row.articleId && !['available', 'removed'].includes(receipt.state)
    );
    const binding =
      duplicate ||
      (!row.articleId && (state?.create || waiting === 'duplicate_binding' || waiting === 'uncertain_legacy_create'));
    const operation = binding
      ? 'binding'
      : state?.pendingMetadata
        ? 'metadata'
        : publication || publicationWait
          ? 'publication'
          : files?.length || waiting === 'uploads'
            ? 'files'
            : null;
    function errorCategory(): QueueRow['errorCategory'] {
      if (row.status === 'configuration_error') return 'configuration';
      if (row.status === 'repair_required') return 'repair';
      if (queued) return null;
      const category = state?.error?.category;
      if (category === 'http:401' || category === 'http:403') return 'permissions';
      if (category === 'configuration_or_operation') return 'configuration';
      return /^http:(?:transport|[0-9]{3})$/.test(category ?? '') ? 'provider' : null;
    }
    function blockingReason(): QueueRow['blockingReason'] {
      if (duplicate) return 'duplicate_binding';
      if (blocked) return blocked;
      if (binding) return state?.create ? 'unresolved_create' : (waiting ?? null);
      if (state?.pendingMetadata) return 'pending_metadata';
      // A curation lock can outlast a rejected request and prevents confirming its return.
      if (publicationWait && waiting === 'curation') return waiting;
      if (state?.publish?.outcome === 'rejected') return 'rejected';
      if (publicationWait && waiting) return waiting;
      if (publication) return 'uncertain_publication';
      if (queued) return 'source_pending';
      if (!state) return 'no_row';
      if (files?.some(file => file.state === 'deleting')) return 'pending_file_delete';
      if (
        files?.some(
          file =>
            file.kind === 'hosted' &&
            (file.state === 'initialising' ||
              (file.state === 'uploading' && !(row.status === 'queued' && file.resumeApproved === true)))
        )
      )
        return 'interrupted_upload';
      if (
        waiting &&
        (!row.articleId || waiting !== 'duplicate_binding') &&
        ['waiting', 'repair_required'].includes(row.status)
      )
        return waiting;
      return row.status === 'failed' || row.status === 'repair_required' ? row.status : null;
    }
    return { ...row, operation, errorCategory: errorCategory(), blockingReason: blockingReason() };
  }

  const searchText = (text: string) => text.normalize('NFC').toLowerCase().normalize('NFC');

  function matches(row: QueueRow, filters: QueueInput) {
    const { query, status, operation, publication, errorCategory } = filters;
    if (row.status === 'no_row' && query !== row.oid) return false;
    // A redacted title or stale binding cannot confirm a match.
    if (
      query &&
      query !== row.oid &&
      query !== row.articleId &&
      !(row.title && searchText(row.title).includes(searchText(query)))
    )
      return false;
    return (
      (!status || (status === 'needs_repair' ? needsRepair(row.status) : row.status === status)) &&
      (!operation || row.operation === operation) &&
      (!publication || row.publication === publication) &&
      (!errorCategory || row.errorCategory === errorCategory)
    );
  }

  // Direct service consumers may pass a terminal nextCursor back unchanged.
  // The HTTP contract still accepts only strings and rejects explicit null.
  const serviceInput = queueInput.extend({ cursor: queueInput.shape.cursor.nullable() });

  async function listFigshareQueue(principal: FigshareAdminPrincipal, input: unknown): Promise<QueuePage> {
    try {
      return await readQueuePage(principal, input);
    } catch (error) {
      if (!(error instanceof QueueBoundaryUnavailable)) throw error;
      // The entire scanned range lost access. Discard stale matches and retry
      // once from the original cursor under the current permissions.
      return readQueuePage(principal, input);
    }
  }

  async function readQueuePage(principal: FigshareAdminPrincipal, input: unknown): Promise<QueuePage> {
    const parsed = serviceInput.safeParse(input);
    if (!parsed.success) throw new FigshareAdminError('invalid_input');
    const { brandId } = principal;
    const user = requireFigshareAdmin(principal.user);
    const brand = dependencies.brandById(brandId);
    if (!brandId || brand?.id !== brandId || !hasFigshareBrandAdmin(user, brand))
      throw new FigshareAdminError('forbidden_role');
    if (parsed.data.cursor === null) return { rows: [], nextCursor: null, partial: true };
    const filters = { ...parsed.data, cursor: parsed.data.cursor };
    const limit = Number(filters.limit ?? 25);
    const cursor = cursors(principal, filters);
    const config = dependencies.configuration(
      { metaMetadata: { brandId } },
      { requireToken: false, includeDisabled: true }
    );
    const request: QueueRead = {
      brand,
      user,
      after: cursor.read(),
      filters,
      configurationError: configurationUnavailable(config),
    };
    const candidates = queueRecords(request);
    // A split-store scan may stop at a verified editable key before finding
    // another match. Such a page is partial and cannot supply exact totals.
    const rows: QueueRow[] = [];
    let last = request.after;
    for await (const { record, state, scanBoundary } of candidates) {
      const oid = record.redboxOid;
      // Never issue a position the next request would reject.
      if (!position.shape.oid.safeParse(oid).success) continue;
      if (!scanBoundary && Buffer.compare(Buffer.from(oid), Buffer.from(last)) <= 0)
        throw new FigshareAdminError('service_unavailable');
      if (!scanBoundary) last = oid;
      if (record.metaMetadata?.brandId !== brandId || (state && (state.oid !== oid || state.brandId !== brandId)))
        continue;
      const allowed = await queueRecordAllowed(request, record);
      if (scanBoundary) {
        // The reverse lookup can pass previously returned rows whose grants
        // disappeared. Remove those rows before issuing the earlier cursor.
        while (rows.length && Buffer.compare(Buffer.from(rows.at(-1)!.oid), Buffer.from(oid)) > 0) rows.pop();
        if (!allowed) {
          if (rows.at(-1)?.oid === oid) rows.pop();
          continue;
        }
        return queueSchema.parse({ rows, nextCursor: cursor.write(oid), partial: true });
      }
      if (!allowed) continue;
      if (state && (!Number.isSafeInteger(state.revision) || state.revision < 0)) continue;
      const row = project(queueSummary({ record, state, config }), state);
      if (!matches(row, filters)) continue;
      if (rows.length === limit)
        return queueSchema.parse({
          rows,
          nextCursor: cursor.write(rows[limit - 1].oid),
          partial: true,
        });
      rows.push(row);
    }

    // Only an exhaustive, untruncated first read can supply exact totals.
    const complete = !filters.cursor;
    return queueSchema.parse({
      rows,
      nextCursor: null,
      partial: !complete,
      ...(complete ? { total: rows.length } : {}),
      ...(complete && !filters.status
        ? {
            counts: {
              all: rows.length,
              needsRepair: rows.filter(row => needsRepair(row.status)).length,
              waiting: rows.filter(row => row.status === 'waiting').length,
              synced: rows.filter(row => row.status === 'synced').length,
            },
          }
        : {}),
    });
  }

  return { listFigshareQueue };
}
