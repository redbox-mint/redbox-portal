import { randomBytes } from 'node:crypto';
import type { EmailAdminActor, EmailAdminConsistency, ILogger } from '@researchdatabox/sails-ng-common';
import {
  EmailWriteConflict,
  type EmailStore,
  type EmailTemplateAttributes,
  type EmailHistoryRow,
  type EmailLifecycleHead,
} from '../persistence/email/EmailStore.js';
import type { EmailNotificationConfig } from '../config/emailnotification.config.js';
import { recordServiceChronicle } from '../utilities/serviceChronicle.js';
import {
  EmailTemplateError,
  EmailTemplateConflictError,
  type EmailTemplateErrorCode,
  type EmailTemplateDiagnostic,
  type EmailTemplateContent,
  type ResolvedEmailTemplate,
  type EmailTemplateVersion,
  validateEmailTemplate,
  safeEmailTemplateError,
  emailTemplateDefinition,
  readEmailTemplateDefault,
  emailAdminSetting,
  emailDefaultHash,
} from './EmailTemplatePolicy.js';
export interface EmailTemplateInput {
  config: EmailNotificationConfig;
  log: ILogger;
  store(): EmailStore;
  brandExists(id: string): boolean;
}
export class EmailTemplates {
  constructor(protected readonly input: EmailTemplateInput) {}
  protected get store() {
    return this.input.store();
  }
  protected updateChronicle(
    info: Record<string, unknown>,
    errors: unknown[] = [],
    level: 'debug' | 'info' | 'warn' = 'debug'
  ) {
    recordServiceChronicle(this.input.log, info, errors, level);
  }
  protected async validateBrand(brandId: string): Promise<void> {
    if (typeof brandId !== 'string' || !brandId.trim()) {
      throw new EmailTemplateError('UNKNOWN_BRAND', 'An explicit, non-empty brand ID is required.');
    }
    const brand = this.input.brandExists(brandId);
    if (!brand) throw new EmailTemplateError('UNKNOWN_BRAND', `Unknown email template brand '${brandId}'.`);
  }

  protected async persist<T>(operation: () => PromiseLike<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof EmailTemplateError) throw error;
      const failure = safeEmailTemplateError('PERSISTENCE', 'Email template storage operation failed.', error);
      // Record the same safe instance callers propagate, so chronicles de-duplicate it.
      this.updateChronicle({ emailTemplateStorageOutcome: 'failed' }, [failure]);
      throw failure;
    }
  }

  protected validateStored(row: EmailTemplateAttributes, brandId: string, templateId: string): EmailTemplateAttributes {
    validateEmailTemplate(this.input.config, row);
    if (
      row.brandId !== brandId ||
      row.templateId !== templateId ||
      row.uid !== JSON.stringify([brandId, templateId]) ||
      !Number.isSafeInteger(row.revision) ||
      row.revision < 1
    ) {
      throw new EmailTemplateError(
        'INVALID_TEMPLATE',
        `Invalid stored email template identity/revision for '${templateId}'.`
      );
    }
    return row;
  }

  public async get(brandId: string, templateId: string): Promise<EmailTemplateAttributes | null> {
    await this.validateBrand(brandId);
    emailTemplateDefinition(this.input.config, templateId);
    const row = await this.persist(() => this.store.live.find({ brandId, templateId }));
    return row ? this.validateStored(row, brandId, templateId) : null;
  }

  public async list(brandId: string): Promise<EmailTemplateAttributes[]> {
    await this.validateBrand(brandId);
    const rows = (await this.persist(() => this.store.live.list({ brandId }))) as EmailTemplateAttributes[];
    return rows.map(row => {
      emailTemplateDefinition(this.input.config, row.templateId);
      return this.validateStored(row, brandId, row.templateId);
    });
  }

  /** Audit raw rows without list() aborting on the first invalid override. No content is returned. */
  public async reportInvalidOverrides(brandId: string): Promise<
    Array<{
      brandId: string;
      templateId: string;
      id: string;
      revision: number;
      code: EmailTemplateErrorCode;
      message: string;
      diagnostic?: EmailTemplateDiagnostic;
    }>
  > {
    await this.validateBrand(brandId);
    const rows = (await this.persist(() => this.store.live.list({ brandId }))) as EmailTemplateAttributes[];
    const failures = [];
    for (const row of rows) {
      try {
        emailTemplateDefinition(this.input.config, row.templateId);
        this.validateStored(row, brandId, row.templateId);
      } catch (error) {
        if (!(error instanceof EmailTemplateError)) throw error;
        failures.push({
          brandId,
          templateId: row.templateId,
          id: row.id,
          revision: row.revision,
          code: error.code,
          message: error.message,
          diagnostic: error.diagnostic,
        });
      }
    }
    return failures;
  }

  public async getDefault(brandId: string, templateId: string): Promise<ResolvedEmailTemplate> {
    await this.validateBrand(brandId);
    return readEmailTemplateDefault(this.input.config, templateId);
  }

  public async resolve(templateId: string, brandId?: string): Promise<ResolvedEmailTemplate> {
    // No inferred default tenant: legacy calls can never read a DB override.
    if (brandId === undefined) return readEmailTemplateDefault(this.input.config, templateId);
    const row = await this.get(brandId, templateId);
    if (!row) return readEmailTemplateDefault(this.input.config, templateId);
    return {
      subject: row.subject,
      body: row.body,
      format: row.format,
      templateId,
      brandId,
      id: row.id,
      revision: row.revision,
      source: 'override',
    };
  }

  public async create(
    brandId: string,
    templateId: string,
    content: EmailTemplateContent,
    updatedBy?: string
  ): Promise<EmailTemplateAttributes> {
    return (await this.commitLive(brandId, templateId, content, null, { id: updatedBy ?? '', name: '' }))!;
  }

  public async update(
    brandId: string,
    templateId: string,
    content: EmailTemplateContent,
    expected: EmailTemplateVersion,
    updatedBy?: string
  ): Promise<EmailTemplateAttributes> {
    return (await this.commitLive(brandId, templateId, content, expected, { id: updatedBy ?? '', name: '' }))!;
  }

  /** expected=null creates; a version token updates. Never blindly overwrites. */
  public async upsert(
    brandId: string,
    templateId: string,
    content: EmailTemplateContent,
    expected: EmailTemplateVersion | null,
    updatedBy?: string
  ): Promise<EmailTemplateAttributes> {
    return expected === null
      ? this.create(brandId, templateId, content, updatedBy)
      : this.update(brandId, templateId, content, expected, updatedBy);
  }

  public async reset(
    brandId: string,
    templateId: string,
    expected: EmailTemplateVersion
  ): Promise<ResolvedEmailTemplate> {
    const suppliedDefault = await this.getDefault(brandId, templateId);
    await this.commitLive(brandId, templateId, null, expected, { id: '', name: '' });
    return suppliedDefault;
  }

  protected async latestHistory(brandId: string, templateId: string): Promise<EmailHistoryRow | null> {
    return this.persist(() => this.store.history.find({ brandId, templateId }, { version: -1 }));
  }

  protected async rawLive(brandId: string, templateId: string): Promise<EmailTemplateAttributes | null> {
    return (await this.persist(() => this.store.live.find({ brandId, templateId }))) ?? null;
  }

  protected token(row: EmailTemplateAttributes | null): EmailTemplateVersion | null {
    return row ? { id: String(row.id), revision: row.revision } : null;
  }

  protected transitionMatches(row: EmailTemplateAttributes | null, latest: EmailHistoryRow): boolean {
    return latest.event === 'reset'
      ? row === null
      : row !== null && String(row.id) === latest.liveId && row.revision === latest.version;
  }

  protected async conflict(brandId: string, templateId: string): Promise<never> {
    const row = await this.rawLive(brandId, templateId);
    const draft = await this.persist(() => this.store.drafts.find({ brandId, templateId }));
    const last = await this.latestHistory(brandId, templateId);
    const change = (value: { updatedBy?: unknown; updatedByName?: unknown; updatedAt?: unknown }) => ({
      updatedBy: typeof value.updatedBy === 'string' ? value.updatedBy : null,
      updatedByName: typeof value.updatedByName === 'string' ? value.updatedByName : null,
      updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : null,
    });
    throw new EmailTemplateConflictError(brandId, templateId, {
      live: row ? { token: this.token(row)!, ...change(row) } : null,
      draft: draft
        ? {
            draftRevision: draft.draftRevision,
            ...change({ updatedBy: draft.updatedBy, updatedByName: draft.updatedByName, updatedAt: draft.updatedAt }),
          }
        : null,
      latestVersion: await this.latestVersion(brandId, templateId),
      lastChange: last
        ? { updatedBy: last.actorId || null, updatedByName: last.actorDisplayName || null, updatedAt: last.createdAt }
        : null,
    });
  }

  protected sameToken(left: EmailTemplateVersion | null, right: EmailTemplateVersion | null): boolean {
    return left === null || right === null ? left === right : left.id === right.id && left.revision === right.revision;
  }

  /** Read-only callers never initialize heads. The unique index arbitrates legacy initialization. */
  protected async lifecycleHead(brandId: string, templateId: string): Promise<EmailLifecycleHead> {
    const scope = { brandId, templateId };
    const found = await this.persist(() => this.store.heads.find(scope));
    if (found) return found;
    const live = await this.rawLive(brandId, templateId);
    const latest = await this.latestHistory(brandId, templateId);
    const head = await this.deriveLifecycleHead(brandId, templateId, live, latest);
    await this.persist(async () => {
      try {
        await this.store.heads.insert(head);
      } catch (error) {
        if (!(error instanceof EmailWriteConflict)) throw error;
      }
    });
    return (await this.persist(() => this.store.heads.find(scope)))!;
  }

  protected async deriveLifecycleHead(
    brandId: string,
    templateId: string,
    live: EmailTemplateAttributes | null,
    latest: EmailHistoryRow | null
  ): Promise<EmailLifecycleHead> {
    const incomplete = latest && !this.transitionMatches(live, latest);
    const version = Math.max(live?.revision ?? 0, latest?.version ?? 0);
    // A headless failed create may follow a committed reset. Preserve that
    // default generation as well as legacy live rows that have no history.
    const resets =
      incomplete && !live
        ? await this.persist(() => this.store.history.list({ brandId, templateId, event: 'reset' }, { version: -1 }))
        : [];
    const committedVersion = incomplete
      ? (live?.revision ?? resets.find(row => row.version < latest.version)?.version ?? 0)
      : version;
    return {
      brandId,
      templateId,
      version,
      committedVersion,
      liveToken: this.token(live),
      reservation: incomplete ? latest.version : null,
    };
  }

  protected async latestVersion(brandId: string, templateId: string): Promise<number> {
    const head = await this.persist(() => this.store.heads.find({ brandId, templateId }));
    const latest = await this.latestHistory(brandId, templateId);
    const live = await this.rawLive(brandId, templateId);
    return Math.max(head?.version ?? 0, latest?.version ?? 0, live?.revision ?? 0);
  }

  protected async assertReservation(brandId: string, templateId: string, version: number): Promise<void> {
    const owned = await this.persist(() =>
      this.store.heads.find({ brandId, templateId, version, reservation: version })
    );
    if (!owned) return this.conflict(brandId, templateId);
  }

  protected async finishReservation(
    brandId: string,
    templateId: string,
    version: number,
    liveToken: EmailTemplateVersion | null,
    committedVersion = version
  ): Promise<void> {
    const finished = await this.persist(() =>
      this.store.heads.update(
        { brandId, templateId, version, reservation: version },
        { committedVersion, liveToken, reservation: null }
      )
    );
    if (!finished) return this.conflict(brandId, templateId);
  }

  /** Every writer reserves against an unpruned head before writing history or live. */
  protected async commitLive(
    brandId: string,
    templateId: string,
    content: EmailTemplateContent | null,
    expected: EmailTemplateVersion | null,
    actor: EmailAdminActor,
    draft?: { draftRevision: number; restoredFromVersion?: number | null }
  ): Promise<EmailTemplateAttributes | null> {
    const supplied = await this.getDefault(brandId, templateId);
    const criteria = expected === null ? null : this.versionCriteria(brandId, templateId, expected);
    const head = await this.lifecycleHead(brandId, templateId);
    const previous = await this.rawLive(brandId, templateId);
    if (
      expected === undefined ||
      head.reservation !== null ||
      !this.sameToken(head.liveToken, expected) ||
      !this.sameToken(this.token(previous), expected) ||
      (!content && !previous)
    )
      return this.conflict(brandId, templateId);
    if (content) validateEmailTemplate(this.input.config, content);
    const version = head.version + 1;
    if (!Number.isSafeInteger(version)) throw new EmailTemplateError('PERSISTENCE', 'Email version counter exhausted.');
    const reserved = await this.persist(() =>
      this.store.heads.update(
        { brandId, templateId, version: head.version, reservation: null },
        { version, reservation: version }
      )
    );
    if (!reserved) return this.conflict(brandId, templateId);

    const liveId = content ? (previous?.id ?? randomBytes(12).toString('hex')) : null;
    const now = new Date().toISOString();
    const history: EmailHistoryRow = {
      brandId,
      templateId,
      version,
      event: content ? (draft?.restoredFromVersion ? 'restore-published' : 'publish') : 'reset',
      subject: content?.subject ?? null,
      body: content?.body ?? null,
      format: content?.format ?? null,
      restoredFromVersion: draft?.restoredFromVersion ?? null,
      defaultHash: emailDefaultHash(supplied),
      liveId,
      previousLiveToken: this.token(previous),
      draftRevision: draft?.draftRevision ?? null,
      actorId: actor.id,
      actorDisplayName: actor.name,
      createdAt: now,
    };
    await this.assertReservation(brandId, templateId, version);
    await this.persist(async () => {
      try {
        await this.store.history.insert(history);
      } catch (error) {
        if (error instanceof EmailWriteConflict) return this.conflict(brandId, templateId);
        throw error;
      }
    });
    await this.assertReservation(brandId, templateId, version);
    const row = await this.applyHistory(history, criteria);
    // Never release a reservation on an uncertain driver result. Reconciliation requires quiesced writers.
    await this.finishReservation(brandId, templateId, version, this.token(row));
    try {
      await this.pruneHistory(brandId, templateId, version);
    } catch {
      this.updateChronicle({ emailHistoryPruningOutcome: 'failed' }, [], 'warn');
    }
    return row;
  }

  protected async applyHistory(
    history: EmailHistoryRow,
    criteria = history.previousLiveToken === null
      ? null
      : this.versionCriteria(history.brandId, history.templateId, history.previousLiveToken)
  ): Promise<EmailTemplateAttributes | null> {
    const { brandId, templateId, version, liveId, createdAt: now } = history;
    const collection = this.store.live;
    if (history.event === 'reset') {
      if (!criteria) return this.conflict(brandId, templateId);
      const removed = await this.persist(() => collection.remove(criteria));
      if (!removed) return this.conflict(brandId, templateId);
      return null;
    }
    const content = { subject: history.subject!, body: history.body!, format: history.format! };
    validateEmailTemplate(this.input.config, content);
    const values = {
      uid: JSON.stringify([brandId, templateId]),
      brandId,
      templateId,
      ...content,
      revision: version,
      defaultHash: history.defaultHash,
      updatedBy: history.actorId,
      updatedByName: history.actorDisplayName,
      updatedAt: now,
    };
    if (criteria) {
      const updated = await this.persist(() => collection.update(criteria, values));
      if (!updated) return this.conflict(brandId, templateId);
      return updated;
    }

    await this.persist(async () => {
      try {
        await collection.insert({ ...values, id: liveId!, createdAt: now });
      } catch (error) {
        if (error instanceof EmailWriteConflict) return this.conflict(brandId, templateId);
        throw error;
      }
    });
    return { ...values, id: liveId!, createdAt: now };
  }

  /** A stale pruner can remove only versions older than its own committed transition.
   * The permanent head bounds it further; reservations and newer live transitions are never candidates. */
  protected async pruneHistory(brandId: string, templateId: string, committedVersion: number): Promise<void> {
    const head = await this.persist(() => this.store.heads.find({ brandId, templateId }));
    if (!head) return;
    const bound = Math.min(committedVersion, head.committedVersion);
    const rows = await this.persist(() => this.store.history.list({ brandId, templateId }, { version: -1 }));
    const keep = new Set(
      rows.slice(0, emailAdminSetting(this.input.config, 'historyMaxVersions')).map(row => row.version)
    );
    if (head.liveToken) keep.add(head.liveToken.revision);
    if (head.reservation !== null) keep.add(head.reservation);
    const remove = rows.filter(row => row.version < bound && !keep.has(row.version)).map(row => row.version);
    if (remove.length) await this.persist(() => this.store.prune(brandId, templateId, remove));
  }

  /** Operator-only console tool. Inspection is read-only; actions require all writers/requests drained.
   * Rollback consumes the reserved version and keeps history plus a permanent content-free audit record.
   * If live already matches an uncertain write, always complete it; never revert delivered content. */
  public async reconcileTransition(
    brandId: string,
    templateId: string,
    options: {
      action?: 'inspect' | 'complete' | 'rollback';
      expectedVersion?: number;
      writersQuiesced?: boolean;
      actor?: EmailAdminActor;
    } = {}
  ) {
    await this.validateBrand(brandId);
    emailTemplateDefinition(this.input.config, templateId);
    const action = options.action ?? 'inspect';
    if (!['inspect', 'complete', 'rollback'].includes(action))
      throw new EmailTemplateError('INVALID_TEMPLATE', 'Invalid reconciliation action.');
    if (
      action !== 'inspect' &&
      (options.writersQuiesced !== true ||
        !options.actor?.id ||
        !options.actor?.name ||
        !Number.isSafeInteger(options.expectedVersion))
    ) {
      throw new EmailTemplateError(
        'INVALID_TEMPLATE',
        'Reconciliation requires drained writers, an actor and the inspected version.'
      );
    }
    let head: EmailLifecycleHead | null = await this.persist(() => this.store.heads.find({ brandId, templateId }));
    const latest = await this.latestHistory(brandId, templateId);
    let live = await this.rawLive(brandId, templateId);
    const version = Math.max(head?.version ?? 0, latest?.version ?? 0, live?.revision ?? 0);
    if (action !== 'inspect' && options.expectedVersion !== version) return this.conflict(brandId, templateId);
    if (!head)
      head =
        action === 'inspect'
          ? await this.deriveLifecycleHead(brandId, templateId, live, latest)
          : await this.lifecycleHead(brandId, templateId);
    if (action !== 'inspect' && head.version !== options.expectedVersion) return this.conflict(brandId, templateId);
    const pending = head ? head.reservation : latest && !this.transitionMatches(live, latest) ? latest.version : null;
    const historyVersion = pending ?? head.committedVersion;
    const history = await this.persist(() => this.store.history.find({ brandId, templateId, version: historyVersion }));
    const matches = Boolean(history && this.transitionMatches(live, history));
    const priorMatches = head
      ? this.sameToken(this.token(live), head.liveToken)
      : Boolean(history && this.sameToken(this.token(live), history.previousLiveToken));
    const summary = (outcome: string, draftRetained = false) => ({
      brandId,
      templateId,
      version,
      committedVersion: head?.committedVersion ?? (matches ? version : (live?.revision ?? 0)),
      pendingVersion: head ? head.reservation : pending,
      liveToken: this.token(live),
      historyPresent: Boolean(history),
      liveMatchesTransition: Boolean(history && this.transitionMatches(live, history)),
      previousLiveMatches: priorMatches,
      outcome,
      draftRetained,
    });
    if (action === 'inspect')
      return summary(pending === null && (head ? priorMatches : !history || matches) ? 'consistent' : 'incomplete');
    if (pending === null) {
      if (!this.sameToken(this.token(live), head!.liveToken)) return this.conflict(brandId, templateId);
      const retained =
        history && this.transitionMatches(live, history) ? await this.cleanupPublishedDraft(history) : false;
      return summary('consistent', retained);
    }
    await this.assertReservation(brandId, templateId, pending);
    const audited = await this.persist(() => this.store.decisions.find({ brandId, templateId, version: pending }));
    const outcome = matches ? 'completed' : (audited?.outcome ?? (action === 'complete' ? 'completed' : 'rolled-back'));
    if (audited && audited.outcome !== outcome) return this.conflict(brandId, templateId);
    if (!matches && !priorMatches) return this.conflict(brandId, templateId);
    if (!matches && outcome === 'completed') {
      if (!history)
        throw new EmailTemplateError('INCOMPLETE_TRANSITION', 'Missing history; roll back the unused reservation.');
      if (history.event !== 'reset')
        validateEmailTemplate(this.input.config, {
          subject: history.subject!,
          body: history.body!,
          format: history.format!,
        });
    }
    // A unique audit decision selects recovery's direction BEFORE any live write.
    // Concurrent console attempts cannot choose opposite outcomes; interruption resumes this decision.
    if (!audited)
      await this.persist(async () => {
        try {
          await this.store.decisions.insert({
            brandId,
            templateId,
            version: pending,
            outcome,
            actorId: options.actor!.id,
            actorDisplayName: options.actor!.name,
            createdAt: new Date().toISOString(),
          });
        } catch (error) {
          if (error instanceof EmailWriteConflict) return this.conflict(brandId, templateId);
          throw error;
        }
      });
    if (!matches && outcome === 'completed') live = await this.applyHistory(history!);
    await this.finishReservation(
      brandId,
      templateId,
      pending,
      this.token(live),
      outcome === 'completed' ? pending : head!.committedVersion
    );
    const draftRetained = outcome === 'completed' && history ? await this.cleanupPublishedDraft(history) : false;
    head = (await this.persist(() => this.store.heads.find({ brandId, templateId })))!;
    return summary(outcome, draftRetained);
  }

  protected async cleanupPublishedDraft(history: EmailHistoryRow): Promise<boolean> {
    if (history.draftRevision === null) return false;
    const { brandId, templateId, draftRevision } = history;
    await this.persist(() => this.store.drafts.remove({ brandId, templateId, draftRevision }));
    return Boolean(await this.persist(() => this.store.drafts.find({ brandId, templateId })));
  }

  /** Includes reservations with no history, and successful live writes awaiting head finalization. */
  public async reportInconsistencies(
    brandId: string,
    templateId?: string
  ): Promise<Array<EmailAdminConsistency & { templateId: string }>> {
    await this.validateBrand(brandId);
    const scope = { brandId, ...(templateId ? { templateId } : {}) };
    const rows = await this.persist(() => this.store.history.list(scope, { version: -1 }));
    const heads = await this.persist(() => this.store.heads.list(scope));
    const ids = new Set([...rows.map(row => row.templateId), ...heads.map(head => head.templateId)]);
    const result: Array<EmailAdminConsistency & { templateId: string }> = [];
    for (const id of ids) {
      const head = heads.find(value => value.templateId === id);
      const last = head
        ? rows.find(value => value.templateId === id && value.version === head.committedVersion)
        : rows.find(value => value.templateId === id);
      const live = await this.rawLive(brandId, id);
      if (
        head?.reservation != null ||
        (head ? !this.sameToken(this.token(live), head.liveToken) : last && !this.transitionMatches(live, last))
      ) {
        result.push({ templateId: id, code: 'INCOMPLETE_LIVE_TRANSITION', version: head?.version ?? last!.version });
      } else if (last && this.transitionMatches(live, last) && last.draftRevision !== null) {
        const draft = await this.persist(() =>
          this.store.drafts.find({ brandId, templateId: id, draftRevision: last.draftRevision! })
        );
        if (draft) result.push({ templateId: id, code: 'PUBLISHED_DRAFT_RETAINED', version: last.version });
      }
    }
    return result;
  }

  protected versionCriteria(brandId: string, templateId: string, expected: EmailTemplateVersion) {
    const revision = expected?.revision;
    if (!Number.isSafeInteger(revision) || revision < 1 || revision >= Number.MAX_SAFE_INTEGER) {
      throw new EmailTemplateError('INVALID_TEMPLATE', 'expected.revision must be a positive safe integer.');
    }

    if (typeof expected.id !== 'string' || !/^[0-9a-f]{24}$/i.test(expected.id)) {
      throw new EmailTemplateError('INVALID_TEMPLATE', 'expected.id must be an email template override ID.');
    }
    return { id: expected.id, brandId, templateId, revision };
  }
}
