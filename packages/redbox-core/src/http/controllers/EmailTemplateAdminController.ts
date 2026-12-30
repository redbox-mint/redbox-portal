import type { FastifyRequest, FastifyReply } from 'fastify';
import type {
  EmailAdminContent,
  EmailAdminErrorResponse,
  EmailAdminToken,
  EmailContextSchemaResponse,
} from '@researchdatabox/sails-ng-common';
import { defineController } from '../controllers.js';
import { requestContext } from '../context.js';
import { administratorRefusal, userFromActor } from '../actors.js';
import { emailTemplateControllerName, emailTemplateRoutes, type EmailAction } from '../emailRoutes.js';
import type { portalEmailAdmin } from '../../application/portal/email.js';
import {
  EmailTemplateError,
  EmailTemplateConflictError,
  type EmailTemplateAsts,
} from '../../integrations/EmailTemplatePolicy.js';
import { emailContextSchema, emailSchemaTargets } from '../../utilities/EmailContextSchema.js';
import { emailTemplateContextKind } from '../../utilities/EmailTemplateContextKind.js';
import { emailPreviewFrames } from '../../utilities/EmailPreviewFrame.js';
import { lintEmailTemplateSchema } from '../../utilities/EmailTemplateSchemaLint.js';
export function mapEmailTemplateAdminError(error: unknown): { status: number; body: EmailAdminErrorResponse } {
  const code = error instanceof EmailTemplateError ? error.code : 'PERSISTENCE';
  const status =
    code === 'FORBIDDEN' || code === 'UNKNOWN_BRAND'
      ? 403
      : [
            'UNKNOWN_TEMPLATE',
            'UNKNOWN_VERSION',
            'MISSING_DEFAULT',
            'UNKNOWN_RECORD_TYPE',
            'PREVIEW_FRAME_UNAVAILABLE',
          ].includes(code)
        ? 404
        : code === 'REVISION_CONFLICT'
          ? 409
          : code === 'LENGTH_LIMIT'
            ? 413
            : ['PERSISTENCE', 'SANITISATION_FAILED'].includes(code)
              ? 500
              : 400;
  const messages: Record<string, string> = {
    FORBIDDEN: 'Access denied or preview record unavailable.',
    UNKNOWN_BRAND: 'Access denied.',
    UNKNOWN_TEMPLATE: 'Unknown email template.',
    UNKNOWN_RECORD_TYPE: 'Unknown record type.',
    INVALID_SCHEMA_TARGET: 'Invalid record type or workflow stage.',
    PREVIEW_FRAME_UNAVAILABLE: 'Preview expired; render the preview again.',
    UNKNOWN_VERSION: 'Unknown email history version.',
    MISSING_DEFAULT: 'Supplied email default is unavailable.',
    REVISION_CONFLICT: 'The template changed; reload before editing.',
    LENGTH_LIMIT: 'The request exceeds an email size limit.',
    INVALID_CONTEXT: 'Preview context or search parameters are invalid.',
    INVALID_TEMPLATE:
      'Invalid template content or request parameters. Reset history cannot be restored; use the supplied default.',
    RENDER_FAILED: 'The template could not be rendered with this context.',
    SANITISATION_FAILED: 'Email HTML sanitisation is unavailable.',
    PERSISTENCE: 'Email template storage is unavailable.',
    INCOMPLETE_TRANSITION: 'This history version was not applied to the live template.',
  };
  return {
    status,
    body: {
      error: { code, message: messages[code] ?? 'Email template operation failed.' },
      diagnostics:
        error instanceof EmailTemplateError && error.diagnostic
          ? [{ code, severity: 'error', ...error.diagnostic }]
          : [],
      ...(error instanceof EmailTemplateConflictError && error.current ? { current: error.current } : {}),
    },
  };
}

type AdminInput = () => ReturnType<typeof portalEmailAdmin>;
export class EmailTemplateAdminController {
  private readonly frames = emailPreviewFrames();
  constructor(private readonly input: AdminInput) {}
  private async run(action: EmailAction, request: FastifyRequest, reply: FastifyReply) {
    reply.header('Cache-Control', 'no-store');
    try {
      const { brand: routeBrand, actor, portal } = requestContext(request);
      const brand = routeBrand.id;
      if (!actor || administratorRefusal(actor, brand))
        throw new EmailTemplateError('FORBIDDEN', 'Admin access is required.');
      const input = this.input();
      const owner = input.brand(brand);
      if (
        !owner ||
        !owner.roles.some(
          role =>
            role.name === 'Admin' &&
            actor.roles.some(held => held.brandId === brand && held.id === role.id && held.name === 'Admin')
        )
      )
        throw new EmailTemplateError('FORBIDDEN', 'Admin access is required.');
      const user = userFromActor(actor);
      const author = { id: actor.id, name: actor.name || actor.username };
      const params = request.params as Record<string, string>,
        query = request.query as Record<string, unknown>;
      const id = params.templateId;
      const { service, fields, config } = input;
      const caller = { brand: owner, user };
      const schema = (type: unknown, stage: unknown, template: unknown) =>
        emailContextSchema(input, owner, portal, caller, type, stage, template);
      const session = request.session.sessionId;
      if (!session) throw new EmailTemplateError('FORBIDDEN', 'Authenticated session required.');
      switch (action) {
        case 'catalogue':
          return { templates: await service.catalogue(brand) };
        case 'schemaTargets':
          return await emailSchemaTargets(fields, owner, caller);
        case 'contextSchema':
          return await schema(query.recordType, query.stage, query.templateId);
        case 'previewFrame': {
          // Lookup failures use the typed JSON error response, so only select HTML after a successful read.
          const html = this.frames.read(params.token, brand, actor.id, session);
          return reply.type('text/html; charset=utf-8').send(html);
        }
        case 'searchRecords':
          return await service.searchPreviewRecords(brand, user, (query.q ?? '') as string, Number(query.page ?? 1));
        case 'recordContext':
          return await service.previewContextFromRecord(
            brand,
            params.oid,
            user,
            typeof query.templateId === 'string' ? query.templateId : undefined
          );
        case 'editor':
          return await service.getEditorState(brand, id);
        case 'history':
          return { versions: await service.listHistory(brand, id) };
        case 'historyVersion':
          return await service.getHistoryVersion(brand, id, Number(params.version));
      }
      if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body))
        throw new EmailTemplateError('INVALID_TEMPLATE', 'A JSON request object is required.');
      const body = request.body as Record<string, unknown>,
        content = body.content as EmailAdminContent;
      const expected = body.expectedDraftRevision as number | null;
      const live = body.expectedLiveToken as EmailAdminToken | null;
      switch (action) {
        case 'saveDraft':
          return await service.saveDraft(brand, id, content, expected, author);
        case 'discardDraft':
          return await service.discardDraft(brand, id, expected as number);
        case 'fromDefault':
          return await service.startDraftFromDefault(brand, id, expected, author);
        case 'restore':
          return await service.restoreToDraft(brand, id, Number(params.version), expected, author);
        case 'publish':
          return await service.publish(brand, id, expected as number, live, author);
        case 'reset':
          return await service.resetToDefault(brand, id, live as EmailAdminToken, author);
        case 'validate': {
          await service.getDefault(brand, id);
          const parsed: EmailTemplateAsts = {};
          const diagnostics = service.validate(content, parsed);
          const integration = (await emailTemplateContextKind(input.configuration, brand, id)) === 'integration';
          let context: EmailContextSchemaResponse | undefined;
          if (
            (body.recordType !== undefined || body.stage !== undefined || integration) &&
            diagnostics.every(
              item => item.severity === 'warning' || (integration && item.reason === 'UNKNOWN_CONTEXT_ROOT')
            )
          ) {
            try {
              context = await schema(body.recordType, body.stage, id);
            } catch {
              // Guidance is advisory: a revoked selection must not prevent structural validation.
              // Discovery still reports the error, and no alternate schema/form is used here.
            }
          }
          // Keep the root allowlist blocking, but offer the integration schema's safe spelling suggestion.
          if (
            integration &&
            context &&
            diagnostics.some(item => item.reason === 'UNKNOWN_CONTEXT_ROOT') &&
            diagnostics.every(item => item.severity === 'warning' || item.reason === 'UNKNOWN_CONTEXT_ROOT')
          ) {
            const hints = lintEmailTemplateSchema(config, content, context.schema, true, context.precision, parsed);
            for (let index = 0; index < diagnostics.length; index++) {
              const error = diagnostics[index];
              const hint = hints.find(
                item =>
                  item.code === 'UNKNOWN_FIELD' &&
                  item.field === error.field &&
                  item.line === error.line &&
                  item.column === error.column
              );
              if (error.reason === 'UNKNOWN_CONTEXT_ROOT' && hint) diagnostics[index] = { ...hint, severity: 'error' };
            }
          }
          if (diagnostics.some(item => item.severity !== 'warning'))
            return reply
              .status(400)
              .send({ error: { code: 'INVALID_TEMPLATE', message: 'Template validation failed.' }, diagnostics });
          if (context) {
            diagnostics.push(
              ...lintEmailTemplateSchema(
                config,
                content,
                context.schema,
                context.precision === 'integration',
                context.precision,
                parsed
              )
            );
          }
          return { diagnostics };
        }

        case 'preview': {
          const result = await service.preview(
            brand,
            id,
            content,
            body.context as string,
            body.source as 'default' | 'override' | undefined
          );
          if (result.diagnostics.length)
            return reply.code(400).send({
              error: { code: result.diagnostics[0].code, message: 'Template preview failed.' },
              diagnostics: result.diagnostics,
            });
          if (typeof result.html === 'string') {
            const token = this.frames.issue(brand, actor.id, session, result.html);
            result.frameUrl =
              input.rootContext +
              '/' +
              encodeURIComponent(owner.name) +
              '/' +
              encodeURIComponent(portal) +
              '/app/email-templates/preview-frame/' +
              token;
          }
          return result;
        }
      }
    } catch (error) {
      const mapped = mapEmailTemplateAdminError(error);
      return reply.code(mapped.status).send(mapped.body);
    }
  }
  catalogue(request: FastifyRequest, reply: FastifyReply) {
    return this.run('catalogue', request, reply);
  }
  schemaTargets(request: FastifyRequest, reply: FastifyReply) {
    return this.run('schemaTargets', request, reply);
  }
  contextSchema(request: FastifyRequest, reply: FastifyReply) {
    return this.run('contextSchema', request, reply);
  }
  previewFrame(request: FastifyRequest, reply: FastifyReply) {
    return this.run('previewFrame', request, reply);
  }
  searchRecords(request: FastifyRequest, reply: FastifyReply) {
    return this.run('searchRecords', request, reply);
  }
  recordContext(request: FastifyRequest, reply: FastifyReply) {
    return this.run('recordContext', request, reply);
  }
  editor(request: FastifyRequest, reply: FastifyReply) {
    return this.run('editor', request, reply);
  }
  history(request: FastifyRequest, reply: FastifyReply) {
    return this.run('history', request, reply);
  }
  historyVersion(request: FastifyRequest, reply: FastifyReply) {
    return this.run('historyVersion', request, reply);
  }
  saveDraft(request: FastifyRequest, reply: FastifyReply) {
    return this.run('saveDraft', request, reply);
  }
  discardDraft(request: FastifyRequest, reply: FastifyReply) {
    return this.run('discardDraft', request, reply);
  }
  fromDefault(request: FastifyRequest, reply: FastifyReply) {
    return this.run('fromDefault', request, reply);
  }
  validate(request: FastifyRequest, reply: FastifyReply) {
    return this.run('validate', request, reply);
  }
  preview(request: FastifyRequest, reply: FastifyReply) {
    return this.run('preview', request, reply);
  }
  publish(request: FastifyRequest, reply: FastifyReply) {
    return this.run('publish', request, reply);
  }
  reset(request: FastifyRequest, reply: FastifyReply) {
    return this.run('reset', request, reply);
  }
  restore(request: FastifyRequest, reply: FastifyReply) {
    return this.run('restore', request, reply);
  }
}
export const emailTemplateAdminController = defineController({
  name: emailTemplateControllerName,
  actions: emailTemplateRoutes.map(([, , action]) => action),
  create: (input: AdminInput) => new EmailTemplateAdminController(input),
});
