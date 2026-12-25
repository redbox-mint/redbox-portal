import { z } from 'zod';
import type { UpgradeRule } from '@researchdatabox/redbox-core';
import { Blocked } from './bootstrap';
import { hash, json } from './files';
import type { Review } from './convert';

const identifier = z.string().regex(/^[a-zA-Z0-9_-]+$/);
export const validFormId = (id: string) =>
  /^[a-zA-Z0-9_-][\w.-]*$/.test(id) &&
  !/(?:\.d|\.)$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(id) &&
  !['index', '_helpers'].includes(id.toLowerCase());
const context = z.tuple([identifier, identifier, z.string().refine(validFormId)]);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const upgradeSchema = z.strictObject({
  fingerprint: digest,
  contexts: z.array(z.strictObject({ from: context, to: context, sourcePackageType: identifier.optional() })),
  consumers: z.array(
    z.strictObject({
      model: z.enum(['report', 'namedquery']),
      key: identifier,
      field: z.enum(['columns', 'resultObjectMapping', 'mongoQuery', 'queryParams', 'sort', 'titleMetadataKey']),
      source: identifier.or(z.string().refine(validFormId)),
      target: identifier.or(z.string().refine(validFormId)),
      before: digest,
      after: digest,
    })
  ),
});
export const upgradeFile = 'src/migrations/records.ts';

export function migrationSource(plan: Review['plan'], rules: UpgradeRule[]) {
  const patches = plan.upgrade?.consumers ?? [];
  const sources = new Set<string>();
  for (const rule of rules) {
    const id = json(rule.from);
    if (sources.has(id) || rules.some(r => r !== rule && json(r.to) === id)) throw new Blocked('AMBIGUOUS_CONTEXT');
    sources.add(id);
    const keys = rule.moves.flatMap(m => [m.source, m.target]);
    if (new Set(keys).size !== keys.length) throw new Blocked('AMBIGUOUS_MOVE');
  }
  const fields = new Set<string>();
  for (const patch of patches) {
    const field = json([patch.model, patch.key, patch.field]);
    if (
      fields.has(field) ||
      (patch.field === 'titleMetadataKey' && patch.source !== 'title') ||
      (patch.model === 'report') !== (patch.field === 'columns') ||
      !rules.some(
        r =>
          r.moves.some(m => m.source === patch.source && m.target === patch.target) ||
          (['columns', 'resultObjectMapping', 'mongoQuery'].includes(patch.field) &&
            patch.source !== patch.target &&
            [...r.from, r.sourcePackageType].some(
              (v, i) => v === patch.source && (r.to[i] ?? r.destination?.packageType) === patch.target
            ))
      )
    )
      throw new Blocked('CONSUMER_REVIEW');
    fields.add(field);
  }
  const name = plan.identity.name + ':20261226T000000-records-' + hash(json([rules, patches])).slice(0, 16);
  const types = [...new Set(rules.map(r => r.from[0]))];
  // A destination can also be the source type of another rule. Keep every
  // destination visible when the runner rescans after an interruption.
  const functions = types.map(
    (_, i) =>
      `export function transform${i}(record: Record<string, unknown>): Record<string, unknown> { return transformReviewedRecord(record, rules); }`
  );
  const fixtures = rules.map(({ from, to, moves, destination }) => {
    function fixture([type, stage, form]: string[], key: 'source' | 'target') {
      return {
        metaMetadata: {
          type,
          form,
          ...(key === 'target' && destination ? { packageType: destination.packageType } : {}),
        },
        workflow: key === 'target' && destination ? destination.workflow : { stage },
        metadata: Object.fromEntries(moves.map(m => [m[key], m.shape === 'boolean' ? true : 'sample'])),
      };
    }
    return { before: fixture(from, 'source'), after: fixture(to, 'target') };
  });
  return {
    name,
    source: `import { reviewedUpgrade, transformReviewedRecord, type RedboxMigration, type UpgradeRule } from '@researchdatabox/redbox-core';
const rules: UpgradeRule[] = ${JSON.stringify(rules)};
${functions.join('\n')}
export const transforms = new Map([${types.map((t, i) => '[' + JSON.stringify(t) + ',transform' + i + ']').join(',')}]);
export const fixtures = ${JSON.stringify(fixtures)};
export const recordMigration: RedboxMigration = reviewedUpgrade(${JSON.stringify(name)}, transforms, ${JSON.stringify(patches)}, rules);
`,
  };
}
