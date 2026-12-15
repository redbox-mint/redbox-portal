import { FigshareAcknowledgement, FigshareApplied, FigshareArgument, FigshareCorrection, FigshareInspection,
  FigsharePreview, FigshareReviewState } from './figshare-admin.models';

export interface CorrectionDetails {
  action: FigshareCorrection;
  hidden?: boolean;
  fields: readonly FigshareArgument[];
  acknowledgements: readonly FigshareAcknowledgement[];
  effect: FigshareApplied['effect'];
  validate: (preview: FigsharePreview) => boolean;
  comparison: readonly {
    field: string;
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
    comparison: [{ field: 'pendingPublication', value: state => state.publish?.generation ?? null }]
  };
}

// Keep hidden definitions available for interrupted Apply lookups even after the request was cleared.
export function correctionsFor(data: FigshareInspection): readonly CorrectionDetails[] {
  return [resume, publicationReturn(data)];
}
