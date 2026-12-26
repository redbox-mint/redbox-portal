import { publicationHash } from './verify';
import { sailsPath } from './sails-path';
import { seeds } from './seed-inventory';
import { approvalHashes, dashboardReview } from './review-inputs';
import { readScenarios } from './record-runtime';
import { isDeepStrictEqual as equal } from 'node:util';
import { unsupportedVocab } from './lookup-review';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import { reviewed, checkSummary } from './apply';
import { applyBlockers } from './convert';
import { brandedSettings, configMoves } from './config-moves';
import { candidates, deployment, logSchema, Plan, Trial } from './deployment';
import { inventorySchema, liveEvidence, portalGuidance } from './live-inventory';
import { hash, json, publish, readJson, safePath, separate } from './files';
import { sensitive } from './static-config';
import { lockPath } from './transaction';

const receipt = z.strictObject({
  scenarioHash: z.string().nullable(),
  decisionHash: z.string(),
  dashboardHash: z.string().nullable(),
  indexHash: z.string(),
  planHash: z.string(),
  destinationHash: z.string(),
  publicationHash: z.string().nullable(),
  verifiedAt: z.iso.datetime(),
  hook: z.literal(true),
  data: z.boolean(),
});

// Only display inventory identifiers accepted by the capture program.
function display(name: string) {
  return sensitive.test(name) ? 'redacted' : name;
}

function readCapture(file: string, digest: string) {
  const bytes = fs.readFileSync(safePath(file));
  if (hash(bytes) !== digest) throw Error('Inventory changed');
  return inventorySchema.parse(JSON.parse(bytes.toString()));
}

function mapping(plan: Plan, name: string) {
  const source = sailsPath(name, seeds.direct).join('.');
  const lower = source.toLowerCase();
  const move = Object.entries(configMoves).find(
    ([k]) => lower === k.toLowerCase() || lower.startsWith(k.toLowerCase() + '.')
  );
  const brand = Object.keys(brandedSettings).find(k => k.toLowerCase() === lower.split('.')[0]);
  const unsupported =
    move?.[1] === null ||
    unsupportedVocab({}, [source.split('.')]).length > 0 ||
    plan.findings.some(
      f =>
        f.code === 'NO_V5_READER' &&
        f.subject &&
        (lower === f.subject.toLowerCase() || lower.startsWith(f.subject.toLowerCase() + '.'))
    );
  const queueStore = ['agendaqueue.options.db.address', 'agendaqueue.options.db'].includes(lower);
  const target = queueStore
    ? 'agendaQueue.options.db (string URI, review the effective queue store)'
    : unsupported
      ? 'no confirmed v5 equivalent'
      : brand
        ? 'AppConfig.' + brandedSettings[brand] + ' (review per-brand schema)'
        : !move
          ? source + ' (confirm reader)'
          : !move[1]
            ? 'no confirmed v5 equivalent'
            : [move[1]]
                .flat()
                .map(k => k + source.slice(move[0].length))
                .join(', ');
  const flip = plan.findings.some(
    f => f.code === 'OVERRIDE_FLIPPED' && [f.subject, f.scope?.join('.')].some(s => s?.toLowerCase() === lower)
  );
  return {
    queueCollection: lower === 'agendaqueue.options.collection',
    queueStore,
    unsupported,
    line: '- ' + name + ' → ' + target + (flip ? ' (precedence flips)' : ''),
  };
}

function dispositions(plan: Plan, verified: boolean, blocked: Set<string>) {
  const counts = {
    automaticallyConverted: 0,
    manuallyResolved: 0,
    intentionallyExcluded: 0,
    blocked: 0,
    unverified: 0,
  };
  const items = plan.contributions.map(c => {
    const choice = plan.decisions.find(d => d.id === c.id);
    const status = choice?.stale
      ? 'blocked'
      : choice?.action === 'exclude' || choice?.action === 'drop-form'
        ? 'intentionallyExcluded'
        : !verified
          ? blocked.has(c.id)
            ? 'blocked'
            : 'unverified'
          : choice
            ? 'manuallyResolved'
            : 'automaticallyConverted';
    counts[status]++;
    return { id: c.id, status };
  });
  for (const d of plan.decisions)
    if (d.action === 'drop-form') {
      const status = d.stale || d.review ? 'blocked' : 'intentionallyExcluded';
      counts[status]++;
      items.push({ id: d.id, status });
    }
  return { counts, items };
}

export function timing(run: Trial, previous: number, window: number, now: number) {
  const start = Date.parse(run.startedAt),
    end = Date.parse(run.finishedAt);
  return (
    run.migrationSeconds !== null &&
    run.outageSeconds !== null &&
    run.reindexSeconds !== null &&
    run.restoreSeconds !== null &&
    run.solrBefore !== null &&
    run.solrAfter !== null &&
    start >= previous &&
    end <= now &&
    (end - start) / 1000 >= run.outageSeconds + run.restoreSeconds &&
    run.outageSeconds >= run.migrationSeconds + run.reindexSeconds &&
    run.outageSeconds <= window &&
    run.restoreSeconds <= window &&
    run.manualFixes === 0 &&
    run.fullSizeRestored &&
    run.outboundBlocked &&
    run.restart !== 'failed' &&
    run.v4Restore !== 'failed'
  );
}

type Result = { clean: boolean; restart: Trial['restart']; v4Restore: Trial['v4Restore'] };
export function gate(results: Result[]) {
  const pair = results.slice(-2);
  return (
    pair.length === 2 &&
    pair.every(r => r.clean) &&
    pair.some(r => r.restart === 'recovered') &&
    pair.some(r => r.v4Restore === 'working')
  );
}

function save(out: string, markdown: string, evidence: unknown) {
  const reports = {
    'cutover.md': '<!-- ' + hash(markdown) + ' -->\n' + markdown,
    'cutover.json': json({ digest: hash(json(evidence)), evidence }),
  };
  for (const name of Object.keys(reports)) {
    const file = safePath(path.join(out, name));
    if (!fs.existsSync(file)) continue;
    const old = fs.readFileSync(file, 'utf8');
    if (name.endsWith('.md')) {
      const body = old.slice(old.indexOf('\n') + 1);
      if (old !== '<!-- ' + hash(body) + ' -->\n' + body) throw Error();
    } else {
      const saved = JSON.parse(old).evidence;
      if (old !== json({ digest: hash(json(saved)), evidence: saved })) throw Error();
    }
  }
  publish(out, reports);
}

export function cutover(file: string, evidence?: string, dry = false, scenarios?: string) {
  const { review, manifest, planHash, applied } = reviewed(file);
  const { plan } = review;
  const { live, livePath, out } = plan;
  const before = livePath && live ? readCapture(livePath, live.digest) : undefined;
  const hook = new Set<string>(),
    data = new Set<string>(),
    portal = new Set<string>(live?.issues ?? ['LIVE_INVENTORY']);
  if (!applied || !manifest) hook.add('APPLY_REQUIRED');
  else checkSummary(out, manifest);
  if (fs.existsSync(lockPath(plan.to)) || fs.existsSync(path.join(out, 'journal.json'))) hook.add('APPLY_IN_PROGRESS');
  const blockers = applyBlockers(review, false);
  if (blockers.issues.length) hook.add('PLAN_REVIEW');
  if (!plan.envPath) portal.add('DEPLOYED_ENV_NAMES');
  for (const issue of live?.portal.blockers ?? [])
    if (['MONGODB_BELOW_4_4', 'FORM_CAPTURE_REQUIRED'].includes(issue)) portal.add(issue);
  let input: unknown;
  if (evidence) {
    try {
      input = readJson(evidence);
    } catch {
      /* Report malformed or missing logs as blocked. */
    }
  }
  const log = logSchema.safeParse(input);
  const runs = log.success ? log.data.runs : [];
  const window = log.success ? (log.data.windowSeconds ?? 0) : 0;
  if (!log.success) portal.add('MISSING_OR_INVALID_LOG');
  let publication: string | null = null;
  if (runs.length && applied) {
    try {
      publication = publicationHash(plan.to);
      if (!publication) hook.add('COMPILED_PUBLICATION_REQUIRED');
    } catch {
      hook.add('PACKAGE_REVIEW');
    }
  }
  const dashboards = dashboardReview(plan);
  const approvals = approvalHashes(plan, dashboards);
  let scenarioHash: string | undefined;
  try {
    scenarioHash = hash(json(readScenarios(scenarios ?? path.join(out, 'record-scenarios.json'))));
  } catch {
    data.add('RECORD_SCENARIOS_REVIEW');
  }
  if (!approvals.dashboardHash) portal.add('DASHBOARD_RESOLUTIONS_REQUIRED');
  const now = Date.now();
  let previous = Date.parse(before?.capturedAt ?? '');
  const results = runs.map((run, i) => {
    const issues: string[] = [];
    let verified = false,
      enforced = false;
    const dir = path.dirname(safePath(evidence!));
    const post = safePath(path.join(dir, i + 1 + '.post.json'));
    const start = Date.parse(run.startedAt),
      end = Date.parse(run.finishedAt);
    if (i > 0 && start === previous) portal.add('OVERLAPPING_EVIDENCE');
    if (!timing(run, previous, window, now)) issues.push('REHEARSAL_CONDITIONS');
    if (!(start >= previous && end > start && end <= now)) portal.add('INVALID_CHRONOLOGY');
    previous = end;
    try {
      const verification = readJson(path.join(dir, i + 1 + '.verify.json'));
      const proof = receipt.parse(verification.receipt);
      const at = Date.parse(proof.verifiedAt);
      if (proof.publicationHash !== publication) issues.push('STALE_DIST');
      verified =
        verification.operation === 'verify' &&
        verification.hook === 'verified (config)' &&
        verification.code === 'registration checks passed' &&
        verification.presentation === 'offline checks passed' &&
        proof.planHash === planHash &&
        proof.destinationHash === plan.destinationHash &&
        !!publication && proof.publicationHash === publication &&
        at >= start &&
        at <= end;
      enforced =
        verified &&
        proof.data &&
        !!scenarioHash &&
        proof.scenarioHash === scenarioHash &&
        proof.decisionHash === approvals.decisionHash &&
        !!approvals.dashboardHash && proof.dashboardHash === approvals.dashboardHash &&
        proof.indexHash === approvals.indexHash &&
        proof.indexHash === hash(json(run.indexes)) &&
        verification.runtime === 'enforced record checks passed' &&
        verification.data === 'sample round trips passed' &&
        verification.readiness === 'blocked pending restored portal checks' &&
        equal(verification.portal, live?.portal) &&
        equal(verification.issues, live?.portal.blockers) &&
        equal(verification.missingProbes, []) &&
        !('shadow' in verification) &&
        Number.isSafeInteger(verification.structural?.passed) &&
        verification.structural.passed > 0 &&
        verification.business?.passed === verification.structural.passed &&
        equal(verification.structural.issues, {}) &&
        equal(verification.business.issues, {}) &&
        verification.structural.failed === 0 &&
        verification.business?.failed === 0 &&
        verification.business.unresolved === 0 &&
        verification.malformed === 0 &&
        verification.unmapped === 0 &&
        verification.unresolved === 0;
    } catch {
      /* Missing or malformed receipts never qualify. */
    }
    if (!verified) issues.push('HOOK_VERIFY');
    if (!enforced) issues.push('ENFORCED_RECORD_VERIFY');
    try {
      if (!before) throw Error();
      const capture = liveEvidence(post, before.sourceVersion, now);
      const at = Date.parse(capture.capturedAt);
      if (
        at < start + 1000 * ((run.migrationSeconds ?? 0) + (run.reindexSeconds ?? 0)) ||
        at > end - 1000 * (run.restoreSeconds ?? 0) ||
        capture.issues.length
      )
        issues.push('INVALID_POST_CAPTURE');
      issues.push(...deployment(before, readCapture(post, capture.digest), run, plan.upgrade, dashboards?.expected));
    } catch {
      issues.push('POST_CAPTURE_REQUIRED');
    }
    const {
      restart,
      v4Restore,
      migrationSeconds,
      reindexSeconds,
      restoreSeconds,
      outageSeconds,
      manualFixes,
      fullSizeRestored,
      outboundBlocked,
      startedAt,
      finishedAt,
    } = run;
    return {
      clean: !issues.length,
      issues,
      restart,
      v4Restore,
      migrationSeconds,
      reindexSeconds,
      restoreSeconds,
      outageSeconds,
      manualFixes,
      fullSizeRestored,
      outboundBlocked,
      startedAt,
      finishedAt,
      ...dispositions(plan, verified, blockers.contributions),
    };
  });
  const pair = results.slice(-2);
  if (!pair.length || pair.some(r => r.issues.includes('HOOK_VERIFY'))) hook.add('FULL_VERIFY');
  if (!pair.length || pair.some(r => r.issues.includes('ENFORCED_RECORD_VERIFY') || r.issues.includes('DATA_CHECKS')))
    data.add('ENFORCED_RECORD_VERIFY');
  for (const r of pair)
    for (const issue of r.issues) {
      if (['DELETED_COUNTS', 'STAGE_COUNTS', 'STAGE_SAMPLES', 'AMBIGUOUS_STAGE', 'ATTACHMENTS'].includes(issue))
        data.add(issue);
      else if (!['HOOK_VERIFY', 'ENFORCED_RECORD_VERIFY', 'DATA_CHECKS'].includes(issue)) portal.add(issue);
    }
  if (!gate(results)) portal.add('TWO_CLEAN_RUNS_WITH_RESTART_AND_V4_RESTORE');
  if (!pair.length) for (const issue of live?.portal.blockers ?? []) portal.add(issue);
  if (runs.length >= 2) {
    const a = runs[runs.length - 2],
      b = runs[runs.length - 1];
    if (
      a.queueCollection !== b.queueCollection ||
      a.solrBefore !== b.solrBefore ||
      a.solrAfter !== b.solrAfter ||
      json(a.indexes) !== json(b.indexes)
    )
      portal.add('DIFFERENT_REHEARSAL_SETTINGS');
  }
  const names = new Set([
    ...plan.envNames,
    ...review.imageEnv.map(e => e.name).filter(n => /^sails_[\w@.-]+$/.test(n)),
  ]);
  const mappings = Array.from(names, n => mapping(plan, n));
  if (mappings.some(m => m.queueStore) && (runs.length < 2 || runs.slice(-2).some(run => !run.queueStoreReviewed)))
    portal.add('QUEUE_STORE_REVIEW');
  if (
    mappings.some(m => m.queueCollection) &&
    (runs.length < 2 || runs.slice(-2).some(run => !run.queueCollection || !run.queueStoreReviewed))
  )
    portal.add('QUEUE_COLLECTION_REVIEW');
  if (mappings.some(m => m.unsupported)) portal.add('NO_V5_READER');
  const ready = !(hook.size || data.size || portal.size);
  const last = runs.at(-1);
  const unresolved = { hook: [...hook], data: [...data], portal: [...portal] };
  const markdown = [
    '# Cutover — ' + (ready ? 'ready' : 'blocked'),
    '',
    '## Unresolved evidence',
    ...Object.entries(unresolved).map(([k, v]) => '- ' + k + ' — ' + (v.join(', ') || 'none')),
    '',
    '## Before the day',
    'Rehearse twice consecutively on recent full-size restored copies at production MongoDB version. Block outbound traffic inside the customer environment. Require zero manual fixes.',
    'Source ' +
      (before?.sourceVersion ?? 'unknown') +
      ' captured ' +
      (before?.capturedAt ?? 'unknown') +
      '. MongoDB ' +
      (before?.server ?? 'unknown') +
      '. Solr ' +
      (last?.solrBefore && last.solrAfter ? last.solrBefore + ' → ' + last.solrAfter : 'unverified') +
      '.',
    'Brands — ' +
      (before?.brands.map(display).join(', ') || 'unknown') +
      '. Dashboard rows — ' +
      (before?.dashboards?.length ?? 'unknown') +
      '. Unbranded forms — ' +
      (before?.unbrandedForms ?? 'unknown') +
      '.',
    ...(before?.records.map(r => '- ' + display(r.type) + ' / ' + display(r.step) + ' — ' + r.count) ?? []),
    ...(before?.deleted?.map(r => '- Deleted ' + display(r.type) + ' / ' + display(r.step) + ' — ' + r.count) ?? []),
    'Pending jobs needing review — ' +
      (before?.unverifiedJobs?.map(j => display(j.name) + ' (' + j.count + ')').join(', ') ||
        (before?.unverifiedJobs ? 'none' : 'unknown')),
    'Disabled unlocked recurring schedules — ' +
      (before?.disabledSchedules?.map(display).join(', ') || (before?.disabledSchedules ? 'none' : 'unknown')),
    'Agenda collection — ' +
      display(before?.queueCollection ?? 'agendaJobs') +
      ' → ' +
      display(last?.queueCollection ?? 'agendaJobs'),
    'For a separate Agenda store verify the effective database and collection, drain it and check pending jobs there. A nested db.address falls back to the portal database.',
    'Pending jobs — ' + (before ? before.jobs.map(display).join(', ') || 'none' : 'unknown'),
    ...(before
      ? candidates(before).map(i => {
          if (!i.definition && i.name === 'redboxOid_1' && i.keys[0]?.[0] === 'redboxOid') {
            const approval = last?.indexes.find(d => d.collection === 'storage.record' && d.name === i.name);
            return '- storage.record.redboxOid_1 — non-unique → unique. Duplicate OID groups ' +
              (before.duplicateOidGroups ?? 'unchecked') + '. Replacement ' +
              (approval?.approved ? 'approved' : 'unapproved') + '. Backup rollback ' +
              (approval?.rollbackTested ? 'tested' : 'unverified');
          }
          const d = last?.indexes.find(d => !d.collection && d.name === i.name);
          return (
            '- Form index ' +
            (sensitive.test(i.name) ? 'redacted' : JSON.stringify(i.definition ?? i.name)) +
            ' — ' +
            (d?.approved ? 'approved ' + d.decision : 'unapproved')
          );
        })
      : []),
    'Run REDBOX_DASHBOARD_PREFLIGHT_DIR=/private/review node app.js before migration. Review report.json and supply reviewed resolutions via REDBOX_DASHBOARD_MIGRATION_RESOLUTIONS.',
    'Keep integration secrets and sample data out of this report. Check roles and definitions on every brand.',
    'Effective refreshConfiguredDefinitions / bootstrapAlways — ' +
      (last ? last.refreshConfiguredDefinitions + ' / ' + last.bootstrapAlways : 'unverified'),
    ...portalGuidance,
    'Confirm deployed variable paths and precedence on the restored portal.',
    ...mappings.map(m => m.line),
    'Set integration secrets in AppConfig or the deployment secret store before enabling triggers or jobs.',
    'Agree the outage window (' +
      (window || 'unknown') +
      ' seconds), latest rollback time and decision maker. Notify users and tell API clients about changed endpoints and metadata paths.',
    ...results.map(
      (r, i) =>
        '- Run ' +
        (i + 1) +
        ' — migration / reindex / full restore / outage (seconds) ' +
        [r.migrationSeconds, r.reindexSeconds, r.restoreSeconds, r.outageSeconds].map(n => n ?? 'unknown').join(' / ') +
        '. Manual fixes ' +
        (r.manualFixes ?? 'unknown') +
        ', full-size restored ' +
        r.fullSizeRestored +
        ', outbound blocked ' +
        r.outboundBlocked +
        '. Restart ' +
        r.restart +
        ', v4 restore ' +
        r.v4Restore +
        '. ' +
        JSON.stringify(r.counts) +
        ' ' +
        (r.issues.join(', ') || 'clean')
    ),
    '',
    '## On the day',
    '1. Stop user access and scheduled jobs. Drain the queue and stop every v4 instance.',
    '2. Back up portal DB, record storage and attachments. Confirm restore. Recheck exact index definitions and resolve only approved conflicts.',
    '3. Start one v5 instance with users and outbound traffic blocked. Wait for migrations. There is no cross-instance lock.',
    '4. Rebuild Solr from scratch. Direct migration updates bypass indexing. Enable index jobs and wait for the queue to empty.',
    '5. Compare counts by type and stage, dashboard IDs, administrator edits and retained indexes. Open, save and download a sample per stage. Repeat anonymous, researcher and administrator access checks.',
    '6. Decide go or no-go. Only on go restore outbound access, open to users, enable remaining jobs and scale up.',
    '',
    '## Rollback',
    'Restore all backup stores with v4 images and configuration. Verify login, record reads, attachments and access before reopening. v4 may not read migrated rows. All v5 edits are lost, so finish checks before opening access. Keep images, configuration and backup through the rollback period.',
    '',
  ].join('\n');
  if (!dry) {
    separate(
      ...['cutover.md', 'cutover.json'].map(n => path.join(out, n)),
      ...[plan.decisionPath, plan.envPath, livePath, evidence].filter((s): s is string => !!s).map(s => safePath(s))
    );
    save(out, markdown, { planHash, ready, unresolved, windowSeconds: window, results });
  }
  return { ready, markdown, results };
}
