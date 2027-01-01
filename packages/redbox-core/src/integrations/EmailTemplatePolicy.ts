import type { EmailNotificationConfig } from '../config/emailnotification.config.js';
import {
  emailSyntaxDiagnostic,
  emailSyntaxSourcePosition,
  type EmailSyntaxHelper,
} from '../utilities/EmailTemplateSyntax.js';
import {
  scanEmailTemplateComplexity,
  defaultEmailTemplateComplexityLimits,
} from '../utilities/EmailTemplateComplexity.js';
import { createHash } from 'node:crypto';
import type { EmailAdminCurrent } from '@researchdatabox/sails-ng-common';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { handlebarsInstance, handlebarsPrecompile, normaliseVisual } from '@researchdatabox/sails-ng-common';

export type EmailTemplateErrorCode =
  | 'FORBIDDEN'
  | 'UNKNOWN_VERSION'
  | 'UNKNOWN_RECORD_TYPE'
  | 'INVALID_SCHEMA_TARGET'
  | 'PREVIEW_FRAME_UNAVAILABLE'
  | 'INVALID_CONTEXT'
  | 'INCOMPLETE_TRANSITION'
  | 'UNKNOWN_BRAND'
  | 'UNKNOWN_TEMPLATE'
  | 'MISSING_DEFAULT'
  | 'INVALID_TEMPLATE'
  | 'REVISION_CONFLICT'
  | 'PERSISTENCE'
  | 'RENDER_FAILED'
  | 'SANITISATION_FAILED'
  | 'LENGTH_LIMIT'
  | 'TOO_COMPLEX';

export class EmailTemplateError extends Error {
  constructor(
    public readonly code: EmailTemplateErrorCode,
    message: string,
    cause?: unknown,
    public readonly diagnostic?: EmailTemplateDiagnostic
  ) {
    super(message, { cause });
    this.name = 'EmailTemplateError';
  }
}

export class EmailTemplateConflictError extends EmailTemplateError {
  constructor(
    brandId: string,
    templateId: string,
    public readonly current?: EmailAdminCurrent
  ) {
    super('REVISION_CONFLICT', `Email template '${templateId}' for brand '${brandId}' changed; reload before editing.`);
    this.name = 'EmailTemplateConflictError';
  }
}

/**
 * Optimistic-concurrency token. Revisions are monotonic across resets; the row
 * ID also protects against a replacement of the underlying live document.
 */
export interface EmailTemplateVersion {
  id: string;
  revision: number;
}

/**
 * Build a typed error that is safe for diagnostics. Parser, render and storage
 * errors can embed template text or stored documents, so the original error is
 * never attached as a cause. Only numeric source positions are retained; even
 * an exception's name/code can contain untrusted content.
 */
export function safeEmailTemplateError(
  code: EmailTemplateErrorCode,
  message: string,
  error: unknown
): EmailTemplateError {
  const source = (error ?? {}) as { lineNumber?: unknown; column?: unknown };
  const position = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
  const details = [
    position(source.lineNumber) ? `line ${source.lineNumber}` : undefined,
    position(source.column) ? `column ${source.column}` : undefined,
  ].filter(Boolean);
  return new EmailTemplateError(code, details.length ? `${message} (${details.join(', ')})` : message);
}

export interface EmailTemplateContent {
  subject: string;
  body: string;
  format: 'html' | 'text';
}

export interface ResolvedEmailTemplate extends EmailTemplateContent {
  source: 'default' | 'override';
  templateId: string;
  fileName?: string;
  brandId?: string;
  id?: string;
  revision?: number;
}

// Config keys are stable identities. File-only defaults remain usable for legacy
// hooks and bundled templates that have no templates config entry.
export function emailTemplateDefinition(
  config: EmailNotificationConfig,
  templateId: string
): {
  fileName: string;
  subject: string;
  format: 'html' | 'text';
  description?: string;
} {
  if (typeof templateId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(templateId)) {
    throw new EmailTemplateError('UNKNOWN_TEMPLATE', `Unknown email template '${templateId}'.`);
  }
  const entry = Object.hasOwn(config.templates ?? {}, templateId) ? config.templates[templateId] : undefined;
  const fileName = entry?.template ?? templateId;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(fileName))
    throw new EmailTemplateError('INVALID_TEMPLATE', 'Invalid template file name.');
  if (!entry && !existsSync(join(config.settings.templateDir, `${fileName}.hbs`))) {
    throw new EmailTemplateError('UNKNOWN_TEMPLATE', `Unknown email template '${templateId}'.`);
  }
  return {
    fileName,
    ...(entry?.description !== undefined ? { description: entry.description } : {}),
    subject: entry?.subject ?? config.defaults.subject,
    format: entry?.format ?? config.defaults.format,
  };
}

export interface EmailTemplateDiagnostic {
  field: 'subject' | 'body';
  reason:
    | 'UNKNOWN_CONTEXT_ROOT'
    | 'UNKNOWN_HELPER'
    | 'UNSUPPORTED_CONSTRUCT'
    | 'INVALID_SYNTAX'
    | 'TOO_COMPLEX'
    | 'UNCLOSED_BLOCK'
    | 'MISMATCHED_CLOSE'
    | 'UNEXPECTED_TOKEN';
  helper?: EmailSyntaxHelper;
  line: number;
  column: number;
}

// Core legacy display values plus every IntegrationNotificationPayload key.
const contextRoots = [
  'record',
  'oid',
  'imports',
  'portal',
  'sailsConfig',
  'name',
  'data',
  'kind',
  'title',
  'summary',
  'severity',
  'redboxOid',
  'brandId',
  'integrationName',
  'integrationAction',
  'status',
  'triggeredBy',
  'message',
  'errorDetail',
  'httpStatusCode',
  'traceId',
  'spanId',
  'startedAt',
  'completedAt',
  'durationMs',
  'recordUrl',
  'timestamp',
];

export function emailTemplateContextRoots(config: EmailNotificationConfig): Set<string> {
  const configured = config?.settings?.additionalContextRoots;
  const extra = configured === undefined ? [] : configured;
  if (
    !Array.isArray(extra) ||
    extra.some(
      root =>
        typeof root !== 'string' ||
        !/^[A-Za-z_][A-Za-z0-9_]*$/.test(root) ||
        ['__proto__', 'constructor', 'prototype'].includes(root)
    )
  ) {
    throw new EmailTemplateError(
      'INVALID_TEMPLATE',
      'emailnotification.settings.additionalContextRoots must be an array of context root identifiers.'
    );
  }
  return new Set([...contextRoots, ...extra]);
}

/** Byte limits apply both to source and output, before expensive parsing/sanitisation. */
export function validateEmailLength(config: EmailNotificationConfig, value: string, field: 'subject' | 'body'): void {
  const key = field === 'subject' ? 'maxSubjectBytes' : 'maxBodyBytes';
  const configured = config?.settings?.[key];
  const limit = configured === undefined ? (field === 'subject' ? 998 : 1048576) : configured;
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new EmailTemplateError(
      'INVALID_TEMPLATE',
      `emailnotification.settings.${key} must be a positive safe integer.`
    );
  }
  if (Buffer.byteLength(value, 'utf8') > limit) {
    throw new EmailTemplateError('LENGTH_LIMIT', `Email ${field} exceeds ${key} (${limit} UTF-8 bytes).`);
  }
}

/** Shared policy/lint limits; checked at startup even when no template is rendered. */
export function emailTemplateComplexityLimits(config: EmailNotificationConfig) {
  const settings = config?.settings;
  const maxNesting =
    settings?.maxTemplateNesting === undefined
      ? defaultEmailTemplateComplexityLimits.maxNesting
      : settings.maxTemplateNesting;
  const maxExpressions =
    settings?.maxTemplateExpressions === undefined
      ? defaultEmailTemplateComplexityLimits.maxExpressions
      : settings.maxTemplateExpressions;
  for (const [key, value] of Object.entries({
    maxTemplateNesting: maxNesting,
    maxTemplateExpressions: maxExpressions,
  })) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new EmailTemplateError(
        'INVALID_TEMPLATE',
        `emailnotification.settings.${key} must be a positive safe integer.`
      );
    }
  }
  return { maxNesting, maxExpressions };
}

export function hardenEmailSubject(config: EmailNotificationConfig, subject: string): string {
  validateEmailLength(config, subject, 'subject');
  // C0/C1 controls, CR/LF, DEL and Unicode line/paragraph separators.
  return Array.from(subject)
    .filter(char => {
      const code = char.codePointAt(0)!;
      return code > 31 && !(code >= 127 && code <= 159) && code !== 0x2028 && code !== 0x2029;
    })
    .join('');
}

/** Request-local policy ASTs, reused by advisory schema lint without reparsing. */
export type EmailTemplateAsts = Partial<Record<'subject' | 'body', hbs.AST.Program>>;

function validateExpressions(
  config: EmailNotificationConfig,
  source: string,
  field: 'subject' | 'body'
): hbs.AST.Program {
  const handlebars = handlebarsInstance();
  const roots = emailTemplateContextRoots(config);
  const fail = (node: hbs.AST.Node, reason: EmailTemplateDiagnostic['reason']): never => {
    const { line, column } = node.loc.start;
    throw new EmailTemplateError(
      'INVALID_TEMPLATE',
      `Email ${field}: ${reason} at line ${line}, column ${column + 1}.`,
      undefined,
      { field, reason, line, column: column + 1 }
    );
  };
  // Root checks are an authoring aid, not the data-exposure boundary. Only
  // reject paths whose resolution context is certainly the template root.
  type Frame = { certainRoot: boolean };
  const scoped = (node: hbs.AST.PathExpression) => /^(?:\.|this\b)/.test(node.original);
  const path = (node: hbs.AST.PathExpression, frames: Frame[], params: Set<string>): void => {
    let parts = node.parts;
    let certainRoot: boolean;
    if (node.data) {
      // Block params are resolved before data variables (e.g. `as |root|` shadows @root).
      if (parts[0] !== 'root' || params.has('root')) return;
      certainRoot = true;
      parts = parts.slice(1);
    } else if (node.depth === 0 && !scoped(node) && params.has(parts[0])) {
      // Block params are lexical names, never parent/current-context paths.
      return;
    } else {
      certainRoot = frames[frames.length - 1 - node.depth]?.certainRoot === true;
    }
    if (certainRoot && parts.length && !roots.has(parts[0])) fail(node, 'UNKNOWN_CONTEXT_ROOT');
  };
  const visit = (node: hbs.AST.Node, frames: Frame[], params: Set<string>): void => {
    if (['PartialStatement', 'PartialBlockStatement', 'Decorator', 'DecoratorBlock'].includes(node.type)) {
      fail(node, 'UNSUPPORTED_CONSTRUCT');
    }
    if (node.type === 'PathExpression') {
      path(node as hbs.AST.PathExpression, frames, params);
      return;
    }
    if (node.type === 'Program') {
      const program = node as hbs.AST.Program;
      const scopeParams = new Set(params);
      program.blockParams?.forEach(name => scopeParams.add(name));
      program.body.forEach(child => visit(child, frames, scopeParams));
    } else if (['MustacheStatement', 'BlockStatement', 'SubExpression'].includes(node.type)) {
      const expression = node as hbs.AST.MustacheStatement | hbs.AST.BlockStatement | hbs.AST.SubExpression;
      // Handlebars converts every literal invocation head to a single-part path,
      // including quoted names, numbers, booleans, null and undefined.
      const original = expression.path as hbs.AST.PathExpression;
      const head: hbs.AST.PathExpression =
        original.type === 'PathExpression'
          ? original
          : {
              type: 'PathExpression',
              data: false,
              depth: 0,
              parts: [String(original.original)],
              original: String(original.original),
              loc: original.loc,
            };
      // Block params are lexical values; Handlebars resolves them (with or without an
      // `@` prefix) before helpers and data variables. Only a single-part head ignores
      // its arguments: a dotted head (`as |p|` ... `p.title (x)`) still evaluates them.
      const lexicalHead = head.depth === 0 && !scoped(head) && params.has(head.parts[0]);
      const blockParam = lexicalHead && head.parts.length === 1;
      const helper =
        head.depth === 0 &&
        !head.data &&
        !scoped(head) &&
        !blockParam &&
        Object.hasOwn(handlebars.helpers, head.original);
      const invocation =
        node.type === 'SubExpression' || expression.params.length > 0 || expression.hash?.pairs.length > 0;
      if (!helper) {
        if (invocation && !lexicalHead) fail(head, 'UNKNOWN_HELPER');
        if (!lexicalHead) visit(head, frames, params);
      }
      if (!blockParam) {
        expression.params.forEach(child => visit(child, frames, params));
        expression.hash?.pairs.forEach(pair => visit(pair.value, frames, params));
      }
      if (node.type === 'BlockStatement') {
        const block = node as hbs.AST.BlockStatement;
        // Helper context semantics can't be established reliably (helpers can be
        // replaced or wrapped), so every block program and inverse is uncertain:
        // relative paths inside blocks are left to strict rendering.
        const uncertain: Frame[] = [{ certainRoot: false }];
        if (block.program) visit(block.program, uncertain, params);
        if (block.inverse) visit(block.inverse, uncertain, params);
      }
    }
  };
  const ast = handlebars.parse(source);
  visit(ast, [{ certainRoot: true }], new Set());
  return ast;
}

/** DB content is schema-checked; supplied files retain hook-specific display roots. */
export function validateEmailTemplate(
  config: EmailNotificationConfig,
  content: EmailTemplateContent,
  validateContext = true,
  parsed?: EmailTemplateAsts
): void {
  if (
    !content ||
    typeof content.subject !== 'string' ||
    !content.subject.trim() ||
    typeof content.body !== 'string' ||
    !content.body.trim() ||
    !['html', 'text'].includes(content.format)
  ) {
    throw new EmailTemplateError(
      'INVALID_TEMPLATE',
      'Email templates require non-empty subject/body and html or text format.'
    );
  }
  // Scan both fields before the first precompile/parse, including supplied files.
  const limits = emailTemplateComplexityLimits(config);
  const source = { subject: content.subject, body: content.body };
  for (const field of ['subject', 'body'] as const) {
    validateEmailLength(config, content[field], field);
    source[field] = normaliseVisual(content[field]);
    if (scanEmailTemplateComplexity(source[field], limits).exceeded) {
      throw new EmailTemplateError(
        'TOO_COMPLEX',
        'Email template exceeds the configured expression or nesting limit.',
        undefined,
        { field, reason: 'TOO_COMPLEX', line: 1, column: 1 }
      );
    }
  }
  for (const field of ['subject', 'body'] as const) {
    try {
      handlebarsPrecompile(source[field], { strict: true });
      if (validateContext) {
        const ast = validateExpressions(config, source[field], field);
        if (parsed) parsed[field] = ast;
      }
    } catch (error) {
      if (error instanceof EmailTemplateError) throw error;
      const syntax = emailSyntaxDiagnostic(source[field]);
      const diagnostic = { field, ...syntax, ...emailSyntaxSourcePosition(content[field], syntax) };
      throw new EmailTemplateError(
        'INVALID_TEMPLATE',
        `Email ${field}: ${diagnostic.reason} at line ${diagnostic.line}, column ${diagnostic.column}.`,
        undefined,
        diagnostic
      );
    }
  }
}

export function readEmailTemplateDefault(config: EmailNotificationConfig, templateId: string): ResolvedEmailTemplate {
  const definition = emailTemplateDefinition(config, templateId);
  let body: string;
  try {
    body = readFileSync(join(config.settings.templateDir, `${definition.fileName}.hbs`), 'utf8');
  } catch (error) {
    throw new EmailTemplateError(
      'MISSING_DEFAULT',
      `Cannot read supplied default for email template '${templateId}'.`,
      error
    );
  }
  const result = { ...definition, templateId, body, source: 'default' as const };
  validateEmailTemplate(config, result, false);
  return result;
}

/** Only source content participates; config aliases and file names do not. */
export function emailDefaultHash(content: EmailTemplateContent): string {
  return createHash('sha256')
    .update(JSON.stringify([content.subject, content.body, content.format]))
    .digest('hex');
}

export function emailAdminSetting(
  config: EmailNotificationConfig,
  key: 'historyMaxVersions' | 'maxPreviewContextBytes'
): number {
  const value = config?.settings?.[key] ?? (key === 'historyMaxVersions' ? 50 : 262144);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new EmailTemplateError(
      'INVALID_TEMPLATE',
      `emailnotification.settings.${key} must be a positive safe integer.`
    );
  }
  return value;
}
