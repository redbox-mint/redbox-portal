import { oidIndex, oidName } from './portal-indexes';
import { isRoleName } from './role-name';
import { isDeepStrictEqual as equal } from 'node:util';
import { z } from 'zod';
import { inventorySchema } from './live-inventory';
import type { Review } from './convert';

export type Capture = z.infer<typeof inventorySchema>;
const label = z.string().regex(/^[\w.-]{1,160}$/);
const seconds = z.number().int().positive().nullable();
const flag = z.boolean();
const trial = z.strictObject({
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime(),
  fullSizeRestored: flag,
  outboundBlocked: flag,
  manualFixes: z.number().int().nonnegative().nullable(),
  migrationSeconds: seconds,
  reindexSeconds: seconds,
  restoreSeconds: seconds,
  outageSeconds: seconds,
  restart: z.enum(['untested', 'recovered', 'failed']),
  v4Restore: z.enum(['untested', 'working', 'failed']),
  solrBefore: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .nullable(),
  solrAfter: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .nullable(),
  portalUpgrade: flag,
  refreshConfiguredDefinitions: flag,
  bootstrapAlways: flag,
  environmentReviewed: flag,
  secretsConfigured: flag,
  definitionsAllBrands: flag,
  dashboardPreflight: flag,
  adminCustomisations: flag,
  allRolePaths: flag,
  anonymous: flag,
  researcher: flag,
  administrator: flag,
  attachmentsVerified: flag,
  reindexComplete: flag,
  queueStoreReviewed: flag.optional(),
  queueCollection: label.optional(),
  dataVerified: flag,
  portalVerified: flag,
  samples: z.array(z.strictObject({ type: label, step: label, open: flag, save: flag, download: flag })),
  indexes: z.array(
    z.strictObject({
      name: label,
      decision: z.enum(['retain', 'remove', 'replace']),
      approved: flag,
      reproduced: flag,
      rollbackTested: flag,
      replacement: label.optional(),
      collection: z.literal('storage.record').optional(),
      rollback: z.literal('restore-v4-backup').optional(),
    })
  ),
});
export const indexDecisions = trial.shape.indexes;
export const logSchema = z.strictObject({ windowSeconds: seconds, runs: z.array(trial) });
export type Trial = z.infer<typeof trial>;
export type Plan = Review['plan'];

export function candidates(data: Capture) {
  return data.collections.flatMap(c =>
    c.store === 'storage' && c.name === 'record' && 'indexes' in c
      ? c.indexes.filter(i => equal(i, oidIndex(false)))
      : c.store === 'portal' && c.name === 'form' && 'indexes' in c
        ? c.indexes.filter(i => i.unique && !i.partial && i.keys.length === 1 && i.keys[0][0] === 'name')
        : []
  );
}

function complete(data: Capture) {
  const seen = new Set<string>();
  for (const c of data.collections) {
    const key = c.store + '/' + c.name;
    if (
      seen.has(key) ||
      !('indexes' in c) ||
      !c.indexes.length ||
      c.indexes.some(i => !i.definitionHash) ||
      new Set(c.indexes.map(i => i.name)).size !== c.indexes.length
    )
      return false;
    seen.add(key);
  }
  const total = (store: string, name: string) => {
    const c = data.collections.find(c => c.store === store && c.name === name);
    return c && 'count' in c ? c.count : 0;
  };
  if (
    !data.deleted ||
    data.deleted.reduce((n, r) => n + r.count, 0) !== total('storage', 'deletedrecord') ||
    new Set(data.deleted.map(r => r.type + '/' + r.step)).size !== data.deleted.length ||
    !data.legacyForms ||
    new Set(data.legacyForms).size !== data.unbrandedForms ||
    data.legacyForms.length !== data.unbrandedForms ||
    !data.grants ||
    data.grants.length !== total('portal', 'pathrule') ||
    data.grants.length !== data.rules.length ||
    data.grants.some(
      (r, i) => r.path !== data.rules[i].path || r.role !== data.rules[i].role || !data.brands.includes(r.brand)
    ) ||
    !data.brandRoles ||
    data.brandRoles.length !== total('portal', 'role')
  )
    return false;
  if (!data.dashboardOverrides && seen.has('portal/appconfig')) return false;
  const rows = data.dashboards;
  if (!rows || new Set(rows.map(r => r.collection + '/' + r.id)).size !== rows.length) return false;
  for (const name of ['dashboardtype', 'dashboardconfiguration']) {
    const c = data.collections.find(c => c.store === 'portal' && c.name === name);
    if ((c && 'count' in c ? c.count : 0) !== rows.filter(r => r.collection === name).length) return false;
  }
  return (
    data.unverifiedJobs !== undefined &&
    data.duplicateFormNames !== undefined &&
    data.unbrandedForms !== undefined &&
    new Set(data.brands).size === data.brands.length &&
    new Set(data.records.map(r => r.type + '/' + r.step)).size === data.records.length &&
    !data.missing.length &&
    !data.collections.some(c => 'error' in c)
  );
}

function validBuckets(data: Capture) {
  const stores = new Map(
    data.collections.flatMap(c => (c.store === 'storage' && 'count' in c ? [[c.name, c.count] as const] : []))
  );
  const names = new Set(
    [...stores.keys()].filter(n => /\.(files|chunks)$/.test(n)).map(n => n.replace(/\.(files|chunks)$/, ''))
  );
  const buckets = data.buckets;
  return (
    buckets &&
    names.has('fs') &&
    buckets.length === names.size &&
    buckets.every(
      b =>
        names.delete(b.bucket) &&
        b.count === stores.get(b.bucket + '.files') &&
        b.chunks === stores.get(b.bucket + '.chunks') &&
        (b.bucket !== 'fs' || (b.bytes === data.attachments.bytes && b.count === data.attachments.count))
    )
  );
}

export function deployment(
  before: Capture,
  after: Capture,
  run: Trial,
  upgrade?: Plan['upgrade'],
  reviewedDashboards?: Map<string, string>
) {
  const issues = new Set<string>();
  if (!complete(before) || !complete(after)) issues.add('INCOMPLETE_CAPTURE');
  if (
    after.server !== before.server ||
    after.sourceVersion !== before.sourceVersion ||
    !equal([...before.brands].sort(), [...after.brands].sort())
  )
    issues.add('DEPLOYMENT_MISMATCH');
  if (
    (after.queueCollection ?? 'agendaJobs') !== (run.queueCollection ?? 'agendaJobs') ||
    (((before.queueCollection !== undefined && before.queueCollection !== 'agendaJobs') ||
      (after.queueCollection !== undefined && after.queueCollection !== 'agendaJobs')) &&
      !run.queueStoreReviewed)
  )
    issues.add('QUEUE_COLLECTION_REVIEW');
  if (after.jobs.length || after.unverifiedJobs?.length || !run.reindexComplete) issues.add('QUEUE_OR_REINDEX');
  if (
    !equal(before.attachments, after.attachments) ||
    !run.attachmentsVerified ||
    !validBuckets(before) ||
    !validBuckets(after) ||
    !equal(before.buckets, after.buckets)
  )
    issues.add('ATTACHMENTS');
  const configs = after.dashboards?.filter(r => r.collection === 'dashboardconfiguration') ?? [];
  if (
    !reviewedDashboards ||
    reviewedDashboards.size !== before.brands.length ||
    configs.length !== reviewedDashboards.size ||
    before.brands.some(
      brand => !reviewedDashboards.has(brand) || !configs.some(row => row.migration === reviewedDashboards.get(brand))
    ) ||
    before.dashboardOverrides?.some(digest => !after.dashboardOverrides?.includes(digest)) ||
    !after.dashboards?.some(r => r.collection === 'dashboardtype') ||
    before.dashboards?.some(row => !after.dashboards?.some(other => equal(row, other))) ||
    !run.dashboardPreflight ||
    !run.adminCustomisations
  )
    issues.add('DASHBOARDS_OR_EDITS');
  const conflicts = candidates(before);
  if (conflicts.length !== run.indexes.length) issues.add('INDEX_DECISIONS');
  for (const c of before.collections) {
    const post = after.collections.find(p => p.store === c.store && p.name === c.name);
    if (!post || !('indexes' in post) || !('indexes' in c)) {
      issues.add('MISSING_COLLECTION');
      continue;
    }
    for (const i of c.indexes) {
      const retained = post.indexes.some(p => equal(p, i));
      if (!conflicts.includes(i)) {
        if (!retained) issues.add('INDEX_LOSS');
        continue;
      }
      if (c.store === 'storage') {
        const approval = run.indexes.find(d => d.collection === 'storage.record' && d.name === oidName);
        if (
          before.duplicateOidGroups !== 0 ||
          after.duplicateOidGroups !== 0 ||
          !approval?.approved ||
          !approval.reproduced ||
          !approval.rollbackTested ||
          approval.rollback !== 'restore-v4-backup' ||
          approval.decision !== 'replace' ||
          approval.replacement !== oidName ||
          !post.indexes.some(p => equal(p, oidIndex(true)))
        )
          issues.add('INDEX_DECISIONS');
        continue;
      }
      const decision = run.indexes.find(d => !d.collection && d.name === i.name);
      if (
        !decision?.approved ||
        !i.definition ||
        i.definition.name !== i.name ||
        i.definition.key.name !== i.keys[0][1] ||
        !decision.rollbackTested ||
        (decision.decision === 'retain'
          ? !retained
          : !decision.reproduced ||
            post.indexes.some(p => p.unique && !p.partial && p.keys.length === 1 && p.keys[0][0] === 'name') ||
            (decision.decision === 'remove' && post.indexes.some(p => p.name === i.name)) ||
            (decision.decision === 'replace' &&
              !post.indexes.some(
                p =>
                  p.name === decision.replacement &&
                  p.unique &&
                  !p.partial &&
                  !p.sparse &&
                  !p.hidden &&
                  !p.collation &&
                  p.ttl === null &&
                  equal(p.keys, [
                    ['name', 1],
                    ['branding', 1],
                  ])
              )))
      )
        issues.add('INDEX_DECISIONS');
    }
  }
  if (!before.legacyForms?.every(id => after.legacyForms?.includes(id))) issues.add('LEGACY_FORMS');
  try {
    const { Services } = require('@researchdatabox/redbox-core/dist/services/PathRulesService');
    const retained = new Map(after.grants!.map(row => [row.fingerprint, row]));
    if (
      retained.size !== after.grants!.length ||
      !before.grants!.every(row => equal(row, retained.get(row.fingerprint)))
    )
      issues.add('CUSTOM_RULES');
    if (!before.brandRoles?.every(r => after.brandRoles?.some(other => equal(r, other)))) issues.add('ACCESS');
    for (const brand of after.brands) {
      const roles = after.brandRoles!.filter(r => r.brand === brand).map(r => r.role);
      const rows = after.grants!.filter(r => r.brand === brand);
      if (!roles.every(isRoleName) || new Set(roles).size !== roles.length || rows.some(r => !roles.includes(r.role)))
        throw Error();
      Services.PathRules.verifyCapturedAccess(brand, roles, rows);
    }
  } catch {
    issues.add('ACCESS');
  }
  const key = (type: string, step: string) => type + '/' + step;
  function compare(source: Capture['records'], target: Capture['records'], issue: string) {
    const expected = new Map<string, number>();
    for (const { type, step, count } of source) {
      const targets = new Set(
        upgrade?.contexts.filter(c => c.from[0] === type && c.from[1] === step).map(c => key(c.to[0], c.to[1]))
      );
      if (targets.size > 1) issues.add('AMBIGUOUS_STAGE');
      const id = [...targets][0] ?? key(type, step);
      expected.set(id, (expected.get(id) ?? 0) + count);
    }
    if (!equal(expected, new Map(target.map(r => [key(r.type, r.step), r.count]))) || expected.size !== target.length)
      issues.add(issue);
    return expected;
  }
  compare(before.deleted ?? [], after.deleted ?? [], 'DELETED_COUNTS');
  const expected = compare(before.records, after.records, 'STAGE_COUNTS');
  if (
    run.samples.length !== expected.size ||
    [...expected.keys()].some(
      id => !run.samples.some(s => key(s.type, s.step) === id && s.open && s.save && s.download)
    )
  )
    issues.add('STAGE_SAMPLES');
  if (!(run.anonymous && run.researcher && run.administrator && run.allRolePaths)) issues.add('ACCESS');
  if (!(
    run.portalUpgrade &&
    run.refreshConfiguredDefinitions &&
    !run.bootstrapAlways &&
    run.environmentReviewed &&
    run.secretsConfigured &&
    run.definitionsAllBrands &&
    run.portalVerified
  ))
    issues.add('PORTAL_SETTINGS');
  if (!run.dataVerified) issues.add('DATA_CHECKS');
  return [...issues];
}
