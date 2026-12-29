import { defineApiRoute } from './define';
import { type AuthRuleLike, resolveRouteExtensions } from './helpers';
import { ApiOpenApiMetadata, ApiRequestDefinition, HttpMethod } from './types';

export function apiRoute(
  method: HttpMethod,
  path: string,
  controller: string,
  action: string,
  request?: ApiRequestDefinition,
  metadata: ApiOpenApiMetadata = {},
  authRules?: readonly AuthRuleLike[]
) {
  const extensions = resolveRouteExtensions(path, metadata?.extensions, authRules);

  return defineApiRoute({
    method,
    path,
    controller,
    action,
    request,
    tags: metadata.tags,
    summary: metadata.summary ?? `${controller}.${action}`,
    description: metadata.description,
    operationId: metadata.operationId,
    responses: metadata.responses,
    includeDefaultResponses: metadata.includeDefaultResponses,
    security: metadata.security ?? [{ bearerAuth: [] }],
    extensions,
    csrf: false,
  });
}
