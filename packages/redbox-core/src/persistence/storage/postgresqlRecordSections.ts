import { PersistenceError } from '../errors.js';

type Values = Record<string, unknown>;

const sections = {
  authorization: {
    extra: 'auth_extra',
    text: {},
    arrays: {
      edit: 'auth_edit',
      view: 'auth_view',
      editRoles: 'auth_edit_roles',
      viewRoles: 'auth_view_roles',
      editPending: 'auth_edit_pending',
      viewPending: 'auth_view_pending',
    },
  },
  workflow: {
    extra: 'workflow_extra',
    text: { stage: 'workflow_stage', stageLabel: 'workflow_stage_label' },
    arrays: {},
  },
  metaMetadata: {
    extra: 'meta_extra',
    text: {
      packageType: 'meta_package_type',
      packageName: 'meta_package_name',
      brandId: 'meta_brand_id',
      createdBy: 'meta_created_by',
      type: 'meta_type',
      searchCore: 'meta_search_core',
      createdOn: 'meta_created_on',
      lastSaveDate: 'meta_last_save_date',
      lastSavedBy: 'meta_last_saved_by',
      form: 'meta_form',
    },
    arrays: { attachmentFields: 'meta_attachment_fields' },
  },
} as const;

type Section = keyof typeof sections;
const names = Object.keys(sections) as Section[];

export function isPostgresqlRecordSection(key: string): key is Section {
  return Object.hasOwn(sections, key);
}

export function postgresqlLegacyAuthorizationField(key: string) {
  if (!key.startsWith('authorization_')) return undefined;
  const field = key.slice('authorization_'.length);
  return Object.hasOwn(sections.authorization.arrays, field) ? field : undefined;
}

export function postgresqlLegacyGrant(value: unknown): string[] | undefined {
  if (value == null) return undefined;
  if (typeof value === 'string') return [value];
  if (Array.isArray(value) && value.every(item => typeof item === 'string')) return value;
  throw new PersistenceError('storage-contract', 'Legacy authorization requires a string or a list of strings.');
}

/** Fold older record writers and restored snapshots into the canonical grant slots. */
export function normalizePostgresqlRecordAuthorization(record: Values): Values {
  const row = { ...record };
  const existing = row.authorization;
  const object = existing !== null && typeof existing === 'object' && !Array.isArray(existing);
  const grants: Values = object ? { ...existing } : {};
  let added = false;
  for (const [key, value] of Object.entries(record)) {
    const field = postgresqlLegacyAuthorizationField(key);
    if (!field) continue;
    delete row[key];
    if (grants[field] != null) continue;
    const legacy = postgresqlLegacyGrant(value);
    if (!legacy) continue;
    if (existing != null && !object)
      throw new PersistenceError('storage-contract', 'Authorization must be an object to accept legacy grants.');
    grants[field] = legacy;
    added = true;
  }
  if (added) row.authorization = grants;
  return row;
}

export function encodePostgresqlRecordSections(record: Values): Values {
  const row = { ...record };
  for (const root of names) {
    if (!Object.hasOwn(row, root)) continue;
    const { extra, text, arrays } = sections[root];
    const value = row[root];
    delete row[root];
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      row[extra] = value;
      continue;
    }
    const remainder: Values = { ...value };
    for (const [field, column] of Object.entries(text)) {
      if (typeof remainder[field] !== 'string') continue;
      row[column] = remainder[field];
      delete remainder[field];
    }
    for (const [field, column] of Object.entries(arrays)) {
      const values = remainder[field];
      if (!Array.isArray(values) || !values.every(value => typeof value === 'string')) continue;
      row[column] = values;
      delete remainder[field];
    }
    row[extra] = remainder;
  }
  return row;
}

export function decodePostgresqlRecordSections(row: Values): Values {
  const record = { ...row };
  for (const root of names) {
    const { extra, text, arrays } = sections[root];
    const remainder = record[extra];
    delete record[extra];
    const standard: Values = {};
    for (const [key, column] of Object.entries({ ...text, ...arrays })) {
      const value = record[column];
      if (value != null) standard[key] = value;
      delete record[column];
    }
    record[root] =
      remainder == null
        ? Object.keys(standard).length
          ? standard
          : null
        : typeof remainder === 'object' && !Array.isArray(remainder)
          ? { ...standard, ...remainder }
          : remainder;
  }
  return record;
}

/** Reconstruct the repository document for predicates and nested atomic updates. */
export function postgresqlRecordSectionExpression(root: Section): string {
  const { extra, text, arrays } = sections[root];
  const columns = Object.entries({ ...text, ...arrays });
  const extras = 'r.' + extra;
  return (
    'CASE WHEN jsonb_typeof(' +
    extras +
    ") <> 'object' THEN " +
    extras +
    ' WHEN ' +
    extras +
    ' IS NULL AND ' +
    columns.map(([, column]) => 'r.' + column + ' IS NULL').join(' AND ') +
    ' THEN NULL ELSE jsonb_strip_nulls(jsonb_build_object(' +
    columns.map(([field, column]) => "'" + field + "', r." + column).join(', ') +
    ')) || COALESCE(' +
    extras +
    ", '{}'::jsonb) END"
  );
}

/** Assign every physical slot together, evaluating the logical update once per row and section. */
export function postgresqlRecordSectionAssignment(root: Section, value: string): string {
  const { extra, text, arrays } = sections[root];
  const fields = [
    ...Object.entries(text).map(([key, column]) => ({ key, column, extractor: 'record_json_text' })),
    ...Object.entries(arrays).map(([key, column]) => ({ key, column, extractor: 'record_json_text_array' })),
  ];
  return (
    '(' +
    [...fields.map(field => field.column), extra].join(', ') +
    ') = (SELECT ' +
    fields.map(field => 'typed.' + field.column).join(', ') +
    ", CASE WHEN jsonb_typeof(section.value) = 'object' THEN section.value - array_remove(ARRAY[" +
    fields.map(field => 'CASE WHEN typed.' + field.column + " IS NOT NULL THEN '" + field.key + "' END").join(', ') +
    '], NULL::text) ELSE section.value END FROM (SELECT (' +
    value +
    ')::jsonb AS value) AS section CROSS JOIN LATERAL (SELECT ' +
    fields
      .map(field => 'redbox.' + field.extractor + "(section.value -> '" + field.key + "') AS " + field.column)
      .join(', ') +
    ') AS typed)'
  );
}
