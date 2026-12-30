import trimEnd from 'lodash/trimEnd.js';
import type { RouteDeclaration } from './fastify/routes.js';

export const FORM_PREVIEW_PAGE = '/admin/form-config/preview';
export const FORM_PREVIEW_HEADER = 'x-redbox-form-preview';

const previewReadAllowList = {
  getOrHeadPaths: [
    // Draft snapshot and record form bootstrap resources.
    /\/admin\/form-config\/(?:preview\/?|draft-preview\/[a-f0-9-]{36}\/(?:config|sample|compiled))$/i,
    /\/(?:csrfToken|dynamic\/apiClientConfig|locales\/[\w-]+\/translation\.json)$/,
    /\/(?:angular\/form\/browser\/(?:[\w.-]+\.(?:js|css)|media\/[\w.-]+)|styles\/(?:style\.min|theme)\.css|js\/(?:[0-9]+\.)?index\.bundle\.js|images\/[\w.-]+|fonts\/[\w.-]+)$/,
  ],
  // Match the declared GET endpoints for browsing a stored checkbox tree.
  // Flat choices are compiled into the snapshot. Search endpoints, including
  // vocabulary entries used by typeahead, are outside this allow-list.
  getRoutes: new Set([
    '/:branding/:portal/vocab/:vocabIdOrSlug/children',
    '/:branding/:portal/vocab/:vocabIdOrSlug/expandPath',
  ]),
};

export function isFormPreviewPage(pathname: string): boolean {
  return trimEnd(pathname, '/').endsWith(FORM_PREVIEW_PAGE);
}

type PreviewHeaders = { referer?: string; [name: string]: unknown };

function hasPreviewContext(headers: PreviewHeaders): boolean {
  const referrer = headers.referer && URL.parse(headers.referer);
  return headers[FORM_PREVIEW_HEADER] !== undefined || (!!referrer && isFormPreviewPage(referrer.pathname));
}

export function isFormPreviewWrite(method: string, headers: PreviewHeaders): boolean {
  return method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && hasPreviewContext(headers);
}

export function isFormPreviewBlockedRead(
  method: string,
  path: string,
  route: RouteDeclaration | undefined,
  headers: PreviewHeaders
): boolean {
  if ((method !== 'GET' && method !== 'HEAD') || !hasPreviewContext(headers)) return false;
  if (
    method === 'GET' &&
    route?.controller === 'FormVocabularyController' &&
    previewReadAllowList.getRoutes.has(route.path)
  ) {
    return false;
  }
  return !previewReadAllowList.getOrHeadPaths.some(pattern => pattern.test(path));
}
