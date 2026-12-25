import { isPromise } from 'node:util/types';
import _ from 'lodash';
import { RECORD_SAVE_PROBLEM_KINDS, type ILogger } from '@researchdatabox/sails-ng-common';
import type { RecordSaveResponse } from '../RecordSaveResponse';
import type { RecordsService } from '../RecordsService';
import { RBValidationError } from '../model/RBValidationError';
import type { BrandingModel } from '../model/storage/BrandingModel';
import { IntegrationAuditAction, IntegrationAuditName } from '../model/storage/IntegrationAuditModel';
import type { Services } from '../services/IntegrationAuditService';
import type { RecordHookPreContext } from '../services/record-hooks/coordinator';
import type { RelatedRecords } from './RelatedRecordAccess';

type Document = Record<string, unknown>;
type LinkIds = { parentOid: string; childOid: string; brandId: string };
type Actor = Document & { roles?: { name: string }[] };
export type LinkRecords = RelatedRecords & Partial<Pick<RecordsService, 'mutateMetaInternal'>>;
export type LinkAudit = Pick<Services.IntegrationAuditService, 'startAudit' | 'failAudit'>;

interface Dependencies {
  readonly records: LinkRecords;
  readonly integrationAudit?: LinkAudit;
  readonly log: Pick<ILogger, 'warn'>;
  brand(id: string): BrandingModel;
}

const invalidTarget = 'Parent reverse-link field is not an array or has an invalid path';
const denied = 'Initiating user no longer has edit access on parent record';
const unavailable = 'Child record unavailable or no longer linked to this parent';
const operation = 'TriggerService.linkChildToParentRecord';

function canonical(value: unknown): value is string {
  return typeof value === 'string' && !!value && value.trim() === value;
}

function strings(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).map(v => typeof v === 'string' ? v.trim() : '').filter(Boolean);
}

function reference(record: Document, paths: string[][]) {
  for (const path of paths) {
    const value: unknown = _.get(record, path);
    if (canonical(value)) return value;
  }
  return undefined;
}

// Capture the values used for identity checks without reading unrelated fields.
function snapshot<T extends object>(source: T, values: Document): T {
  const descriptors: PropertyDescriptorMap = Object.getOwnPropertyDescriptors(source);
  for (const [key, value] of Object.entries(values)) {
    descriptors[key] = { value, enumerable: descriptors[key]?.enumerable ?? true, writable: true, configurable: true };
  }
  if (Array.isArray(source)) {
    const { length, ...fields } = descriptors;
    return Object.defineProperties(new Array(length.value), fields) as T & unknown[];
  }
  return Object.create(Object.getPrototypeOf(source), descriptors);
}

function identify(record: Document, oid: string, origin = false) {
  if (!record || typeof record !== 'object') return;
  const { redboxOid, metaMetadata } = record;
  if (redboxOid !== oid && !(origin && redboxOid === undefined)) return;
  if (!metaMetadata || typeof metaMetadata !== 'object' || !('brandId' in metaMetadata)) return;
  const brandId = metaMetadata.brandId;
  const type = 'type' in metaMetadata ? metaMetadata.type : undefined;
  if (!canonical(brandId) || (type !== undefined && !canonical(type))) return;
  const fields = 'type' in metaMetadata ? { brandId, type } : { brandId };
  const values: Document = { redboxOid, metaMetadata: snapshot(metaMetadata, fields) };
  for (const [key, value] of Object.entries({ brandId, type })) {
    const literal = 'metaMetadata.' + key;
    if (!(literal in record)) continue;
    if (record[literal] !== value) return;
    values[literal] = value;
  }
  return { brandId, type, record: snapshot(record, values) };
}

function append(entries: unknown[], childOid: string) {
  let matched = false;
  let changed = false;
  const next = entries.map(entry => {
    if (entry === childOid) {
      matched = changed = true;
      return { id: childOid };
    }
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const id = 'id' in entry ? entry.id : undefined;
      if (canonical(id)) {
        if (id === childOid) matched = true;
      } else if ('oid' in entry && entry.oid === childOid) {
        matched = changed = true;
        return snapshot(entry, { oid: childOid, id: childOid });
      }
    }
    return entry;
  });
  if (!matched) next.push({ id: childOid });
  return matched && !changed ? undefined : next;
}

// Stage only the path being changed. Missing branches may be created, but an
// existing non-array leaf or scalar ancestor must never be replaced.
function withLink(parent: Document, path: string[], childOid: string): Document | string | undefined {
  if (!path.length || path.some(k => !k || ['__proto__', 'prototype', 'constructor'].includes(k))) return invalidTarget;
  const ancestors: Array<{ source: object; key: string }> = [];
  let target: unknown = parent;
  for (const [index, key] of path.entries()) {
    if (!target || typeof target !== 'object') return invalidTarget;
    ancestors.push({ source: target, key });
    if (!Object.hasOwn(target, key)) {
      const branch: Document = {};
      _.set(branch, path.slice(index), [{ id: childOid }]);
      target = branch[key];
      break;
    }
    target = Reflect.get(target, key);
    if (index === path.length - 1) {
      if (!Array.isArray(target)) return invalidTarget;
      target = append(target, childOid);
      if (!target) return;
    }
  }
  for (const { source, key } of ancestors.reverse()) target = snapshot(source, { [key]: target });
  return target as Document;
}

function observe(result: unknown) {
  if (isPromise(result)) Promise.prototype.then.call(result, undefined, () => undefined);
}

async function report(input: Dependencies, ids: LinkIds,
  reason: string, details?: Document) {
  const { parentOid, childOid, brandId } = ids;
  const warn = (message: string, detail?: unknown) => {
    try {
      observe(input.log.warn(message, detail));
    } catch {
      // A broken logger must not prevent the audit.
    }
  };
  warn(`${operation}: failed to link ${childOid} to parent ${parentOid}`, details ?? reason);
  try {
    const audit = input.integrationAudit;
    if (!audit) return;
    const context = await audit.startAudit(childOid, IntegrationAuditAction.relatedRecordLink, {
      brandId, integrationName: IntegrationAuditName.triggerService, requestSummary: ids,
    });
    await audit.failAudit(context, new Error(reason), { responseSummary: { ...ids, ...details } });
  } catch {
    warn(`${operation}: failed to record audit for ${childOid} and parent ${parentOid}`);
  }
}

function persisted(response: RecordSaveResponse & { applicationState?: unknown }, outcome: unknown) {
  // Explicit persistence signals must agree. Legacy success is only a fallback.
  if (outcome !== undefined && outcome !== 'saved' && outcome !== 'saved-with-warnings') return false;
  const state = response.applicationState;
  if (state !== undefined && state !== 'applied') return false;
  const check = response.wasPersisted;
  if (check !== undefined) {
    if (typeof check !== 'function') return false;
    const decision = check.call(response);
    observe(decision);
    return decision === true;
  }
  return outcome !== undefined || state === 'applied' || response.success === true;
}

function summary(response: RecordSaveResponse | undefined, outcome: unknown) {
  const problems = response?.problems;
  return {
    outcome: outcome === 'not-saved' ? outcome : 'unknown',
    problems: Array.isArray(problems) ? problems.filter(p => RECORD_SAVE_PROBLEM_KINDS.includes(p.kind)).map(({ kind, issues }) => ({
      kind,
      issues: Array.isArray(issues) ? issues.flatMap(({ code }) =>
        typeof code === 'string' && /^[a-z][a-z0-9.-]{0,127}$/.test(code) ? [{ code }] : []) : [],
    })) : [],
  };
}

export async function linkChild(input: Dependencies, childOid: string, record: Document, options: Document,
  user?: Actor, context?: RecordHookPreContext) {
  if (context) {
    throw new RBValidationError({
      message: 'Use TriggerService.linkChildToParentRecord in hooks.onCreate.post.',
      problemKind: 'processing',
      displayErrors: [{ title: '@record-save-invalid-hook-configuration', code: 'invalid-hook-configuration' }],
    });
  }
  let ids: LinkIds | undefined;
  let abort: string | undefined;
  try {
    if (!canonical(childOid)) return record;
    const paths = strings(options.parentOidPaths).map(p => _.toPath(p));
    if (!paths.length) paths.push(['metadata', 'parentOid']);
    const parentOid = reference(record, paths);
    if (!parentOid) return record;
    const child = identify(record, childOid, true);
    if (!child) return record;
    const { brandId } = child;
    ids = { parentOid, childOid, brandId };
    const fail = async (reason: string, details?: Document) => {
      await report(input, { parentOid, childOid, brandId }, reason, details);
      return record;
    };
    const types = strings(options.parentRecordType);
    const target = options.parentArrayPath;
    const path = _.toPath(typeof target === 'string' && target.trim() ? target.trim() : 'metadata.workspaces');
    const records = input.records;
    const resolved = input.brand(brandId);
    if (resolved?.id !== brandId) return fail('Brand not found for parent reverse link');
    const brand = snapshot(resolved, { id: brandId });
    const roles = user?.roles;

    const prepare = (candidate: Document, retry: boolean) => {
      const parent = identify(candidate, parentOid);
      if (!parent || parent.brandId !== brandId || (types.length && (!parent.type || !types.includes(parent.type)))) {
        return retry ? 'Parent record unavailable on retry' : 'Parent record unavailable for reverse link';
      }
      const decision = user && records.hasEditAccess?.(brand, user, Array.isArray(roles) ? roles : [], parent.record);
      observe(decision);
      if (decision !== true) return denied;
      return withLink(parent.record, path, childOid);
    };

    const initial = prepare(await records.getMeta(parentOid), false);
    if (typeof initial === 'string') return fail(initial);
    if (!initial) return record;
    const write = records.mutateMetaInternal;
    if (typeof write !== 'function') return fail('RecordsService.mutateMetaInternal is unavailable');

    // Detached delivery may outlive the child's original assignment.
    const saved = identify(await records.getMeta(childOid), childOid);
    if (!saved || saved.brandId !== brandId || reference(saved.record, paths) !== parentOid) return fail(unavailable);

    // The writer converts compute exceptions into a failed response. Retain
    // the reason locally to distinguish a concurrent no-op from a failure.
    const response = await write.call(records, {
      actor: { kind: 'service', id: operation },
      authorization: { kind: 'service' },
      oid: parentOid, brand,
      retry: { idempotent: true, recomputable: true, maxAttempts: 3 },
      triggerPreSaveTriggers: false,
      triggerPostSaveTriggers: false,
      mutate(current) {
        abort = undefined;
        const next = prepare(current, true);
        if (next && typeof next !== 'string') return next;
        abort = next ?? 'noop';
        throw new Error(abort);
      },
    });
    if (abort) return abort === 'noop' ? record : fail(abort);
    const outcome = response?.outcome;
    if (!response || !persisted(response, outcome)) {
      return fail('Parent reverse-link mutation was not persisted', summary(response, outcome));
    }
  } catch {
    if (ids && abort !== 'noop') await report(input, ids, abort ?? 'Parent reverse-link processing failed');
  }
  return record;
}
