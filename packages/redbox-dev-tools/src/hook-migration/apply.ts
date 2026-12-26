import * as fs from 'node:fs';
import * as path from 'node:path';
import { Blocked, applyBlockers, convert, Review } from './convert';
import { hash, json, readJson, safePath } from './files';
import { loadManifest, Manifest } from './manifest';
import { planMigration } from './plan';
import { Change, commitChanges, lockPath } from './transaction';

export function reviewed(file: string) {
  const absolute = safePath(file);
  const saved: Review['plan'] = readJson(absolute);
  if (saved.version !== 2 || path.join(saved.out, 'plan.json') !== absolute)
    throw Error('Invalid plan location or version');
  const review = planMigration({
    from: saved.from,
    to: saved.to,
    out: saved.out,
    decisions: saved.decisionPath,
    v4Base: saved.base,
    v4BaseVersion: saved.snapshot,
    envNames: saved.envPath,
    liveInventory: saved.livePath,
  });
  const { plan } = review;
  const manifest = loadManifest(plan.out, plan.from, plan.to);
  const planHash = hash(json(saved));
  const applied = manifest?.planHash === planHash;
  if (applied) {
    if (
      saved.fingerprint !== plan.fingerprint ||
      saved.decisionHash !== plan.decisionHash ||
      saved.to !== plan.to ||
      saved.from !== plan.from ||
      plan.findings.some(f => ['EDITED_OUTPUT', 'MISSING_STARTER'].includes(f.code))
    ) {
      throw new Blocked('STALE_RESULT. Re-plan and inspect edits.');
    }
  } else if (json(saved) !== json(plan)) throw Error('Stale or edited plan. Re-run migrate-hook plan.');
  return { review, manifest, planHash, applied };
}

export function checkSummary(out: string, manifest: Manifest) {
  const file = safePath(path.join(out, 'summary.json'));
  if (!fs.existsSync(file) || hash(fs.readFileSync(file)) !== manifest.summaryHash)
    throw new Blocked('STALE_SUMMARY. Review and re-plan.');
}

export async function apply(file: string, scoped: boolean | 'presentation', dryRun: boolean) {
  const initial = reviewed(file);
  const { to, out } = initial.review.plan;
  const lock = lockPath(to);
  if (!dryRun) fs.writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
  try {
    const { review, manifest, planHash, applied } = reviewed(file);
    const { plan } = review;
    if (initial.planHash !== planHash) throw Error('Plan changed before lock');
    const issues = applyBlockers(review, scoped).issues;
    if (issues.length) throw new Blocked(issues.join('\n'));
    if (fs.existsSync(path.join(out, 'journal.json')))
      throw Error('Interrupted apply. Inspect journal.json and backups.');
    if (applied && manifest) {
      checkSummary(out, manifest);
      return [];
    }
    const { files, summary } = await convert(review);
    const changes: Change[] = [];
    const generated = { ...manifest?.files };
    for (const { file, action } of plan.operations) {
      if (action === 'unchanged') continue;
      const before = plan.destinations.find(d => d.file === file);
      const mode = before?.mode ?? 0o644;
      const after = files.get(file);
      if ((action === 'remove') !== (after === undefined)) throw new Blocked('OUTPUT_MISMATCH ' + file);
      generated[file] = after === undefined ? null : { hash: hash(after), mode };
      if (before?.hash !== generated[file]?.hash) changes.push({ file, before: before?.hash, after, mode });
      files.delete(file);
    }
    if (files.size) throw new Blocked('UNPLANNED_OUTPUT');
    const report = json({ version: 1, fingerprint: plan.fingerprint, decisions: plan.decisionHash, forms: summary });
    const next: Manifest = { version: 1, from: plan.from, to, planHash, summaryHash: hash(report), files: generated };
    for (const [file, after] of Object.entries({
      'summary.json': report,
      'manifest.json': json({ manifest: next, checksum: hash(json(next)) }),
    })) {
      const location = safePath(path.join(out, file));
      const before = fs.existsSync(location) ? hash(fs.readFileSync(location)) : undefined;
      if (file === 'summary.json' && before && before !== manifest?.summaryHash) throw new Blocked('EDITED_SUMMARY');
      if (before !== hash(after)) changes.push({ file, before, after, private: true, mode: 0o600 });
    }
    const fresh = reviewed(file);
    if (fresh.planHash !== planHash || fresh.applied) throw Error('Plan changed during conversion');
    if (!dryRun) commitChanges(to, out, changes);
    return changes.filter(c => !c.private).map(c => c.file);
  } finally {
    if (!dryRun) fs.unlinkSync(lock);
  }
}
