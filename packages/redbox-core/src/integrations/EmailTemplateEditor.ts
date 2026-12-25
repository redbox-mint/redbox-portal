import { readdirSync } from 'node:fs';
import { handlebarsInstance } from '@researchdatabox/sails-ng-common';
import type {
  EmailAdminActor,
  EmailAdminCatalogueEntry,
  EmailAdminContent,
  EmailAdminDiagnostic,
  EmailAdminDraft,
  EmailAdminEditorState,
  EmailAdminHistory,
  EmailAdminToken,
} from '@researchdatabox/sails-ng-common';
import type { DraftRow } from '../persistence/email/EmailRepository';
import {
  EmailTemplateError, validateEmailTemplate, emailTemplateDefinition, emailTemplateContextRoots,
  emailDefaultHash, validateEmailLength, type EmailTemplateAsts,
} from './EmailTemplates';
import { EmailTemplateLifecycle, emailAdminSetting, type EmailLifecycleInputs } from './EmailTemplateLifecycle';
import {
  emailTemplateContextKind, integrationEmailTemplateIds, integrationEmailContextSchema, type IntegrationConfig,
} from './EmailTemplateContext';

export interface EmailEditorInputs {
  integrationConfig: IntegrationConfig;
  cleanupFailed(): void;
}

export class EmailTemplateEditor extends EmailTemplateLifecycle {
  constructor(lifecycle: EmailLifecycleInputs, protected readonly editor: EmailEditorInputs) {
    super(lifecycle);
  }

  protected async scope(brandId: string, templateId: string) {
    await this.validateBrand(brandId);
    emailTemplateDefinition(templateId, this.lifecycle.config);
  }
  private revision(value: number | null): void {
    if (value !== null && (!Number.isSafeInteger(value) || value < 1)) {
      throw new EmailTemplateError(
        'INVALID_TEMPLATE',
        'expectedDraftRevision must be a positive safe integer or null.'
      );
    }
  }
  private change(
    row: { updatedBy?: string | null; updatedByName?: string | null; updatedAt?: string | null } | null
  ) {
    return {
      updatedBy: row?.updatedBy || null,
      updatedByName: row?.updatedByName || null,
      updatedAt: row?.updatedAt || null,
    };
  }
  private draftDto(row: DraftRow): EmailAdminDraft {
    return {
      subject: row.subject,
      body: row.body,
      format: row.format,
      draftRevision: row.draftRevision,
      baseVersion: row.baseVersion,
      restoredFromVersion: row.restoredFromVersion ?? null,
      ...this.change(row),
    };
  }

  public validate(content: EmailAdminContent, parsed?: EmailTemplateAsts): EmailAdminDiagnostic[] {
    // Structure/byte errors cannot be persisted. Policy and parser errors are editable diagnostics.
    if (
      !content ||
      typeof content.subject !== 'string' ||
      typeof content.body !== 'string' ||
      !['html', 'text'].includes(content.format)
    ) {
      throw new EmailTemplateError('INVALID_TEMPLATE', 'Content requires subject, body, and html or text format.');
    }
    validateEmailLength(content.subject, 'subject', this.lifecycle.config);
    validateEmailLength(content.body, 'body', this.lifecycle.config);
    const diagnostics: EmailAdminDiagnostic[] = [];
    for (const field of ['subject', 'body'] as const) {
      try {
        const fieldAsts: EmailTemplateAsts = {};
        validateEmailTemplate(
          { subject: 'Valid', body: 'Valid', format: content.format, [field]: content[field] },
          true,
          parsed ? fieldAsts : undefined,
          this.lifecycle.config
        );
        if (parsed) parsed[field] = fieldAsts[field];
      } catch (error) {
        if (!(error instanceof EmailTemplateError)) throw error;
        diagnostics.push({
          code: error.code,
          severity: 'error',
          field,
          reason: error.diagnostic?.reason ?? 'EMPTY_CONTENT',
          ...(error.diagnostic?.helper ? { helper: error.diagnostic.helper } : {}),
          line: error.diagnostic?.line ?? 1,
          column: error.diagnostic?.column ?? 1,
        });
      }
    }
    return diagnostics;
  }

  public async catalogue(brandId: string): Promise<EmailAdminCatalogueEntry[]> {
    await this.validateBrand(brandId);
    const integrationIds = await integrationEmailTemplateIds(brandId, this.editor.integrationConfig);
    const ids = new Set(Object.keys(this.lifecycle.config.templates ?? {}));
    try {
      for (const file of readdirSync(this.lifecycle.config.settings.templateDir)) {
        if (/^[a-zA-Z0-9][a-zA-Z0-9_.-]*\.hbs$/.test(file)) ids.add(file.slice(0, -4));
      }
    } catch {
      throw new EmailTemplateError('MISSING_DEFAULT', 'Unable to enumerate supplied email templates.');
    }
    const entries: EmailAdminCatalogueEntry[] = [];
    for (const templateId of [...ids].sort()) {
      const live = await this.rawLive(brandId, templateId);
      const draft = await this.persist(() => this.lifecycle.repository().draft({ brandId, templateId }));
      const last = await this.latestHistory(brandId, templateId);
      const changes = [
        this.change(draft),
        this.change(live),
        {
          updatedBy: last?.actorId || null,
          updatedByName: last?.actorDisplayName || null,
          updatedAt: last?.createdAt ?? null,
        },
      ].sort((left, right) => (right.updatedAt ?? '').localeCompare(left.updatedAt ?? ''));
      let invalid = false;
      let defaultUpdated = false;
      const definition = emailTemplateDefinition(templateId, this.lifecycle.config);
      let subject = definition.subject;
      try {
        const supplied = await this.getDefault(brandId, templateId);
        subject = supplied.subject;
        const hash = live?.defaultHash ?? (last?.version === live?.revision ? last?.defaultHash : undefined);
        defaultUpdated = Boolean(live && hash && hash !== emailDefaultHash(supplied));
        if (live) this.validateStored(live, brandId, templateId);
      } catch (error) {
        if (
          !(error instanceof EmailTemplateError) ||
          !['MISSING_DEFAULT', 'INVALID_TEMPLATE', 'LENGTH_LIMIT'].includes(error.code)
        )
          throw error;
        invalid = true;
      }
      entries.push({
        templateId,
        contextKind: integrationIds.has(templateId) ? 'integration' : 'record',
        description: definition.description,
        subject,
        source: live ? 'override' : 'default',
        liveVersion: live?.revision ?? null,
        latestVersion: await this.latestVersion(brandId, templateId),
        hasDraft: draft !== null,
        draftRevision: draft?.draftRevision ?? null,
        invalid,
        defaultUpdated,
        consistency: (await this.reportInconsistencies(brandId, templateId)).map(({ code, version }) => ({
          code,
          version,
        })),
        ...changes[0],
      });
    }
    return entries;
  }

  public async getEditorState(brandId: string, templateId: string): Promise<EmailAdminEditorState> {
    const supplied = await this.getDefault(brandId, templateId);
    const live = await this.rawLive(brandId, templateId);
    const draft = await this.persist(() => this.lifecycle.repository().draft({ brandId, templateId }));
    const last = await this.latestHistory(brandId, templateId);
    const contextKind = await emailTemplateContextKind(brandId, templateId, this.editor.integrationConfig);
    let diagnostics: EmailAdminDiagnostic[] = [];
    if (live) {
      try {
        this.validateStored(live, brandId, templateId);
      } catch (error) {
        if (!(error instanceof EmailTemplateError)) throw error;
        diagnostics = [
          {
            code: error.code,
            field: error.diagnostic?.field ?? 'body',
            reason: error.diagnostic?.reason ?? 'INVALID_STORED_TEMPLATE',
            ...(error.diagnostic?.helper ? { helper: error.diagnostic.helper } : {}),
            line: error.diagnostic?.line ?? 1,
            column: error.diagnostic?.column ?? 1,
          },
        ];
      }
    }
    const hash = live?.defaultHash ?? (last?.version === live?.revision ? last?.defaultHash : undefined);
    return {
      templateId,
      contextKind,
      description: emailTemplateDefinition(templateId, this.lifecycle.config).description,
      suppliedDefault: { subject: supplied.subject, body: supplied.body, format: supplied.format },
      live: live
        ? {
            subject: live.subject,
            body: live.body,
            format: live.format,
            token: this.token(live)!,
            defaultHash: hash ?? null,
            ...this.change(live),
          }
        : null,
      draft: draft ? this.draftDto(draft) : null,
      defaultUpdated: Boolean(live && hash && hash !== emailDefaultHash(supplied)),
      invalid: diagnostics.length > 0,
      diagnostics,
      consistency: (await this.reportInconsistencies(brandId, templateId)).map(({ code, version }) => ({
        code,
        version,
      })),
      help: {
        contextRoots: (contextKind === 'integration'
          ? Object.keys(integrationEmailContextSchema(templateId, brandId, this.lifecycle.config).properties!)
          : [...emailTemplateContextRoots(this.lifecycle.config)]).sort(),
        helpers: Object.keys(handlebarsInstance().helpers).sort(),
        maxSubjectBytes: this.lifecycle.config.settings.maxSubjectBytes ?? 998,
        maxBodyBytes: this.lifecycle.config.settings.maxBodyBytes ?? 1048576,
        maxContextBytes: emailAdminSetting('maxPreviewContextBytes', this.lifecycle.config),
      },
      latestVersion: await this.latestVersion(brandId, templateId),
      historyMaxVersions: emailAdminSetting('historyMaxVersions', this.lifecycle.config),
    };
  }

  public async saveDraft(
    brandId: string,
    templateId: string,
    content: EmailAdminContent,
    expectedDraftRevision: number | null,
    actor: EmailAdminActor,
    restoredFromVersion?: number | null
  ) {
    await this.scope(brandId, templateId);
    this.revision(expectedDraftRevision);
    const diagnostics = this.validate(content);
    const existing = await this.persist(() => this.lifecycle.repository().draft({ brandId, templateId }));
    if ((existing?.draftRevision ?? null) !== expectedDraftRevision) return this.conflict(brandId, templateId);
    const live = await this.rawLive(brandId, templateId);
    // The durable counter survives discard and publication. Gaps on failed CAS are harmless.
    const counter = await this.persist(() => this.lifecycle.repository().nextDraftRevision({ brandId, templateId }));
    if (!counter || !Number.isSafeInteger(counter))
      throw new EmailTemplateError('PERSISTENCE', 'Draft revision counter exhausted.');
    const now = new Date().toISOString();
    const values = {
      subject: content.subject,
      body: content.body,
      format: content.format,
      draftRevision: counter,
      baseVersion: existing ? existing.baseVersion : this.token(live),
      restoredFromVersion:
        restoredFromVersion === undefined ? (existing?.restoredFromVersion ?? null) : restoredFromVersion,
      updatedBy: actor.id,
      updatedByName: actor.name,
      updatedAt: now,
    };
    let row: DraftRow;
    if (expectedDraftRevision === null) {
      const value = { ...values, uid: JSON.stringify([brandId, templateId]), brandId, templateId, createdAt: now };
      if (!(await this.persist(() => this.lifecycle.repository().insertDraft(value)))) return this.conflict(brandId, templateId);
      row = value;
    } else {
      const updated = await this.persist(() =>
        this.lifecycle.repository().replaceDraft({ brandId, templateId, draftRevision: expectedDraftRevision }, values)
      );
      if (!updated) return this.conflict(brandId, templateId);
      row = updated;
    }
    return { draft: this.draftDto(row), diagnostics };
  }

  public async discardDraft(brandId: string, templateId: string, expectedDraftRevision: number) {
    await this.scope(brandId, templateId);
    this.revision(expectedDraftRevision);
    if (expectedDraftRevision === null)
      throw new EmailTemplateError('INVALID_TEMPLATE', 'A draft revision is required.');
    const removed = await this.persist(() =>
      this.lifecycle.repository().discardDraft({ brandId, templateId, draftRevision: expectedDraftRevision })
    );
    if (!removed) return this.conflict(brandId, templateId);
    return { discarded: true };
  }

  public async publish(
    brandId: string,
    templateId: string,
    expectedDraftRevision: number,
    expectedLiveToken: EmailAdminToken | null,
    actor: EmailAdminActor
  ) {
    await this.scope(brandId, templateId);
    this.revision(expectedDraftRevision);
    const draft = await this.persist(() => this.lifecycle.repository().draft({ brandId, templateId }));
    if (!draft || draft.draftRevision !== expectedDraftRevision) return this.conflict(brandId, templateId);
    await this.commitLive(brandId, templateId, draft, expectedLiveToken, actor, draft);
    let draftRetained = true;
    try {
      const result = await this.persist(() =>
        this.lifecycle.repository().discardDraft({ brandId, templateId, draftRevision: expectedDraftRevision })
      );
      draftRetained = !result;
    } catch {
      try {
        this.editor.cleanupFailed();
      } catch {
        // The live transition has already committed.
      }
    }
    return { state: await this.getEditorState(brandId, templateId), draftRetained };
  }

  public async resetToDefault(
    brandId: string,
    templateId: string,
    expectedLiveToken: EmailAdminToken,
    actor: EmailAdminActor
  ) {
    if (!expectedLiveToken) throw new EmailTemplateError('INVALID_TEMPLATE', 'A live token is required for reset.');
    await this.commitLive(brandId, templateId, null, expectedLiveToken, actor);
    return { state: await this.getEditorState(brandId, templateId), draftRetained: false };
  }

  public async listHistory(brandId: string, templateId: string): Promise<EmailAdminHistory[]> {
    await this.scope(brandId, templateId);
    const rows = await this.persist(() =>
      this.lifecycle.repository().history({ brandId, templateId })
    );
    const live = await this.rawLive(brandId, templateId);
    // A pending latest reservation is explicitly marked unapplied and cannot be restored.
    const head = await this.persist(() => this.lifecycle.repository().head({ brandId, templateId }));
    const rolledBack = new Set((await this.persist(() => this.lifecycle.repository().audits({ brandId, templateId })))
      .filter(entry => entry.outcome === 'rolled-back').map(entry => entry.version));
    const pending = rows.find(row => row.version === head?.reservation);
    const latestVersion = pending && !rolledBack.has(pending.version) && this.transitionMatches(live, pending)
      ? pending.version : head?.committedVersion ?? rows[0]?.version;
    return rows.map(row => ({
      version: row.version,
      event: row.event,
      subject: row.subject,
      body: row.body,
      format: row.format,
      restoredFromVersion: row.restoredFromVersion,
      defaultHash: row.defaultHash,
      actorId: row.actorId,
      actorDisplayName: row.actorDisplayName,
      createdAt: row.createdAt,
      live:
        row.event === 'reset'
          ? !live && row.version === latestVersion
          : row.version === live?.revision && row.liveId === String(live.id),
      applied: !rolledBack.has(row.version) && (row.version < (head?.committedVersion ?? rows[0]?.version) ||
        this.transitionMatches(live, row)),
    }));
  }

  public async getHistoryVersion(brandId: string, templateId: string, version: number): Promise<EmailAdminHistory> {
    if (!Number.isSafeInteger(version) || version < 1)
      throw new EmailTemplateError('UNKNOWN_VERSION', 'Unknown email history version.');
    const row = (await this.listHistory(brandId, templateId)).find(entry => entry.version === version);
    if (!row) throw new EmailTemplateError('UNKNOWN_VERSION', 'Unknown email history version.');
    return row;
  }

  public async restoreToDraft(
    brandId: string,
    templateId: string,
    version: number,
    expectedDraftRevision: number | null,
    actor: EmailAdminActor
  ) {
    const row = await this.getHistoryVersion(brandId, templateId, version);
    if (row.event === 'reset')
      throw new EmailTemplateError(
        'INVALID_TEMPLATE',
        'Reset versions cannot be restored; start a draft from the supplied default.'
      );
    if (!row.applied)
      throw new EmailTemplateError(
        'INCOMPLETE_TRANSITION',
        'This history version was not applied to the live template.'
      );
    return this.saveDraft(
      brandId,
      templateId,
      { subject: row.subject!, body: row.body!, format: row.format! },
      expectedDraftRevision,
      actor,
      version
    );
  }

  public async startDraftFromDefault(
    brandId: string,
    templateId: string,
    expectedDraftRevision: number | null,
    actor: EmailAdminActor
  ) {
    return this.saveDraft(
      brandId,
      templateId,
      await this.getDefault(brandId, templateId),
      expectedDraftRevision,
      actor,
      null
    );
  }
}
