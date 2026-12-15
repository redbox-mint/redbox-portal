import { FigshareAcknowledgement, FigshareApplied, FigshareArgument, FigshareCorrection, FigshareInspection,
  FigsharePreview, FigshareReviewState } from './figshare-admin.models';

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
  validate: (preview: FigsharePreview) => boolean;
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

// Keep hidden definitions available for interrupted Apply lookups even after the request was cleared.
export function correctionsFor(data: FigshareInspection): readonly CorrectionDetails[] {
  return [resume, publicationReturn(data), metadataSettlement(data)];
}
