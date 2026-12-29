import type { EmailAdminContent, EmailAdminDiagnostic, EmailContextKind, EmailContextSchema, EmailContextSchemaResponse } from '@researchdatabox/sails-ng-common';
import type { EmailTemplateEditor } from './EmailTemplateEditor';
import type { EmailTemplateAsts } from './EmailTemplates';

interface AdviceInputs {
  getDefault(brand: string, id: string): Promise<unknown>;
  body(): Record<string, unknown>;
  validate: EmailTemplateEditor['validate'];
  kind(brand: string, id: string): Promise<EmailContextKind>;
  schema(recordType: unknown, stage: unknown, id: string): Promise<EmailContextSchemaResponse>;
  lint(content: EmailAdminContent, schema: EmailContextSchema, optional: boolean,
    precision: EmailContextSchemaResponse['precision'], parsed: EmailTemplateAsts): EmailAdminDiagnostic[];
}

export async function emailTemplateAdvice(brand: string, id: string, input: AdviceInputs) {
  // Verify route scope/ID even though validation itself is independent of storage.
  await input.getDefault(brand, id);
  const body = input.body();
  const content = body.content as EmailAdminContent;
  const parsed: EmailTemplateAsts = {};
  const diagnostics = input.validate(content, parsed);
  const integration = await input.kind(brand, id) === 'integration';
  let context: EmailContextSchemaResponse | undefined;
  if (
    (body.recordType !== undefined || body.stage !== undefined || integration) &&
    diagnostics.every(
      item => item.severity === 'warning' || (integration && item.reason === 'UNKNOWN_CONTEXT_ROOT')
    )
  ) {
    try {
      context = await input.schema(body.recordType, body.stage, id);
    } catch {
      // Guidance is advisory: a revoked selection must not prevent structural validation.
      // Discovery still reports the error, and no alternate schema/form is used here.
    }
  }
  // Keep the root allowlist blocking, but offer the integration schema's safe spelling suggestion.
  if (integration && context && diagnostics.some(item => item.reason === 'UNKNOWN_CONTEXT_ROOT') &&
    diagnostics.every(item => item.severity === 'warning' || item.reason === 'UNKNOWN_CONTEXT_ROOT')) {
    const hints = input.lint(content, context.schema, true, context.precision, parsed);
    for (let index = 0; index < diagnostics.length; index++) {
      const error = diagnostics[index];
      const hint = hints.find(item => item.code === 'UNKNOWN_FIELD' && item.field === error.field &&
        item.line === error.line && item.column === error.column);
      if (error.reason === 'UNKNOWN_CONTEXT_ROOT' && hint) diagnostics[index] = { ...hint, severity: 'error' };
    }
  }
  if (diagnostics.some(item => item.severity !== 'warning'))
    return { blocking: true, diagnostics };
  if (context) {
    diagnostics.push(...input.lint(content, context.schema, context.precision === 'integration', context.precision, parsed));
  }
  return { blocking: false, diagnostics };
}
