// Also runs inside mongosh. Exclude only the publication timestamp, which
// varies per restore. Canonicalise object keys but preserve dashboard order.
export function dashboardProof(brand: string, id: string, settings: unknown, migration: any) {
  const { migratedAt, ...provenance } = migration ?? {};
  const canonical = JSON.stringify([brand, id, settings, provenance], (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map(k => [k, v[k]])
        )
      : v
  );
  return require('crypto').createHash('sha256').update(canonical).digest('hex') as string;
}
