import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  translationAdminControllerName,
  translationTarget,
  translationExportQuery,
  translationDisplayNameBody,
  revertTranslationBody,
  translationImportBody,
  translationImportApplyBody,
} from '../../api-routes/groups/admin-translation.js';
import { BrandingModel } from '../../model/storage/BrandingModel.js';
import { TranslationImportError, type I18nEntries } from '../../translations/I18nEntries.js';
import { integrationAdministratorPrelude } from '../actions/integrationGuard.js';
import { jsonResult, type ReferenceResult } from '../actions/reference.js';
import { apiNoCacheHeaders } from '../apiResponses.js';
import { defineController } from '../controllers.js';
import { readAction } from '../fastify/readActions.js';

const actions = [
  'languageSummaries',
  'editorEntries',
  'exportBundle',
  'revertEntry',
  'updateDisplayName',
  'previewImport',
  'applyImport',
] as const;
type Action = (typeof actions)[number];
type Entries = () => Pick<I18nEntries, Action>;
const invalid = () => jsonResult({ message: 'Invalid translation request' }, 400, apiNoCacheHeaders);
const result = (data: unknown, headers = {}): ReferenceResult =>
  data == null
    ? jsonResult({ message: 'Bundle or default key not found' }, 404, apiNoCacheHeaders)
    : jsonResult(data, 200, { ...apiNoCacheHeaders, ...headers });

export class TranslationAdminController {
  constructor(private readonly entries: Entries) {}

  languageSummaries(request: FastifyRequest, reply: FastifyReply) {
    return this.run('languageSummaries', request, reply);
  }
  editorEntries(request: FastifyRequest, reply: FastifyReply) {
    return this.run('editorEntries', request, reply);
  }
  exportBundle(request: FastifyRequest, reply: FastifyReply) {
    return this.run('exportBundle', request, reply);
  }
  revertEntry(request: FastifyRequest, reply: FastifyReply) {
    return this.run('revertEntry', request, reply);
  }
  updateDisplayName(request: FastifyRequest, reply: FastifyReply) {
    return this.run('updateDisplayName', request, reply);
  }
  previewImport(request: FastifyRequest, reply: FastifyReply) {
    return this.run('previewImport', request, reply);
  }
  applyImport(request: FastifyRequest, reply: FastifyReply) {
    return this.run('applyImport', request, reply);
  }

  private run(action: Action, request: FastifyRequest, reply: FastifyReply) {
    return readAction(
      request,
      reply,
      async facts => {
        const refusal = integrationAdministratorPrelude(facts);
        if (refusal) return refusal;
        if (
          request.headers.authorization !== undefined ||
          request.session?.get('passport')?.user !== facts.context.actor!.id
        )
          return jsonResult({ message: 'Administrator session required' }, 403, apiNoCacheHeaders);
        const service = this.entries();
        const brand = Object.assign(new BrandingModel(), facts.context.brand);
        if (action === 'languageSummaries') return result(await service.languageSummaries(brand));
        const target = translationTarget.safeParse(facts.params);
        if (!target.success) return invalid();
        const { locale, namespace } = target.data;
        // Validate the original envelope too. Contract extraction can omit undeclared fields.
        switch (action) {
          case 'editorEntries':
            return result(await service.editorEntries(brand, locale, namespace));
          case 'exportBundle': {
            const query = translationExportQuery.safeParse(facts.query);
            if (!query.success) return invalid();
            return result(await service.exportBundle(brand, locale, namespace, query.data.overridesOnly === 'true'), {
              'Content-Disposition': `attachment; filename="translations-${locale}-${namespace}.json"`,
              'X-Content-Type-Options': 'nosniff',
            });
          }
          case 'revertEntry': {
            const body = revertTranslationBody.safeParse(facts.body);
            return body.success
              ? result(await service.revertEntry(brand, locale, namespace, body.data.key))
              : invalid();
          }
          case 'updateDisplayName': {
            const body = translationDisplayNameBody.safeParse(facts.body);
            return body.success
              ? result(await service.updateDisplayName(brand, locale, namespace, body.data.displayName))
              : invalid();
          }
          case 'previewImport': {
            const body = translationImportBody.safeParse(facts.body);
            return body.success
              ? result(await service.previewImport(brand, locale, namespace, body.data.json, body.data.keepUnknown))
              : invalid();
          }
          case 'applyImport': {
            const body = translationImportApplyBody.safeParse(facts.body);
            if (!body.success) return invalid();
            const { json, keepUnknown, previewToken } = body.data;
            return result(await service.applyImport(brand, locale, namespace, json, keepUnknown, previewToken));
          }
        }
      },
      (_facts, error) => {
        if (error instanceof TranslationImportError)
          return jsonResult({ message: error.message }, error.status, apiNoCacheHeaders);
        throw error;
      }
    );
  }
}

export const translationAdminController = defineController({
  name: translationAdminControllerName,
  actions,
  create: (entries: Entries) => new TranslationAdminController(entries),
});
