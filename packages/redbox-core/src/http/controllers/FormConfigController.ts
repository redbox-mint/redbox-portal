import type { FastifyReply, FastifyRequest } from 'fastify';
import { defineController } from '../controllers.js';
import { referenceRead } from '../fastify/referenceReads.js';
import { jsonResult, referenceData, referenceErrors, type ReferenceRequest } from '../actions/reference.js';
import { apiNoCacheHeaders } from '../apiResponses.js';
import { FormConfigEditorError, type FormConfigEditor } from '../../forms/FormConfigEditor.js';
import { formObject } from '../../forms/FormConfigLint.js';
import type { TemplateCompileInput } from '@researchdatabox/sails-ng-common';

export interface FormConfigControllerInput {
  readonly formConfig: FormConfigEditor;
  renderDraftTemplates?(brand: string, portal: string, entries: TemplateCompileInput[]): string;
}

export class FormConfigController {
  constructor(private readonly input: FormConfigControllerInput) {}

  list(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, facts => this.input.formConfig.list(facts.context.brand));
  }

  get(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, (facts, name, locale) =>
      this.input.formConfig.get(facts.context.brand, name, locale)
    );
  }

  validate(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, (facts, name, locale, body) =>
      this.input.formConfig.validate(facts.context.brand, name, body.configuration, locale, body.arrangement)
    );
  }

  prepareDraftPreview(request: FastifyRequest, reply: FastifyReply) {
    return this.run(
      request,
      reply,
      (facts, name, locale, body) => {
        const { mode, role, additionalRoles, sample, configuration } = body;
        if (mode !== 'edit' && mode !== 'view') throw new FormConfigEditorError(400, 'Choose edit or view mode.');
        const { brand, portal } = facts.context;
        return this.input.formConfig.prepareDraftPreview(
          brand,
          portal,
          previewSession(request),
          name,
          configuration,
          mode,
          [String(role), ...(Array.isArray(additionalRoles) ? additionalRoles : [])],
          sample,
          locale
        );
      },
      'draft'
    );
  }

  draftPreviewConfig(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, async facts => this.draftSnapshot(request, facts).configuration, 'draft');
  }

  draftPreviewSample(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, async facts => this.draftSnapshot(request, facts).sample, 'draft');
  }

  draftPreviewCompiled(request: FastifyRequest, reply: FastifyReply) {
    return this.run(
      request,
      reply,
      async facts => {
        const { brand, portal } = facts.context;
        const { templates } = this.draftSnapshot(request, facts);
        if (!this.input.renderDraftTemplates) throw new FormConfigEditorError(404, 'The record form is unavailable.');
        return this.input.renderDraftTemplates(brand.name!, portal, templates);
      },
      'compiled'
    );
  }

  private draftSnapshot(request: FastifyRequest, facts: ReferenceRequest) {
    const { brand, portal } = facts.context;
    return this.input.formConfig.getDraftPreview(brand.id, portal, previewSession(request), String(facts.params.token));
  }

  test(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, (facts, name, locale, body) =>
      this.input.formConfig.test(
        facts.context.brand,
        name,
        {
          configuration: body.configuration,
          metadata: body.metadata,
          recordType: String(body.recordType),
          role: String(body.role),
          additionalRoles: Array.isArray(body.additionalRoles) ? body.additionalRoles : undefined,
          operation: typeof body.operation === 'string' ? body.operation : undefined,
          stage: typeof body.stage === 'string' ? body.stage : undefined,
          targetStep: typeof body.targetStep === 'string' ? body.targetStep : undefined,
        },
        locale
      )
    );
  }

  save(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, (facts, name, locale, body) =>
      this.input.formConfig.save(facts.context.brand, name, String(body.expectedRevision), body.configuration, locale)
    );
  }

  reset(request: FastifyRequest, reply: FastifyReply) {
    return this.run(request, reply, (facts, name, locale, body) =>
      this.input.formConfig.reset(facts.context.brand, name, String(body.expectedRevision), locale)
    );
  }

  private run(
    request: FastifyRequest,
    reply: FastifyReply,
    action: (facts: ReferenceRequest, name: string, locale: string, body: Record<string, unknown>) => Promise<unknown>,
    previewResponse?: 'draft' | 'compiled'
  ) {
    return referenceRead(
      request,
      reply,
      async (facts, valid) => {
        if (!facts.context.actor?.roles.some(role => role.name === 'Admin'))
          return referenceErrors(facts, 403, [{ detail: 'The Admin role is required.' }]);
        const locale = typeof valid.query.locale === 'string' ? valid.query.locale : 'en';
        if (!/^[A-Za-z0-9_-]{1,40}$/.test(locale)) throw new FormConfigEditorError(400, 'Invalid locale.');
        const name = typeof valid.params.name === 'string' ? valid.params.name : '';
        const result = await action(facts, name, locale, formObject(valid.body) ? valid.body : {});
        const headers = previewResponse ? { 'Cache-Control': 'no-store, private' } : {};
        return previewResponse === 'compiled'
          ? {
              kind: 'text',
              status: 200,
              body: result,
              headers: {
                ...apiNoCacheHeaders,
                ...headers,
                'Content-Type': 'text/javascript',
                'X-Content-Type-Options': 'nosniff',
              },
            }
          : referenceData(facts, result, headers);
      },
      (facts, error) => {
        if (!(error instanceof FormConfigEditorError)) throw error;
        const response = referenceErrors(facts, error.status, [{ detail: error.message }]);
        if (!error.findings.length || !formObject(response.body)) return response;
        return jsonResult({ ...response.body, meta: { findings: error.findings } }, response.status, apiNoCacheHeaders);
      }
    );
  }
}

function previewSession(request: FastifyRequest): string {
  const id = request.session?.sessionId;
  if (!id) throw new FormConfigEditorError(404, 'This preview needs an administrator session.');
  return id;
}

export const formConfigController = defineController({
  name: 'webservice/FormConfigController',
  actions: ['list', 'get', 'validate', 'test', 'save', 'reset'],
  create: (input: FormConfigControllerInput) => new FormConfigController(input),
});

export const browserFormConfigController = defineController({
  ...formConfigController,
  name: 'FormConfigController',
  actions: [
    ...formConfigController.actions,
    'prepareDraftPreview',
    'draftPreviewConfig',
    'draftPreviewSample',
    'draftPreviewCompiled',
  ],
});
