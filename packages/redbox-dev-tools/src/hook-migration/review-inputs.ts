import { dashboardProof } from './dashboard-proof';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { hash, json, readJson, safePath } from './files';
import { indexDecisions, type Plan } from './deployment';

// The plan decision digest covers record mappings and reviewed consumer patches.
// Dashboard and index approvals are separate from hook generation.
export function dashboardReview(plan: Plan) {
  try {
    const directory = path.join(plan.out, 'dashboard-review');
    const reports = readJson(path.join(directory, 'report.json'));
    const decisions = readJson(path.join(directory, 'resolutions.json'));
    if (!Array.isArray(reports) || !reports.length) return null;
    const digest = hash(json([reports, decisions]));
    // Core is an optional peer for commands that do not review migrations.
    const core: typeof import('@researchdatabox/redbox-core/dist/services/DashboardMigrationReview') = require('@researchdatabox/redbox-core/dist/services/DashboardMigrationReview');
    const parsed = core.parseResolutions(decisions);
    const expected = new Map<string, string>();
    for (const { brand, conversion, alreadyMigrated } of reports) {
      if (
        alreadyMigrated !== false ||
        typeof brand.id !== 'string' ||
        !brand.id ||
        expected.has(brand.name) ||
        !/^[a-f0-9]{64}$/.test(conversion.inputFingerprint) ||
        parsed.captureFingerprints[brand.name] !== conversion.inputFingerprint ||
        conversion.data.schemaVersion !== 1 ||
        !Array.isArray(conversion.targets)
      )
        return null;
      const resolved = core.resolveDashboard(brand, conversion, parsed);
      if (resolved.blocked !== undefined) return null;
      expected.set(brand.name, dashboardProof(brand.name, brand.id, resolved.data, resolved.migration));
    }
    return { digest, expected };
  } catch {
    // Core errors may contain settings. Report only the missing approval.
    return null;
  }
}

export function approvalHashes(plan: Plan, review = dashboardReview(plan)) {
  const indexes = safePath(path.join(plan.out, 'index-decisions.json'));
  return {
    decisionHash: plan.decisionHash,
    dashboardHash: review?.digest ?? null,
    indexHash: hash(json(indexDecisions.parse(fs.existsSync(indexes) ? readJson(indexes) : []))),
  };
}
