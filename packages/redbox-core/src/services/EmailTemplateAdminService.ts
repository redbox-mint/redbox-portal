import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { StorageService } from '../StorageService';
import { EmailTemplateEditor } from '../integrations/EmailTemplateEditor';
import { EmailTemplatePreview, filterEmailPreviewContext as filterContext } from '../integrations/EmailTemplatePreview';
import { Services as TemplateServices, emailTemplateContextRoots } from './EmailTemplateService';
import { integrationConfig } from '../utilities/EmailTemplateContextKind';

export function filterEmailPreviewContext(value: unknown, roots = emailTemplateContextRoots()): Record<string, unknown> {
  return filterContext(value, roots);
}

// Install both layers on the comparison receiver. Hook overrides and globals
// are resolved at call time, including when the host starts after construction.
class EditorAdapter extends TemplateServices.EmailTemplates {
  constructor(logger?: ILogger) {
    super(logger);
    Object.assign(this, new EmailTemplatePreview(this.lifecycle, {
      integrationConfig,
      cleanupFailed: () => this.updateChronicle({ emailPublishedDraftCleanup: 'failed' }, [], 'warn'),
    }, {
      brand: id => BrandingService.getBrandById(id),
      records: () => RecordsService,
      storage: () => sails.services[sails.config.storage.serviceName] as unknown as StorageService,
      email: () => EmailService,
      sanitizeEmail: (body, removals) => DomSanitizerService.sanitizeEmail(body, removals),
      label: type => sails.config.recordtype?.[type]?.labels?.name,
    }));
  }
}
for (const prototype of [EmailTemplateEditor.prototype, EmailTemplatePreview.prototype]) {
  for (const name of Object.getOwnPropertyNames(prototype)) {
    if (name !== 'constructor')
      Object.defineProperty(EditorAdapter.prototype, name, Object.getOwnPropertyDescriptor(prototype, name)!);
  }
}
const EditorService = EditorAdapter as new (logger?: ILogger) => TemplateServices.EmailTemplates & EmailTemplatePreview;

export namespace Services {
  export class EmailTemplateAdmin extends EditorService {
    protected override _exportedMethods = [
      'catalogue',
      'getEditorState',
      'saveDraft',
      'discardDraft',
      'validate',
      'publish',
      'resetToDefault',
      'listHistory',
      'getHistoryVersion',
      'restoreToDraft',
      'startDraftFromDefault',
      'previewContextFromRecord',
      'preview',
      'searchPreviewRecords',
    ];
  }
}

declare global {
  const EmailTemplateAdminService: Services.EmailTemplateAdmin;
}
