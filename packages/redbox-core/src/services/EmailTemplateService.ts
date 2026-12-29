export * from '../integrations/EmailTemplates';
export * from '../integrations/EmailTemplateLifecycle';
export type { EmailHistoryRow } from '../persistence/email/EmailRepository';
import { EmailTemplateLifecycle as Domain } from '../integrations/EmailTemplateLifecycle';

export namespace Services {
  export type EmailTemplates = Domain;
  export const EmailTemplates = Domain;
}
