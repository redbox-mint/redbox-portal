export const emailTemplateControllerName = 'EmailTemplateAdminController';
export const emailTemplateRoutes = [
  ['get', '/catalogue', 'catalogue'],
  ['get', '/schema-targets', 'schemaTargets'],
  ['get', '/context-schema', 'contextSchema'],
  ['get', '/preview-frame/:token', 'previewFrame'],
  ['get', '/preview-records', 'searchRecords'],
  ['get', '/preview-records/:oid/context', 'recordContext'],
  ['get', '/templates/:templateId', 'editor'],
  ['get', '/templates/:templateId/history', 'history'],
  ['get', '/templates/:templateId/history/:version', 'historyVersion'],
  ['put', '/templates/:templateId/draft', 'saveDraft'],
  ['delete', '/templates/:templateId/draft', 'discardDraft'],
  ['post', '/templates/:templateId/draft/from-default', 'fromDefault'],
  ['post', '/templates/:templateId/validate', 'validate'],
  ['post', '/templates/:templateId/preview', 'preview'],
  ['post', '/templates/:templateId/publish', 'publish'],
  ['post', '/templates/:templateId/reset', 'reset'],
  ['post', '/templates/:templateId/history/:version/restore', 'restore'],
] as const;
export type EmailAction = (typeof emailTemplateRoutes)[number][2];
export const emailTemplateDeclarations = emailTemplateRoutes.map(([method, path, action]) => ({
  method,
  path: '/:branding/:portal/app/email-templates' + path,
  controller: emailTemplateControllerName,
  action,
}));
