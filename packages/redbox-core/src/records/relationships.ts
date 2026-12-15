import type { BrandingModel } from '../model/storage/BrandingModel';
import type { RecordRelationshipExpandOptions, RecordRelationshipGraph } from '../RecordsService';

type AnyRecord = Record<string, unknown>;

export async function filterRelationshipGraph(
  brand: BrandingModel,
  user: AnyRecord | undefined,
  graph: RecordRelationshipGraph,
  canView: (brand: BrandingModel, user: AnyRecord | undefined, record: AnyRecord) => Promise<boolean>,
  mode: 'brand-scoped' | 'legacy-api' = 'brand-scoped'
): Promise<RecordRelationshipGraph> {
  const legacy = mode === 'legacy-api';
  const brandId = brand?.id;
  const visible = new Set<string>();
  const groups = new Map<string, unknown[]>();
  const omitted = new Map(Object.entries(graph.omittedByAccess ?? {}));

  if (typeof brandId === 'string' && brandId.trim()) {
    for (const [type, records] of Object.entries(graph.relatedObjects ?? {})) {
      const kept: unknown[] = [];
      for (const value of records ?? []) {
        const record = value as AnyRecord;
        const oid = record?.redboxOid;
        if (typeof oid !== 'string' || !oid || oid.trim() !== oid) continue;

        const nestedBrand = (record.metaMetadata as AnyRecord | undefined)?.brandId;
        const dottedBrand = record['metaMetadata.brandId'];
        if (nestedBrand !== undefined && nestedBrand !== brandId) continue;
        if (dottedBrand !== undefined && dottedBrand !== brandId) continue;
        if (!legacy && nestedBrand === undefined && dottedBrand === undefined) continue;

        if ((legacy && oid === graph.rootOid) || (await canView(brand, user, record))) {
          visible.add(oid);
          kept.push(record);
        }
      }
      if (kept.length) groups.set(type, kept);
    }
  }

  const edges = (graph.edges ?? []).filter(edge => {
    // Legacy summaries can omit the source. A supplied source must always be visible.
    const sourceVisible = visible.has(edge.sourceOid) || (legacy && edge.sourceOid === undefined);
    if (sourceVisible && visible.has(edge.targetOid)) return true;

    omitted.set(edge.relationId, Number(omitted.get(edge.relationId) ?? 0) + 1);
    return false;
  });

  return {
    rootOid: graph.rootOid,
    edges,
    relatedObjects: Object.fromEntries(groups),
    omittedByAccess: Object.fromEntries(omitted),
  };
}

function csv(value: unknown): string[] | undefined {
  const normalized = String(value ?? '').trim();
  if (!normalized) return undefined;
  return normalized
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
}

export function relationshipOptions(query: Record<string, unknown>, defaultDepth = 1): RecordRelationshipExpandOptions {
  const depth = Number(query.relationshipDepth);
  const fields = String(query.fields ?? '').trim().toLowerCase();
  return {
    depth: Number.isFinite(depth) && depth >= 0 ? depth : defaultDepth,
    includeRelationIds: csv(query.relationshipIds),
    includeRecordTypes: csv(query.recordTypes),
    fields: fields === 'summary' ? 'summary' : 'full',
  };
}
