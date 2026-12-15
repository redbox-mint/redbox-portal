import { FigshareAcknowledgement, FigshareApplied, FigshareArgument, FigshareCorrection,
  FigsharePreview, FigshareReviewState } from './figshare-admin.models';

export interface CorrectionDetails {
  action: FigshareCorrection;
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

// Inspection can also describe CLI actions. Only offer registered web corrections.
export const corrections: readonly CorrectionDetails[] = [resume];
