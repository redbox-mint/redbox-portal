import { FigshareAcknowledgement, FigshareApplied, FigshareArgument, FigshareCorrection, FigshareInspection,
  FigsharePreview, FigsharePreviewInput, FigshareReviewState } from './figshare-admin.models';

export interface CorrectionDetails {
  action: FigshareCorrection;
  hidden?: boolean;
  danger?: boolean;
  facts?: 'publication' | 'metadata';
  reasonKey?: string;
  workKey?: string;
  fields: readonly FigshareArgument[];
  acknowledgements: readonly FigshareAcknowledgement[];
  effect: FigshareApplied['effect'];
  argumentError?: (field: FigshareArgument, value: string) => string | null;
  validate: (preview: FigsharePreview, args?: FigsharePreviewInput['arguments']) => boolean;
  comparison: readonly {
    field: string;
    format?: 'publication' | 'presence';
    value: (state: FigshareReviewState) => string | number | boolean | null;
  }[];
}

const resumeFields = ['status', 'syncRequested', 'pendingCreation', 'pendingPublication',
  'pendingMetadata', 'fileReceipts'] as const;

export const resume: CorrectionDetails = {
  action: 'resume',
  fields: [],
  acknowledgements: [],
  effect: 'sync_queued',
  validate: preview => preview.work?.kind === 'sync' && preview.work.increment === 1 &&
    preview.nextStep === 'await_worker' && preview.after.status === 'queued' &&
    preview.after.syncRequested === preview.before.syncRequested + 1 &&
    [preview.before, preview.after].every(state => typeof state.status === 'string' &&
      Number.isSafeInteger(state.syncRequested) && Number.isSafeInteger(state.fileReceipts) &&
      typeof state.pendingCreation === 'boolean' && typeof state.pendingPublication === 'boolean' &&
      typeof state.pendingMetadata === 'boolean'),
  comparison: resumeFields.map(field => ({ field, value: state => state[field] ?? null }))
};

export function publicationReturn({ publish, summary }: FigshareInspection): CorrectionDetails {
  return {
    action: 'confirm-publication-return',
    danger: true,
    facts: 'publication',
    reasonKey: 'figshare-admin-return-reference',
    hidden: !publish || publish.outcome === 'observed' || publish.observedVersion !== null ||
      !publish.submittedAt || !summary.articleId || publish.confirmationRequired !== (publish.outcome !== 'rejected'),
    fields: [],
    acknowledgements: publish?.confirmationRequired ? ['permanentReturn'] : [],
    effect: 'publication_cleared',
    validate: ({ target, before, after, work, nextStep }) => {
      const request = before.publish;
      return !!publish && !!request && target.articleId === summary.articleId &&
        request.generation === publish.generation && request.submittedAt === publish.submittedAt &&
        request.previousVersion === publish.previousVersion && request.observedVersion === publish.observedVersion &&
        request.outcome === publish.outcome && request.confirmationRequired === publish.confirmationRequired &&
        before.status === summary.status && after.status === before.status &&
        Number.isSafeInteger(before.syncRequested) && after.syncRequested === before.syncRequested &&
        after.publish === null && work?.kind === 'none' && work.increment === 0 && nextStep === 'resume_separately';
    },
    comparison: [{ field: 'pendingPublication', format: 'publication', value: state => state.publish?.generation ?? null }]
  };
}

export function metadataSettlement({ pendingMetadata, metadata, summary }: FigshareInspection): CorrectionDetails {
  return {
    action: 'confirm-metadata-settlement',
    danger: true,
    facts: 'metadata',
    reasonKey: 'figshare-admin-settlement-reference',
    workKey: 'figshare-admin-review-work-comparison',
    hidden: !pendingMetadata || !metadata || !summary.articleId || metadata.articleId !== summary.articleId,
    fields: [],
    acknowledgements: ['workerStopped', 'providerConfirmed'],
    effect: 'sync_queued',
    validate: ({ target, before, after, work, nextStep }) => {
      const request = before.metadata;
      return !!metadata && !!request && target.articleId === summary.articleId &&
        request.articleId === metadata.articleId && request.articleId === target.articleId &&
        request.startedAt === metadata.startedAt && request.generation === metadata.generation &&
        before.status === summary.status && after.status === 'queued' && after.metadata === null &&
        Number.isSafeInteger(before.syncRequested) && Number.isSafeInteger(after.syncRequested) &&
        after.syncRequested === before.syncRequested + 1 &&
        work?.kind === 'sync' && work.increment === 1 && nextStep === 'await_worker';
    },
    comparison: [
      { field: 'pendingMetadata', format: 'presence', value: state => !!state.metadata },
      { field: 'status', value: state => state.status },
      { field: 'syncRequested', value: state => state.syncRequested }
    ]
  };
}

// Keep IDs as strings. Only article IDs have the safe integer ceiling.
export function validArticleId(id: unknown): id is string {
  return typeof id === 'string' && /^[1-9][0-9]{0,15}$/.test(id) && Number.isSafeInteger(Number(id));
}

function validOwnerId(id: unknown): id is string {
  return typeof id === 'string' && /^[1-9][0-9]{0,19}$/.test(id);
}

const bindingFields = ['articleId', 'ownerId', 'publication', 'embargoed', 'status', 'observeRequested'] as const;

export function articleBinding({ summary }: FigshareInspection, action: 'link' | 'relink'): CorrectionDetails {
  const change = action === 'relink';
  const ownerRequired = summary.ownerIdRequiredForLink;
  const checks = ['record_access', 'account_verified', 'target_verified', 'binding_exclusive'];
  const warnings = change ? ['binding_replaced', 'binding_observation_only'] : ['binding_observation_only'];
  return {
    action,
    danger: change,
    hidden: change !== (summary.articleId !== null) || typeof ownerRequired !== 'boolean',
    fields: ownerRequired ? ['articleId', 'ownerId'] : ['articleId'],
    acknowledgements: change ? ['changeBinding'] : [],
    effect: 'article_bound',
    argumentError(field, value) {
      if (field === 'ownerId') return validOwnerId(value) ? null : 'figshare-admin-binding-invalid-owner';
      if (!validArticleId(value)) return 'figshare-admin-binding-invalid-article';
      return value === summary.articleId ? 'figshare-admin-error-same-article' : null;
    },
    validate(preview, args) {
      const { target, before, after, work, nextStep } = preview;
      return target.articleId === summary.articleId && before.articleId === summary.articleId &&
        before.ownerId === summary.ownerId && before.publication === summary.publication &&
        before.embargoed === summary.embargoed && before.status === summary.status &&
        validArticleId(after.articleId) && after.articleId === args?.articleId && after.articleId !== before.articleId &&
        validOwnerId(after.ownerId) && (!ownerRequired || after.ownerId === args.ownerId) &&
        (after.publication === 'private' || after.publication === 'published') && typeof after.embargoed === 'boolean' &&
        after.status === 'synced' && Number.isSafeInteger(before.syncRequested) && before.syncRequested >= 0 &&
        after.syncRequested === before.syncRequested && work?.kind === 'observe' &&
        (work.increment === 0 || work.increment === 1) && nextStep === 'await_worker' &&
        before.observeRequested != null && Number.isSafeInteger(before.observeRequested) && before.observeRequested >= 0 &&
        Number.isSafeInteger(after.observeRequested) && after.observeRequested === before.observeRequested + work.increment &&
        preview.checks.length === checks.length && checks.every(check => preview.checks.includes(check)) &&
        preview.warnings.length === warnings.length && warnings.every(warning => preview.warnings.includes(warning));
    },
    comparison: bindingFields.map(field => ({ field, value: state => state[field] ?? null }))
  };
}

// Keep hidden definitions available for interrupted Apply lookups even after the request was cleared.
export function correctionsFor(data: FigshareInspection): readonly CorrectionDetails[] {
  return [resume, publicationReturn(data), metadataSettlement(data), articleBinding(data, 'link'), articleBinding(data, 'relink')];
}
