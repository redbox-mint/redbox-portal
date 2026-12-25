import { createEmailPreviewFrames } from '../integrations/EmailPreviewFrame';

export { EMAIL_PREVIEW_CSP, EMAIL_PREVIEW_TTL_MS } from '../integrations/EmailPreviewFrame';

// The comparison controller and CSP policy share the existing module lifetime.
export const { issueEmailPreviewFrame, readEmailPreviewFrame } = createEmailPreviewFrames();
