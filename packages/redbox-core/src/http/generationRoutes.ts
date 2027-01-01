const definitions = [
  ['post', '/generation/launch', 'launch'],
  ['get', '/generation/runs/:id', 'getRun'],
  ['post', '/generation/runs/:id/documents', 'addDocument'],
  ['delete', '/generation/runs/:id/documents/:documentId', 'removeDocument'],
  ['post', '/generation/runs/:id/execute', 'execute'],
  ['post', '/generation/runs/:id/cancel', 'cancel'],
  ['post', '/generation/runs/:id/commit', 'commit'],
  ['get', '/record/:oid/generation-provenance', 'getProvenance'],
  ['post', '/generation/provenance/:id/review', 'reviewProvenance'],
] as const;
export const generationRoutes = definitions.map(([method, path, action]) => ({
  method,
  path: '/:branding/:portal' + path,
  controller: 'GenerationController',
  action,
}));
export const generationUploadRoute = generationRoutes.find(route => route.action === 'addDocument')!;
