import * as fs from 'node:fs';
import * as path from 'node:path';
import { hash, json, readJson, safePath } from './files';
import { indexDecisions, type Plan } from './deployment';

// The plan decision digest covers record mappings and reviewed consumer patches.
// Dashboard and index approvals are separate from hook generation.
export function approvalHashes(plan: Plan) {
  const dashboard = safePath(path.join(plan.out, 'dashboard-review', 'resolutions.json'));
  const indexes = safePath(path.join(plan.out, 'index-decisions.json'));
  return {
    decisionHash: plan.decisionHash,
    dashboardHash: fs.existsSync(dashboard) ? hash(json(readJson(dashboard))) : null,
    indexHash: hash(json(indexDecisions.parse(fs.existsSync(indexes) ? readJson(indexes) : []))),
  };
}
