import type { GenerationExecuteRequest as Execution } from '@researchdatabox/sails-ng-common';
import type { portalGenerationLaunch } from '../../application/portal/generationLaunch';
import type { PathRules } from '../../authorization/PathRules';
import { GenerationError, GENERATION_ERROR_CODES } from '../../model/generation';
import type { Upload } from '../../services/generation/documentChanges';
import type { HttpRequestContext } from '../context';
import type { generationLaunchRoutes } from '../mutationRoutes';
export type GenerationAction = typeof generationLaunchRoutes[number]['action'];
export interface GenerationInput {
  generation: ReturnType<typeof portalGenerationLaunch>;
  pathRules: Pick<PathRules, 'getRulesFromPath' | 'canRead' | 'canWrite'>;
}

function invalid(): never {
  throw new GenerationError('GENERATION_REQUEST_INVALID', 'Invalid generation parameters');
}

export function identifier(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 200 || value.trim() !== value || /[/?#\\]/.test(value)) invalid();
  return value;
}

function shape(value: unknown, keys?: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      (keys && Object.keys(value).some(key => !keys.includes(key)))) invalid();
}

// Profile identifiers are JSON values, not URL segments. Preserve exact pinned spelling.
function profileId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) invalid();
  return value;
}

function execution(body: unknown): Execution {
  shape(body, ['answers', 'sourceOid', 'targetForm', 'targetDraft', 'documentIds', 'documentsReviewed', 'documentNotes']);
  shape(body.targetForm, ['recordType', 'formName', 'mode']);
  shape(body.targetDraft);
  const { targetForm, answers, sourceOid, documentIds, documentsReviewed, documentNotes } = body;
  if (targetForm.mode !== 'create' || !Array.isArray(answers) ||
      (documentsReviewed !== undefined && typeof documentsReviewed !== 'boolean') ||
      (documentNotes !== undefined && (typeof documentNotes !== 'string' || documentNotes.length > 2000)) ||
      (documentIds !== undefined && (!Array.isArray(documentIds) || new Set(documentIds).size !== documentIds.length))) invalid();
  const reviewed = answers.map(answer => {
    shape(answer, ['id', 'value']);
    const { value } = answer;
    if (value != null && typeof value !== 'string' && typeof value !== 'boolean' &&
        !(Array.isArray(value) && value.every(item => typeof item === 'string'))) invalid();
    return { id: profileId(answer.id), value: value === undefined ? null : value };
  });
  if (new Set(reviewed.map(answer => answer.id)).size !== reviewed.length) invalid();
  return {
    answers: reviewed, targetDraft: body.targetDraft,
    targetForm: { recordType: profileId(targetForm.recordType), mode: 'create',
      ...(targetForm.formName === undefined ? {} : { formName: profileId(targetForm.formName) }) },
    sourceOid: sourceOid == null ? sourceOid : identifier(sourceOid),
    documentIds: documentIds?.map(identifier), documentsReviewed, documentNotes,
  };
}

function receipt(body: unknown) {
  shape(body, ['targetOid', 'candidateDigest', 'appliedFieldIds', 'reviewedFieldIds']);
  const { targetOid, candidateDigest, appliedFieldIds, reviewedFieldIds } = body;
  if (typeof candidateDigest !== 'string' || !/^[a-f0-9]{64}$/.test(candidateDigest) ||
      !Array.isArray(appliedFieldIds) || appliedFieldIds.length > 100 ||
      !Array.isArray(reviewedFieldIds) || reviewedFieldIds.length > 100) invalid();
  const applied = appliedFieldIds.map(profileId);
  const reviewed = reviewedFieldIds.map(profileId);
  const ids = new Set(applied);
  if (ids.size !== applied.length || new Set(reviewed).size !== reviewed.length ||
      reviewed.some(id => !ids.has(id))) invalid();
  return { targetOid: identifier(targetOid), candidateDigest, appliedFieldIds: applied, reviewedFieldIds: reviewed };
}

export interface GenerationFacts {
  context: HttpRequestContext;
  params: Record<string, unknown>;
  body: unknown;
  path: string;
  browser(): boolean;
  branding(): unknown;
  portal(): unknown;
}
export function generationFailure(error: unknown, v2: boolean, status?: number) {
  const code = error instanceof GenerationError && GENERATION_ERROR_CODES.includes(error.code)
    ? error.code : 'GENERATION_PROVIDER_UNAVAILABLE';
  const safe = new GenerationError(code, 'Generation failed', error instanceof GenerationError && error.retryable === true);
  const value = safe.toSafeJSON();
  return { status: status ?? safe.status, body: v2
    ? { errors: [{ code, detail: value.messageKey }], meta: {} } : { error: value } };
}
export function generationAccess(req: GenerationFacts, input: Pick<GenerationInput, 'pathRules'>, action: GenerationAction, id?: string) {
  const context = req.context;
  const { actor, brand, portal } = context;
  const rules = input.pathRules;
  const path = '/' + brand.name + '/' + portal + '/generation/' + (id ? 'runs/' + encodeURIComponent(id) : 'launch');
  const mutation = action !== 'launch' && action !== 'getRun' && action !== 'getProvenance';
  const check = () => {
    const matched = rules.getRulesFromPath(mutation || action === 'getProvenance' ? req.path : path, brand);
    if (!actor || !actor.roles.length || actor.roles.some(role => role.brandId !== brand.id) || !req.browser() ||
        !brand.name || brand.name !== req.params.branding || portal !== req.params.portal ||
        req.branding() !== brand.name || req.portal() !== portal || !matched?.length ||
        !(id && !mutation ? rules.canRead(matched, actor.roles, brand.name) : rules.canWrite(matched, actor.roles, brand.name)))
      throw new GenerationError('GENERATION_SOURCE_FORBIDDEN', 'Access denied');
  };
  check();
  return check;
}

export async function runGeneration(req: GenerationFacts, input: GenerationInput, action: GenerationAction,
  signal: AbortSignal, receive: (limit: number) => Promise<Upload>) {
  const send = (data: unknown, status = 200) => {
    if (signal.aborted) throw new GenerationError('GENERATION_PROVIDER_UNAVAILABLE', 'Operation interrupted');
    return { data, status };
  };
  const id = action === 'launch' ? undefined : identifier(action === 'getProvenance' ? req.params.oid : req.params.id);
  const documentId = action === 'removeDocument' ? identifier(req.params.documentId) : undefined;
  if (action !== 'launch' && action !== 'getRun' && action !== 'getProvenance' &&
      (!id || !/^[a-z0-9_-]+$/i.test(id) || (documentId && !/^[a-z0-9_-]+$/i.test(documentId)))) invalid();
  const check = generationAccess(req, input, action, id);
  const body = req.body;
  let key: string | undefined, source: string | undefined;
  if (!id) {
    shape(body, ['bindingKey', 'sourceOid']);
    if (typeof body.bindingKey !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(body.bindingKey)) invalid();
    key = identifier(body.bindingKey);
    source = body.sourceOid === undefined ? undefined : identifier(body.sourceOid);
  }
  const executeInput = action === 'execute' ? execution(body) : undefined;
  const commitInput = action === 'commit' ? receipt(body) : undefined;
  if (action === 'cancel' || action === 'reviewProvenance') shape(body, []);
  const service = input.generation(req.context, signal, check);
  switch (action) {
    case 'launch': return send(await service.launch(key!, source), 201);
    case 'addDocument': return send(await service.addDocument(id!, receive), 201);
    case 'removeDocument': return send(await service.removeDocument(id!, documentId!));
    case 'execute': return send(await service.execute(id!, executeInput!), 202);
    case 'cancel': return send(await service.cancel(id!));
    case 'commit': return send(await service.commit(id!, commitInput!));
    case 'getProvenance': return send(await service.getProvenance(id!));
    case 'reviewProvenance': return send(await service.reviewProvenance(id!));
    case 'getRun': return send(await service.getRun(id!));
  }
}
