import type { FastifyRequest, FastifyReply } from 'fastify';
import { requestContext } from '../context';
import { userFromActor } from '../actors';
import { editorFrame, editorFields, editorJson, editorFailure, editorDenied } from '../fastify/editors';
import type { EmailAdminContent, EmailAdminToken } from '@researchdatabox/sails-ng-common';
import type { portalEmailEditor, portalEmailPreview, portalEmailPreviewFrames, portalEmailSchema } from '../../application/portal/emailTemplates';
import { EmailTemplateError } from '../../integrations/EmailTemplates';
import { BrandingModel } from '../../model/storage/BrandingModel';

export interface EmailInput {
  rootContext: string;
  editor: ReturnType<typeof portalEmailEditor> & {
    getDefault(id: string, template: string): Promise<unknown>;
    checkScope(id: string, template: string): Promise<void>;
    invalidPublish(id: string, template: string, revision: unknown): Promise<never>;
  };
  preview: ReturnType<typeof portalEmailPreview>;
  frames: ReturnType<typeof portalEmailPreviewFrames>;
  schema: ReturnType<typeof portalEmailSchema>;
}

function body(req: FastifyRequest) {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body))
    throw new EmailTemplateError('INVALID_TEMPLATE', 'A JSON request object is required.');
  return editorFields(req.body);
}

function content(value: unknown): EmailAdminContent | undefined {
  const { subject, body, format } = editorFields(value);
  if (typeof subject !== 'string' || typeof body !== 'string' || (format !== 'html' && format !== 'text'))
    return;
  return { subject, body, format };
}

function revision(value: unknown) {
  // The domain checks safe integers after scope, default or history lookup.
  // Never coerce a numeric string, missing field or boolean to a valid revision.
  return typeof value === 'number' ? value : Number.NaN;
}
function optionalRevision(value: unknown) {
  return value === null ? null : revision(value);
}
function token(value: unknown): EmailAdminToken | undefined {
  const { id, revision: number } = editorFields(value);
  if (typeof id === 'string' && typeof number === 'number') return { id, revision: number };
}
function context(value: unknown) {
  if (typeof value !== 'string') throw new EmailTemplateError('INVALID_CONTEXT', 'Invalid context.');
  return value;
}
function displayName(name: unknown, username: string): string {
  if (typeof name === 'string') return name;
  if (name && typeof name === 'object') return [Reflect.get(name, 'givenName'), Reflect.get(name, 'familyName')]
    .filter(value => typeof value === 'string').join(' ');
  return username;
}

export async function emailAction(input: EmailInput,
  action: 'schemaTargets' |
    'contextSchema' |
    'previewFrame' |
    'catalogue' |
    'editor' |
    'saveDraft' |
    'discardDraft' |
    'fromDefault' |
    'validate' |
    'preview' |
    'searchRecords' |
    'recordContext' |
    'publish' |
    'reset' |
    'history' |
    'historyVersion' |
    'restore',
  req: FastifyRequest, reply: FastifyReply) {
  try {
    const query = editorFields(req.query);
    const params = editorFields(req.params);
    const session = req.session.sessionId;
    const { actor, brand: snapshot, portal } = requestContext(req);
    if (!actor || !session) return editorDenied(req, reply, action === 'previewFrame' ? 'frame' : 'email');
    const brand = Object.assign(new BrandingModel(), snapshot);
    const user = userFromActor(actor);
    const caller = { brand, user, portal };
    const request = { brand, portal, caller };
    const author = { id: actor.id, name: actor.displayName ?? displayName(actor.name, actor.username) };
    const id = brand.id;
    const template = String(params.templateId ?? '');
    const { editor, schema, preview, frames } = input;
    async function checkedContent(value: unknown) {
      const dto = content(value);
      if (dto) return dto;
      await editor.checkScope(id, template);
      throw new EmailTemplateError('INVALID_TEMPLATE', 'Invalid content.');
    }
    let result: unknown;
    switch (action) {
      case 'schemaTargets':
        result = await schema.schemaTargets(request);
        break;
      case 'contextSchema':
        result = await schema.contextSchema(request, query.recordType, query.stage, query.templateId);
        break;
      case 'previewFrame': {
        const html = frames.readEmailPreviewFrame(String(params.token), id, actor.id, session);
        return editorFrame(req, reply, html);
      }
      case 'catalogue':
        result = { templates: await editor.catalogue(id) };
        break;
      case 'editor':
        result = await editor.getEditorState(id, template);
        break;
      case 'saveDraft': {
        const data = body(req);
        result = await editor.saveDraft(id, template, await checkedContent(data.content),
          optionalRevision(data.expectedDraftRevision), author);
        break;
      }
      case 'discardDraft':
        result = await editor.discardDraft(id, template, revision(body(req).expectedDraftRevision));
        break;
      case 'fromDefault':
        result = await editor.startDraftFromDefault(id, template, optionalRevision(body(req).expectedDraftRevision), author);
        break;
      case 'validate': {
        const { blocking, diagnostics } = await schema.validate(request, template, () => body(req));
        if (blocking) {
          return editorJson(req, reply, { error: { code: 'INVALID_TEMPLATE', message: 'Template validation failed.' }, diagnostics }, 400);
        }
        result = { diagnostics };
        break;
      }
      case 'preview': {
        const data = body(req);
        const dto = await checkedContent(data.content);
        if (typeof data.context !== 'string' ||
            (data.source !== undefined && data.source !== 'default' && data.source !== 'override')) {
          await editor.checkScope(id, template);
          editor.validate(dto);
          throw new EmailTemplateError('INVALID_CONTEXT', 'Invalid preview parameters.');
        }
        const rendered = await preview.preview(id, template, dto, data.context, data.source);
        if (rendered.diagnostics.length) {
          return editorJson(req, reply, { error: { code: rendered.diagnostics[0].code, message: 'Template preview failed.' },
            diagnostics: rendered.diagnostics }, 400);
        }
        if (typeof rendered.html === 'string') {
          const token = frames.issueEmailPreviewFrame(id, actor.id, session, rendered.html);
          const segments = [...input.rootContext.split('/'), brand.name, portal].filter(Boolean).map(encodeURIComponent);
          result = { ...rendered, frameUrl: '/' + segments.join('/') + '/app/email-templates/preview-frame/' + token };
        } else result = rendered;
        break;
      }
      case 'searchRecords':
        result = await preview.searchPreviewRecords(id, user, context(query.q ?? ''),
          query.page === undefined ? 1 : Number(query.page));
        break;
      case 'recordContext':
        result = await preview.previewContextFromRecord(id, String(params.oid), user,
          typeof query.templateId === 'string' ? query.templateId : undefined);
        break;
      case 'publish': {
        const data = body(req);
        const live = data.expectedLiveToken === null ? null : token(data.expectedLiveToken);
        if (typeof data.expectedDraftRevision !== 'number' || live === undefined)
          await editor.invalidPublish(id, template, data.expectedDraftRevision);
        else result = await editor.publish(id, template, data.expectedDraftRevision, live, author);
        break;
      }
      case 'reset': {
        const expected = body(req).expectedLiveToken;
        const live = token(expected);
        if (!live) {
          if (expected) await editor.getDefault(id, template);
          throw new EmailTemplateError('INVALID_TEMPLATE', 'Invalid live token.');
        }
        result = await editor.resetToDefault(id, template, live, author);
        break;
      }
      case 'history':
        result = { versions: await editor.listHistory(id, template) };
        break;
      case 'historyVersion':
        result = await editor.getHistoryVersion(id, template, Number(params.version));
        break;
      case 'restore':
        result = await editor.restoreToDraft(id, template, Number(params.version),
          optionalRevision(body(req).expectedDraftRevision), author);
        break;
    }
    return editorJson(req, reply, result);
  } catch (error) {
    return editorFailure(req, reply, action === 'previewFrame' ? 'frame' : 'email', error);
  }
}
