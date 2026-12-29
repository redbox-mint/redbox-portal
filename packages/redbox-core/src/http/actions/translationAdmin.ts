import {
  translationTarget, translationDisplayNameBody, revertTranslationBody,
  translationImportBody, translationImportApplyBody, translationImportMaxBytes,
} from '../../api-routes/groups/admin-translation';
import { BrandingModel } from '../../model/storage/BrandingModel';
import type { I18nEntries, TranslationImportError } from '../../translations/I18nEntries';
import { apiNoCacheHeaders } from '../apiResponses';
import { jsonResult, type ReferenceRequest } from './reference';

const headers = { ...apiNoCacheHeaders, 'Cache-Control': 'private, no-store' };
export interface TranslationAdminInput {
  entries: Pick<I18nEntries, 'languageSummaries' | 'editorEntries' | 'updateDisplayName' | 'revertEntry' |
    'previewImport' | 'applyImport' | 'exportBundle'>;
  importError: typeof TranslationImportError;
}
export function translationFailure(status: number) {
  const messages: Record<number, string> = {
    400: 'Invalid translation request', 403: 'Brand Admin permission required',
    404: 'Bundle or default key not found', 409: 'Preview is stale, preview again', 413: 'Translation request too large',
  };
  return jsonResult({ message: messages[status] ?? 'Unable to process translation request' }, status, headers);
}

export async function translateAdministration(input: TranslationAdminInput, action: string, req: ReferenceRequest) {
  const brand = Object.assign(new BrandingModel(), req.context.brand);
  if (action === 'languageSummaries') {
    return jsonResult(await input.entries.languageSummaries(brand), 200, headers);
  }
  const target = translationTarget.safeParse(req.params);
  if (!target.success) return translationFailure(400);
  const { locale, namespace } = target.data;
  let result: unknown;
  switch (action) {
    case 'editorEntries':
      result = await input.entries.editorEntries(brand, locale, namespace);
      break;
    case 'updateDisplayName': {
      const body = translationDisplayNameBody.safeParse(req.body);
      if (!body.success) return translationFailure(400);
      result = await input.entries.updateDisplayName(brand, locale, namespace, body.data.displayName);
      break;
    }
    case 'revertEntry': {
      const body = revertTranslationBody.safeParse(req.body);
      if (!body.success) return translationFailure(400);
      result = await input.entries.revertEntry(brand, locale, namespace, body.data.key);
      break;
    }
    case 'exportBundle': {
      const { overridesOnly } = req.query;
      if (Object.keys(req.query).some(key => key !== 'overridesOnly') ||
          (overridesOnly !== undefined && overridesOnly !== 'true' && overridesOnly !== 'false')) return translationFailure(400);
      result = await input.entries.exportBundle(brand, locale, namespace, overridesOnly === 'true');
      if (result) return jsonResult(result, 200, { ...headers, 'Content-Disposition': `attachment; filename="translations-${locale}-${namespace}.json"`,
        'X-Content-Type-Options': 'nosniff' });
      break;
    }
    case 'previewImport':
    case 'applyImport': {
      if (req.body && typeof req.body === 'object' && 'json' in req.body && typeof req.body.json === 'string' && Buffer.byteLength(req.body.json, 'utf8') > translationImportMaxBytes)
        return translationFailure(413);
      const body = (action === 'applyImport' ? translationImportApplyBody : translationImportBody).safeParse(req.body);
      if (!body.success) return translationFailure(400);
      const { json, keepUnknown } = body.data;
      try {
        result = 'previewToken' in body.data && typeof body.data.previewToken === 'string'
          ? await input.entries.applyImport(brand, locale, namespace, json, keepUnknown, body.data.previewToken)
          : await input.entries.previewImport(brand, locale, namespace, json, keepUnknown);
      } catch (error) {
        if (error instanceof input.importError && [400, 404, 409, 413].includes(error.status)) return translationFailure(error.status);
        return translationFailure(500);
      }
      break;
    }
    default: return translationFailure(500);
  }
  if (result == null) return translationFailure(404);
  return jsonResult(result, 200, headers);
}
