export * from '../integrations/EmailTemplateEditor';
export * from '../integrations/EmailTemplatePreview';
import { EmailTemplateEditor as Domain } from '../integrations/EmailTemplateEditor';

export namespace Services {
  export type EmailTemplateAdmin = Domain;
  export const EmailTemplateAdmin = Domain;
}
