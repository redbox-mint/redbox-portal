import type { EmailContextKind, EmailContextSchema } from '@researchdatabox/sails-ng-common';
import type { EmailNotificationConfig } from '../config/emailnotification.config';
import type { IntegrationNotificationPayload } from './IntegrationNotifications';
import { emailTemplateContextRoots } from './EmailTemplates';
import { emailRecordUrl } from './emailRecordUrl';

export type IntegrationConfig = (brandId: string) => Promise<unknown>;

export async function integrationEmailTemplateIds(brandId: string, load: IntegrationConfig): Promise<Set<string>> {
  const ids = new Set(['integrationFailure', 'integrationRecovery']);
  let config: Record<string, unknown>;
  try {
    config = await load(brandId) as Record<string, unknown>;
  } catch {
    // Unresolvable config cannot establish custom ownership. Never inspect another brand or log config.
    return ids;
  }
  const channels = (value: unknown): void => {
    if (!Array.isArray(value)) return;
    for (const channel of value) {
      if (
        channel?.type === 'email' &&
        typeof channel.template === 'string' &&
        /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(channel.template)
      )
        ids.add(channel.template);
    }
  };
  // Include disabled channels/configurations: the context contract does not change with enablement.
  channels(config?.channels);
  if (config?.perIntegration && typeof config.perIntegration === 'object') {
    for (const override of Object.values(config.perIntegration)) channels(override?.channels);
  }
  return ids;
}

export async function emailTemplateContextKind(brandId: string, templateId: string, load: IntegrationConfig): Promise<EmailContextKind> {
  return (await integrationEmailTemplateIds(brandId, load)).has(templateId) ? 'integration' : 'record';
}

const blocked = new Set(['__proto__', 'constructor', 'prototype']);
const object = (properties: Record<string, EmailContextSchema> = {}, open = false): EmailContextSchema => ({
  type: 'object',
  properties,
  additionalProperties: open,
});
const string = (): EmailContextSchema => ({ type: 'string' });

export function curatedEmailContextSchema(metadata: EmailContextSchema, config: EmailNotificationConfig): EmailContextSchema {
  const record = object({
    oid: string(),
    redboxOid: { ...string(), description: 'Legacy alias of record.oid' },
    viewUrl: { ...string(), format: 'uri', description: 'Link to view this record in the portal' },
    editUrl: { ...string(), format: 'uri', description: 'Link to edit this record in the portal' },
    metadata,
    lastSaveDate: string(),
    dateCreated: string(),
    workflow: object({ stage: string(), stageLabel: string() }),
    metaMetadata: object({
      type: string(),
      brandId: string(),
      createdBy: string(),
      createdOn: string(),
      lastSaveDate: string(),
    }),
    relatedMetadata: {
      ...object({}, true),
      description: 'Resolved related records, keyed by relation; present only when the notification opts in',
    },
  });
  const exposed = object({ appUrl: string() });
  for (const path of config?.settings?.exposedConfigPaths ?? []) {
    const parts = path.split('.');
    if (parts.some(part => !part || blocked.has(part))) continue;
    let node = exposed;
    for (const part of parts) {
      node.properties ??= Object.create(null);
      if (!Object.hasOwn(node.properties!, part)) node.properties![part] = {};
      node = node.properties![part];
    }
    // Only expose names, never configured values (which can contain secrets).
    if (path !== 'appUrl') node.additionalProperties = true;
  }
  const schema = object({
    oid: string(),
    title: { ...string(), description: 'Record title; shortcut for record.metadata.title' },
    record,
    portal: object({ appUrl: string(), brandName: string(), brandUrl: string(), portalName: string() }),
    sailsConfig: exposed,
    // Legacy alias rebuilt from `record` on every render; edits to it are ignored.
    imports: {
      ...object({ oid: string(), record: { $ref: '#/properties/record' } }),
      readOnly: true,
      description: 'Legacy alias, always a copy of record. Edit record instead.',
    },
  });
  for (const root of emailTemplateContextRoots(config)) {
    if (!Object.hasOwn(schema.properties!, root)) schema.properties![root] = {};
  }
  for (const root of config?.settings?.additionalContextRoots ?? []) {
    if (!['record', 'oid', 'title', 'imports', 'portal', 'sailsConfig'].includes(root))
      schema.properties![root] = object({}, true);
  }
  schema.$schema = 'https://json-schema.org/draft/2020-12/schema';
  return schema;
}

/** Payload contract shared by schema lint, field discovery and sample generation. */
export function integrationEmailContextSchema(
  templateId: string,
  brandId: string,
  config: EmailNotificationConfig,
  portal: Record<string, unknown> = {}
): EmailContextSchema {
  const recovery = templateId === 'integrationRecovery';
  const timestamp = '2026-01-01T00:00:01.000Z';
  const sampleOid = 'sample-record-oid';
  const field = (description: string, example: unknown, type = 'string'): EmailContextSchema => ({
    type,
    description,
    examples: [example],
  });
  const date = (description: string, value = timestamp): EmailContextSchema => ({
    ...field(description, value),
    format: 'date-time',
  });
  const payload: Record<keyof IntegrationNotificationPayload, EmailContextSchema> = {
    kind: { ...field('Alert kind', recovery ? 'recovery' : 'failure'), enum: ['failure', 'recovery'] },
    title: field(
      'Alert title; default subject for integration sends',
      `Integration ${recovery ? 'Recovery' : 'Failure'}: example - update`
    ),
    summary: field(
      'Short description of the integration outcome',
      recovery ? 'The example integration recovered.' : 'The example integration failed during update.'
    ),
    severity: { ...field('Alert severity', recovery ? 'info' : 'error'), enum: ['info', 'warning', 'error'] },
    redboxOid: field('Identifier of the affected record', sampleOid),
    brandId: field('Brand that owns the integration event', brandId),
    integrationName: field('Integration name', 'example'),
    integrationAction: field('Integration action', 'update'),
    status: field('Integration audit status', recovery ? 'success' : 'failed'),
    triggeredBy: field('User or process that triggered the integration', 'sample-user'),
    message: field('Integration result message', recovery ? 'Update completed.' : 'Service temporarily unavailable.'),
    errorDetail: field('Additional failure details', recovery ? '' : 'The remote service did not accept the update.'),
    httpStatusCode: field('HTTP response status code', recovery ? 200 : 503, 'number'),
    traceId: field('Trace identifier for the integration', 'sample-trace-id'),
    spanId: field('Span identifier for this operation', 'sample-span-id'),
    startedAt: date('Time the integration started', '2026-01-01T00:00:00.000Z'),
    completedAt: date('Time the integration completed'),
    durationMs: field('Integration duration in milliseconds', 1000, 'number'),
    recordUrl: {
      ...field('Link to view the affected record', emailRecordUrl(portal.brandUrl, sampleOid, 'view') ?? ''),
      format: 'uri',
    },
    timestamp: date('Time the alert was generated'),
  };
  const common = curatedEmailContextSchema({}, config);
  const schema = object({ ...payload, portal: common.properties!.portal, sailsConfig: common.properties!.sailsConfig });
  // Public brand URLs are sample data. Never put exposed config values in schema annotations.
  for (const [key, value] of Object.entries(portal)) {
    if (typeof value === 'string' && Object.hasOwn(schema.properties!.portal.properties!, key))
      schema.properties!.portal.properties![key].examples = [value];
  }
  schema.required = [
    'kind',
    'title',
    'summary',
    'severity',
    'redboxOid',
    'integrationName',
    'integrationAction',
    'status',
    'traceId',
    'spanId',
    'startedAt',
    'timestamp',
    'portal',
    'sailsConfig',
  ];
  schema.properties!.portal.required = Object.keys(schema.properties!.portal.properties!);
  schema.properties!.sailsConfig.required = ['appUrl'];
  for (const root of config?.settings?.additionalContextRoots ?? []) {
    if (!['record', 'oid', 'imports'].includes(root) && !Object.hasOwn(schema.properties!, root))
      schema.properties![root] = object({}, true);
  }
  schema.$schema = 'https://json-schema.org/draft/2020-12/schema';
  return schema;
}
