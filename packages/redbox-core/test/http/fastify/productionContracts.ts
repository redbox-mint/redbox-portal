import { assertGolden } from './goldenContracts.js';
export const assertProductionContract = assertGolden;

type DefinitionWire = { status: number; text: string; headers: Record<string, unknown> };

// The seeded dataRecord predates six optional fields. Prisma returns them
// as null in schema order. Pin their wire positions without rewriting the golden.
export function recordTypeListExpectation(text: string): string {
  return text
    .replace('"dashboard":null,', '"dashboard":null,"definitionSettings":null,"deleteRoles":null,')
    .replace('"hooks":null,', '"hooks":null,"integrationStatus":null,"packageName":null,')
    .replace('"recordValidation":null,', '"recordValidation":null,"refreshManaged":null,')
    .replace('"transferResponsibility":null,', '"transferResponsibility":null,"workflowGuards":null,');
}

// HEAD reports the byte count of GET. Inventory probes intentionally select fewer headers.
export function withDefinitionBytes<T extends DefinitionWire>(wire: T, text: string, extraBytes: number): T {
  const headers = { ...wire.headers };
  if ('content-length' in headers) headers['content-length'] = String(Number(headers['content-length']) + extraBytes);
  return { ...wire, text, headers };
}

// The retained form row predates refresh-managed definitions. Prisma emits the
// optional flag as null. The draft workflow step now also links to that form.
export function withRefreshManaged<T extends DefinitionWire>(wire: T, kind: 'form' | 'workflowStep'): T {
  if (wire.status !== 200) return wire;
  const field = '"refreshManaged":null,';
  if (kind === 'form') {
    const anchor = '"attachmentFields":null,';
    if (wire.text && !wire.text.includes(anchor)) return wire;
    const text = wire.text.replace(anchor, anchor + field);
    return withDefinitionBytes(wire, text, Buffer.byteLength(field));
  }
  const text = wire.text
    .replace('"form":null,', field)
    .replace('"createdAt":"<time>",', '"createdAt":"<time>","form":"form:dataRecord",')
    .replace('"createdAt":"<timestamp>",', '"createdAt":"<timestamp>","form":"<id>",');
  // HTTP length uses the persisted 24-character ID, before normalization to form:dataRecord.
  const linkDelta = Buffer.byteLength('"000000000000000000000023"') - Buffer.byteLength('null');
  return withDefinitionBytes(wire, text, Buffer.byteLength(field) + linkDelta);
}

export function systemMessageExpectation(text: string): string {
  return text
    .replace('"dismissalDurationHours":8}', '"dismissalDurationHours":8,"style":"info"}')
    .replace('"System Messages"', '"admin-config-label-system-messages"')
    .replace('"Enabled"', '"admin-config-label-enabled"')
    .replace('"Message Title"', '"admin-config-label-message-title"')
    .replace('"Message Body"', '"admin-config-label-message-body"')
    .replace('"Dismissal Duration (hours)"', '"admin-config-label-dismissal-duration-hours"')
    .replace(
      '"dismissalDurationHours":{',
      '"style":{"type":"string","title":"admin-config-label-message-style","enum":["info","warning","critical"],"default":"info"},"dismissalDurationHours":{'
    )
    .replace(
      '"fieldOrder":["enabled","title","message","dismissalDurationHours"]}',
      '"fieldOrder":["enabled","title","message","dismissalDurationHours","style"],"title":"admin-nav-system-msg","descriptionKey":"admin-config-description-systemMessage","secretFields":[],"hasOverride":false}'
    );
}
