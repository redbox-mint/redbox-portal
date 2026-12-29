import { isPromise } from 'node:util/types';
import _ from 'lodash';
import type { RecordsService } from '../RecordsService';
import { RBValidationError } from '../model/RBValidationError';
import type { BrandingModel } from '../model/storage/BrandingModel';
import type { RecordHookPreContext } from '../services/record-hooks/coordinator';

type Document = Record<string, unknown>;
type Actor = Document & { roles?: { name: string }[] };
export type RelatedRecords = Pick<RecordsService, 'getMeta'> &
  Partial<Pick<RecordsService, 'hasViewAccess' | 'hasEditAccess'>>;

interface Dependencies {
  readonly records: RelatedRecords;
  brand(id: string): BrandingModel;
  readonly translation: { t(key: string): string };
  readonly defaultPortal?: string;
}

export interface LinkOptions {
  field: string;
  recordType: string;
  requiredErrorCode: string;
  errorCode: string;
  skipIfUnchanged?: boolean;
}

function text(value: unknown) {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

function strings(value: unknown) {
  return (Array.isArray(value) ? value : [value]).map(text).filter((s): s is string => !!s);
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function pointer(path: string) {
  return '/' + _.toPath(path).map(part => part.replace(/~/g, '~0').replace(/\//g, '~1')).join('/');
}

// Copy descriptors so checking identity never evaluates unrelated data getters.
function snapshot<T extends object>(source: T, values: Document): T {
  const descriptors: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(source);
  for (const [key, value] of Object.entries(values)) {
    descriptors[key] = { value, enumerable: descriptors[key]?.enumerable ?? true, configurable: true, writable: true };
  }
  if (Array.isArray(source)) {
    // Restore the old length before adding indices so it cannot truncate new entries.
    const { length, ...entries } = descriptors;
    const copy = Object.defineProperty([], 'length', { value: length.value });
    return Object.defineProperties(copy, entries) as T & unknown[];
  }
  return Object.create(Object.getPrototypeOf(source), descriptors);
}

// Projections may omit OID and type. Supplied identifiers must agree, including literal dotted keys.
function identities() {
  const metadata = new WeakMap<object, { brandId: string; type?: string }>();
  const records = new WeakMap<Document, { brandId: string; type?: string; meta: object; record: Document }>();
  return (record: Document | undefined, expectedOid: string) => {
    if (!record || typeof record !== 'object') return;
    const cached = records.get(record);
    if (cached) return cached.record.redboxOid === undefined || cached.record.redboxOid === expectedOid ? cached : undefined;
    const { redboxOid, metaMetadata: meta } = record;
    if (redboxOid !== undefined && (!identifier(redboxOid) || redboxOid !== expectedOid)) return;
    if (!meta || typeof meta !== 'object' || !('brandId' in meta)) return;
    let fields = metadata.get(meta);
    if (!fields) {
      const brandId = meta.brandId;
      const type = 'type' in meta ? meta.type : undefined;
      if (!identifier(brandId) || (type !== undefined && !identifier(type))) return;
      fields = { brandId, type };
      metadata.set(meta, fields);
    }
    const values: Document = { redboxOid, metaMetadata: snapshot(meta, fields) };
    for (const [key, value] of Object.entries(fields)) {
      const literal = 'metaMetadata.' + key;
      if (!Object.hasOwn(record, literal)) continue;
      if (record[literal] !== value) return;
      values[literal] = value;
    }
    const result = { ...fields, meta, record: snapshot(record, values) };
    records.set(record, result);
    return result;
  };
}

async function authorizedParent(
  input: Dependencies, identify: ReturnType<typeof identities>, brandId: string, oid: string,
  types: string[], user: Actor | undefined, access: 'view' | 'edit', savedProvider?: RelatedRecords
) {
  if (!user) return;
  const lookup = input.brand;
  if (typeof lookup !== 'function') return;
  const resolved = lookup.call(input, brandId);
  if (resolved?.id !== brandId) return;
  const brand = snapshot(resolved, { id: brandId });
  const records = savedProvider ?? input.records;
  const parent = identify(await records.getMeta(oid), oid);
  if (!parent || parent.brandId !== brandId || (types.length && (!parent.type || !types.includes(parent.type)))) return;
  const roles = user.roles;
  const policy = access === 'edit' ? records.hasEditAccess : records.hasViewAccess;
  if (typeof policy !== 'function') return;
  const decision: unknown = policy.call(records, brand, user, Array.isArray(roles) ? roles : [], parent.record);
  // Only synchronous grants count. Observe native rejections without assimilating thenables.
  if (isPromise(decision)) Promise.prototype.then.call(decision, undefined, () => undefined);
  if (decision !== true) return;
  return { brand, parent: parent.record };
}

function reference(value: unknown) {
  if (!_.isPlainObject(value)) return text(value);
  const oid: unknown = _.get(value, 'oid');
  const redboxOid: unknown = _.get(value, 'redboxOid');
  if (oid !== undefined && redboxOid !== undefined && oid !== redboxOid) return;
  return text(oid ?? redboxOid);
}

export async function validateLink(
  input: Dependencies, oid: string, record: Document, options: LinkOptions, user: Actor, context?: RecordHookPreContext
) {
  const field = options.field;
  const path = _.toPath(field);
  const error = (code: string, problemKind: 'validation' | 'authorization') => new RBValidationError({
    problemKind,
    displayErrors: [{ detail: code, code: code.replace(/^@/, ''), source: { pointer: pointer(field) } }],
  });
  const relatedOid = reference(_.get(record, path));
  if (!relatedOid) throw error(options.requiredErrorCode, 'validation');
  const denied = () => error(options.errorCode, 'authorization');
  const identify = identities();
  const candidate = identify(record, oid);
  const recordType = options.recordType;
  if (!candidate || !identifier(recordType)) throw denied();
  let records: RelatedRecords | undefined;
  if (options.skipIfUnchanged && identifier(oid) && context?.operation !== 'create') {
    records = input.records;
    const saved = await records.getMeta(oid);
    if (saved) {
      const original = identify(saved, oid);
      if (!original || original.brandId !== candidate.brandId ||
          (original.type && candidate.type && original.type !== candidate.type)) throw denied();
      if (saved === record || reference(_.get(original.record, path)) === relatedOid) return record;
    }
  }
  const target = await authorizedParent(input, identify, candidate.brandId, relatedOid, [recordType], user, 'view', records);
  if (!target) {
    throw denied();
  }
  return record;
}

// Copy just the ancestors of this write. Other properties retain their descriptors,
// so an unrelated getter is never evaluated while preparing a mapping.
function stage(record: Document, path: string[], value: unknown): Document {
  const [key, ...rest] = path;
  if (!rest.length) return snapshot(record, { [key]: value });
  const branch = record[key];
  if (branch && typeof branch === 'object') {
    return snapshot(record, { [key]: stage(branch as Document, rest, value) });
  }
  const created: Document = {};
  _.set(created, path, value);
  return snapshot(record, { [key]: created[key] });
}

export async function readParent(
  input: Dependencies, operation: 'requireEdit' | 'hydrate', oid: string, record: Document,
  options: Document, user?: Actor
) {
  const paths = strings(options.parentOidPaths);
  if (!paths.length) paths.push('metadata.parentOid');
  const edit = operation === 'requireEdit';
  const access = edit ? 'edit' : Object.hasOwn(options, 'requiredAccess') ? options.requiredAccess : 'view';
  if (access !== 'view' && access !== 'edit') {
    throw new RBValidationError({
      message: 'hydrateFromRelatedRecord: requiredAccess must be "view" or "edit".',
      problemKind: 'processing',
      displayErrors: [{ title: '@record-save-invalid-hook-configuration', code: 'invalid-hook-configuration' }],
    });
  }
  const denied = () => {
    const key = text(options.errorLanguageCode) ??
      (edit ? '@related-record-edit-access-denied' : '@related-record-access-denied');
    const detail = input.translation.t(key);
    return new RBValidationError({
      message: detail,
      problemKind: 'authorization',
      displayErrors: [{
        code: text(options.errorCode) ?? 'parent-access',
        title: key.startsWith('@') ? key : '@record-save-authorization-failed',
        detail,
        source: { pointer: text(options.errorPointer) ?? pointer(paths[0]) },
      }],
    });
  };
  let parentOid: string | undefined;
  for (const path of paths) {
    parentOid = text(_.get(record, _.toPath(path)));
    if (parentOid) break;
  }
  if (!parentOid) {
    if (String(options.requireParent) === 'false') return record;
    throw denied();
  }
  const identify = identities();
  const child = identify(record, oid);
  if (!child) throw denied();
  const result = await authorizedParent(input, identify, child.brandId, parentOid, strings(options.parentRecordType), user, access);
  if (!result) throw denied();
  if (edit) return record;

  const { brand, parent } = result;
  const defaultPortal = text(input.defaultPortal) ?? 'rdmp';
  const mappings = (options.mappings ?? []) as Document[];
  let staged = child.record;
  const writes: { path: string[]; value: unknown }[] = [];
  for (const mapping of mappings) {
    const target = text(mapping?.to);
    if (!target) continue;
    const path = _.toPath(target);
    if (!path.length || path.some(key => ['__proto__', 'constructor', 'prototype'].includes(key))) continue;
    let value: unknown;
    if (typeof mapping.template === 'string') {
      const render = _.template(mapping.template, { imports: { _, encodeURIComponent } });
      value = render({ oid, record: staged, parent, parentOid, brand, defaultPortal });
    } else if (mapping.from !== undefined) {
      let resolved: unknown;
      for (const source of strings(mapping.from)) {
        const raw = _.get(parent, _.toPath(source));
        resolved = mapping.trim ? text(raw) : raw;
        if (resolved !== undefined) break;
      }
      value = mapping.trim ? (resolved ?? '') : structuredClone(resolved);
    } else if (Object.hasOwn(mapping, 'value')) {
      value = structuredClone(mapping.value);
    } else {
      continue;
    }
    staged = stage(staged, path, value);
    writes.push({ path, value });
  }
  // Publish through the captured metadata object without re-reading its identity getter.
  let meta: object | undefined = child.meta;
  for (const { path, value } of writes) {
    if (path[0] === 'metaMetadata' && path.length > 1 && meta) {
      _.set(meta, path.slice(1), value);
    } else {
      _.set(record, path, value);
      if (path[0] === 'metaMetadata') meta = undefined;
    }
  }
  return record;
}
