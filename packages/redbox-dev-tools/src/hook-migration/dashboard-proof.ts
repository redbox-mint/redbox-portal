// Also runs inside mongosh. Match DashboardSettings.fingerprint for JSON
// settings, retaining array order and sorting object keys.
export function dashboardProof(brand: string, id: string, settings: any, migration: any) {
  const digest = (value: unknown): string => {
    const canonical = JSON.stringify(value, (_, v) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map(k => [k, v[k]])
          )
        : v
    );
    return require('crypto').createHash('sha256').update(canonical).digest('hex');
  };
  const { migratedAt, initialised = [], ...provenance } = migration ?? {};
  const { workflows = {}, views = {}, contexts = {}, ...metadata } = settings;
  const targets: string[] = [];
  for (const [kind, owners] of Object.entries({ workflows, views })) {
    for (const [owner, steps] of Object.entries(owners as Record<string, object>)) {
      for (const [step, data] of Object.entries(steps)) targets.push(digest([id, [kind, owner, step], data]));
    }
  }
  for (const [mode, data] of Object.entries(contexts)) targets.push(digest([id, ['contexts', mode], data]));
  // Only the real initialiser writes these brand/path/settings fingerprints.
  // Missing or modified additions leave unmatched evidence and fail closed.
  const seeded = new Set<string>(initialised);
  const reviewed = targets.filter(target => !seeded.delete(target));
  if (seeded.size || reviewed.length + initialised.length !== targets.length) return digest('invalid seeds');
  return digest([brand, id, metadata, reviewed.sort(), provenance]);
}
