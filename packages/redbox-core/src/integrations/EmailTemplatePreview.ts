import type { EmailAdminContent, EmailAdminPreview, EmailAdminRecordSearch } from '@researchdatabox/sails-ng-common';
import type { UserModel } from '../model/storage/UserModel';
import type { BrandingModel } from '../model/storage/BrandingModel';
import type { RecordModel } from '../model/storage/RecordModel';
import type { RoleModel } from '../model/storage/RoleModel';
import type { StorageService, RecordQueryOptions } from '../StorageService';
import type { Services as Records } from '../records/Records';
import type { Services as Sanitizers } from '../forms/DomSanitizer';
import { EmailTemplateEditor, type EmailEditorInputs } from './EmailTemplateEditor';
import { emailAdminSetting, type EmailLifecycleInputs } from './EmailTemplateLifecycle';
import {
  EmailTemplateError, emailTemplateDefinition, emailTemplateContextRoots, hardenEmailSubject, validateEmailLength,
} from './EmailTemplates';
import { emailTemplateContextKind, integrationEmailContextSchema } from './EmailTemplateContext';
import { curateEmailRecordData, renderEmailAdminPreview, type Services as Mail } from './Email';

export interface EmailPreviewInputs {
  brand(id: string): BrandingModel | undefined;
  records(): Pick<Records.Records, 'getMeta' | 'hasViewAccess'>;
  storage(): Pick<StorageService, 'getRecords'>;
  email(): Pick<Mail.Email, 'buildPreviewContext' | 'buildFromTemplate' | 'buildFromTemplateAsync'>;
  sanitizeEmail: Sanitizers.DomSanitizer['sanitizeEmail'];
  label(type: string): string | undefined;
}

/** Strip unapproved roots and recursively copy own JSON properties without prototype keys. */
export function filterEmailPreviewContext(value: unknown, roots: Set<string>): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new EmailTemplateError('INVALID_CONTEXT', 'Preview context must be a JSON object.');
  }
  const blocked = new Set(['__proto__', 'prototype', 'constructor']);
  const clone = (input: unknown, depth: number): unknown => {
    if (depth > 64) throw new EmailTemplateError('INVALID_CONTEXT', 'Preview context exceeds the nesting limit.');
    if (input === null || ['string', 'boolean', 'number', 'undefined'].includes(typeof input)) return input;
    if (
      !Array.isArray(input) &&
      Object.getPrototypeOf(input) !== Object.prototype &&
      Object.getPrototypeOf(input) !== null
    ) {
      throw new EmailTemplateError('INVALID_CONTEXT', 'Preview context must contain plain JSON data.');
    }
    const out: Record<string, unknown> | unknown[] = Array.isArray(input) ? [] : Object.create(null);
    for (const name of Object.keys(input as object)) {
      if (blocked.has(name)) continue;
      const descriptor = Object.getOwnPropertyDescriptor(input, name)!;
      if (!Object.hasOwn(descriptor, 'value'))
        throw new EmailTemplateError('INVALID_CONTEXT', 'Preview context cannot contain accessors.');
      Object.defineProperty(out, name, {
        value: clone(descriptor.value, depth + 1),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  };
  const out: Record<string, unknown> = Object.create(null);
  for (const root of roots) {
    const descriptor = Object.getOwnPropertyDescriptor(value, root);
    if (!descriptor) continue;
    if (!Object.hasOwn(descriptor, 'value'))
      throw new EmailTemplateError('INVALID_CONTEXT', 'Preview context cannot contain accessors.');
    out[root] = clone(descriptor.value, 0);
  }
  return out;
}

export class EmailTemplatePreview extends EmailTemplateEditor {
  constructor(lifecycle: EmailLifecycleInputs, editor: EmailEditorInputs, private readonly display: EmailPreviewInputs) {
    super(lifecycle, editor);
  }

  private canViewRecord(brand: BrandingModel, brandId: string, record: RecordModel, user: UserModel): boolean {
    try {
      return Boolean(
        record &&
        record.metaMetadata?.brandId === brandId &&
        brand?.id === brandId &&
        this.display.records().hasViewAccess(
          brand,
          user,
          (user.roles ?? []) as object[],
          record
        ) === true
      );
    } catch {
      // Preserve the unavailable-record behavior if a permission hook fails.
      return false;
    }
  }

  private async accessibleRecord(brandId: string, oid: string, user: UserModel) {
    try {
      const brand = this.display.brand(brandId);
      if (!brand || brand.id !== brandId) throw new Error('denied');
      const record = await this.display.records().getMeta(oid);
      if (!this.canViewRecord(brand, brandId, record, user)) throw new Error('denied');
      return record;
    } catch {
      throw new EmailTemplateError('FORBIDDEN', 'Preview record is unavailable.');
    }
  }

  public async previewContextFromRecord(brandId: string, oid: string, user: UserModel, templateId?: string) {
    await this.validateBrand(brandId);
    const record = await this.accessibleRecord(brandId, oid, user);
    const selected = templateId ?? Object.keys(this.lifecycle.config.templates ?? {})[0];
    if (!selected) throw new EmailTemplateError('UNKNOWN_TEMPLATE', 'Select an email template for preview context.');
    emailTemplateDefinition(selected, this.lifecycle.config);
    const context = filterEmailPreviewContext(
      await this.display.email().buildPreviewContext(selected, { record, oid, imports: { record, oid } }, brandId, user),
      emailTemplateContextRoots(this.lifecycle.config)
    );
    // The legacy `imports` alias is rebuilt from `record` on every preview, so it is
    // not offered for editing.
    delete context['imports'];
    if (Buffer.byteLength(JSON.stringify(context), 'utf8') > emailAdminSetting('maxPreviewContextBytes', this.lifecycle.config)) {
      throw new EmailTemplateError('LENGTH_LIMIT', 'Preview context exceeds maxPreviewContextBytes.');
    }
    return { context };
  }

  public async preview(
    brandId: string,
    templateId: string,
    content: EmailAdminContent,
    contextJson: string,
    source?: 'default' | 'override'
  ): Promise<EmailAdminPreview> {
    await this.scope(brandId, templateId);
    const diagnostics = this.validate(content);
    if (source !== undefined && !['default', 'override'].includes(source))
      throw new EmailTemplateError('INVALID_CONTEXT', 'Invalid preview source.');
    if (typeof contextJson !== 'string')
      throw new EmailTemplateError('INVALID_CONTEXT', 'Context must be a JSON string.');
    if (Buffer.byteLength(contextJson, 'utf8') > emailAdminSetting('maxPreviewContextBytes', this.lifecycle.config))
      throw new EmailTemplateError('LENGTH_LIMIT', 'Preview context exceeds maxPreviewContextBytes.');
    const integration = await emailTemplateContextKind(brandId, templateId, this.editor.integrationConfig) === 'integration';
    const roots = integration ? new Set(Object.keys(integrationEmailContextSchema(templateId, brandId, this.lifecycle.config).properties!)) : emailTemplateContextRoots(this.lifecycle.config);
    let data: Record<string, unknown>;
    try {
      // Always rebuild the legacy `imports` alias from `record`, as record-based sends do;
      // any submitted `imports` value is replaced, never trusted.
      const submitted = filterEmailPreviewContext(JSON.parse(contextJson), roots);
      data = integration ? submitted : filterEmailPreviewContext(curateEmailRecordData({ ...submitted, imports: {} }), roots);
    } catch (error) {
      if (error instanceof EmailTemplateError) throw error;
      throw new EmailTemplateError('INVALID_CONTEXT', 'Context must be a JSON object.');
    }
    if (diagnostics.length) return { subject: '', sanitiserRemovals: [], diagnostics };
    let rendered: Record<string, unknown>;
    try {
      let integrationPreview: Parameters<typeof renderEmailAdminPreview>[4];
      if (integration) {
        const supplied = await this.getDefault(brandId, templateId);
        integrationPreview = {
          context: { brandId, defaultSubject: typeof data.title === 'string' ? data.title : undefined },
          suppliedDefault: source === 'default' && supplied.subject === content.subject &&
            supplied.body === content.body && supplied.format === content.format,
        };
      }
      rendered = await renderEmailAdminPreview(this.display.email(), templateId, content, data, integrationPreview);
    } catch (error) {
      if (error instanceof EmailTemplateError && error.code !== 'RENDER_FAILED') throw error;
      // Only the failing field and position are reported; rendering errors never carry template text.
      const at = error instanceof EmailTemplateError ? error.diagnostic : undefined;
      return { subject: '', sanitiserRemovals: [], diagnostics: [
        { code: 'RENDER_FAILED', severity: 'error', field: at?.field ?? 'body', reason: 'RENDER_FAILED',
          line: at?.line ?? 1, column: at?.column ?? 1 },
      ] };
    }
    const subject = hardenEmailSubject(String(rendered['subject']), this.lifecycle.config);
    let body = String(rendered['body']);
    validateEmailLength(body, 'body', this.lifecycle.config);
    let sanitiserRemovals: Array<{ element?: string; attribute?: string }> = [];
    if (content.format === 'html') {
      try {
        const result = this.display.sanitizeEmail(body, true);
        body = result.sanitized;
        sanitiserRemovals = result.removals ?? (result.removed ? [{ element: 'markup' }] : []);
      } catch {
        throw new EmailTemplateError('SANITISATION_FAILED', 'Unable to sanitise email HTML.');
      }
    }
    validateEmailLength(body, 'body', this.lifecycle.config);
    return {
      subject,
      ...(content.format === 'html' ? { html: body } : { text: body }),
      sanitiserRemovals,
      diagnostics,
    };
  }

  public async searchPreviewRecords(
    brandId: string,
    user: UserModel,
    query: string,
    page = 1
  ): Promise<EmailAdminRecordSearch> {
    await this.validateBrand(brandId);
    if (typeof query !== 'string' || query.length > 200 || !Number.isSafeInteger(page) || page < 1 || page > 1000) {
      throw new EmailTemplateError(
        'INVALID_CONTEXT',
        'Search requires q (at most 200 characters) and page (1 to 1000).'
      );
    }
    const { brand, storage } = await this.persist(async () => {
      const brand = this.display.brand(brandId);
      if (!brand || brand.id !== brandId) throw new EmailTemplateError('UNKNOWN_BRAND', 'Preview brand is unavailable.');
      return { brand, storage: this.display.storage() };
    });
    const records: EmailAdminRecordSearch['records'] = [];
    const offset = (page - 1) * 10;
    let visible = 0;
    let afterOid: string | null = null;
    const batchSize = 100;
    // Count only records that pass the authoritative view check, including
    // hook overrides. Keyset batches avoid raw offsets skipping visible rows.
    // Stop after one visible lookahead; no pre-filter count/existence escapes.
    while (records.length <= 10) {
      const candidates = await this.persist(async () => {
        const text = query.trim();
        const options: RecordQueryOptions = {
          afterOid,
          count: false,
          authorization: 'record-view',
          ...(text
            ? {
                anyOf: [
                  { field: 'metadata.title', value: text, match: 'contains' as const },
                  { field: 'redboxOid', value: text, match: 'exact' as const },
                ],
              }
            : {}),
        };
        const result = await storage.getRecords(
          '',
          undefined,
          0,
          batchSize,
          String(user.username ?? ''),
          (user.roles ?? []) as RoleModel[],
          brand,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          options
        );
        if (!result.success || !Array.isArray(result.items)) throw new Error('Record storage query failed.');
        return result.items as unknown as RecordModel[];
      });
      for (const record of candidates) {
        if (
          typeof record?.redboxOid !== 'string' ||
          !record.redboxOid ||
          (afterOid !== null && Buffer.compare(Buffer.from(record.redboxOid), Buffer.from(afterOid)) <= 0)
        ) {
          throw new EmailTemplateError('PERSISTENCE', 'Invalid email preview storage cursor.');
        }
        afterOid = record.redboxOid;
        if (!this.canViewRecord(brand, brandId, record, user)) continue;
        if (visible++ < offset) continue;
        const title = (record.metadata as Record<string, unknown>)?.title;
        const type = record.metaMetadata.type;
        const recordType = typeof type === 'string' && type ? type : undefined;
        const label = recordType ? this.display.label(recordType) : undefined;
        const recordTypeLabelKey = label?.startsWith('@') ? label : undefined;
        records.push({
          oid: record.redboxOid,
          title: typeof title === 'string' ? title : record.redboxOid,
          recordTypeLabel: recordTypeLabelKey ? recordType : label || recordType,
          ...(recordTypeLabelKey ? { recordTypeLabelKey } : {}),
        });
        if (records.length === 11) break;
      }
      if (records.length === 11 || candidates.length < batchSize) break;
    }
    return { records: records.slice(0, 10), page, hasMore: records.length > 10 };
  }
}
