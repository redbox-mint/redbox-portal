const metadataPath = '/:branding/:portal/recordmeta(/*)';
const recordPath = '/:branding/:portal/record(/*)';

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

// Prisma stores ObjectIds in lowercase. Host labels and other IDs remain exact.
function canonical(id: string) {
  return /^[a-f\d]{24}$/i.test(id) ? id.toLowerCase() : id;
}

function reference(value: unknown) {
  return object(value) ? value.id : value;
}

interface Rule {
  path: string;
  role: string;
  roleName?: string;
  can_update?: unknown;
  can_read?: unknown;
  custom?: unknown;
}

function policy(rows: readonly unknown[], brand: string, stored: boolean, validId: (id: unknown) => boolean) {
  const rules: Rule[] = [];
  for (const row of rows) {
    if (!object(row)) return;
    if (stored || row.branding !== undefined) {
      const branding = reference(row.branding);
      if (!identifier(branding) || !validId(branding)) return;
      if (canonical(branding) !== brand) {
        if (stored) continue;
        return;
      }
    }
    const role = stored ? reference(row.role) : row.role;
    if (!identifier(role) || (stored && !validId(role)) || !identifier(row.path)) return;
    let roleName: string | undefined;
    if (stored && object(row.role)) {
      if ('branding' in row.role) {
        const roleBrand = reference(row.role.branding);
        if (!identifier(roleBrand) || canonical(roleBrand) !== brand) return;
      }
      if ('name' in row.role) {
        if (!identifier(row.role.name)) return;
        roleName = row.role.name;
      }
    }
    const { path, can_update, can_read, custom } = row;
    if (
      (can_update !== undefined && typeof can_update !== 'boolean') ||
      (can_read !== undefined && typeof can_read !== 'boolean')
    )
      return;
    rules.push({ path, role: canonical(role), roleName, can_update, can_read, custom });
  }
  return rules;
}

function metadata(rules: Rule[]) {
  return rules.filter(rule => rule.path.toLowerCase().includes('recordmeta'));
}

function stock(rule: Rule) {
  return rule.can_update === true && (rule.custom === undefined || rule.custom === '');
}

/** Recognize only the legacy pair. Leave all other stored policy under operator control. */
export function missingLibrarianMetadata(
  stored: readonly unknown[],
  configured: readonly unknown[],
  brandId: string,
  roleId: (name: string) => string | undefined,
  validId: (id: unknown) => boolean = identifier
) {
  if (!validId(brandId) || !Array.isArray(configured)) return;
  const brand = canonical(brandId);
  const current = policy(stored, brand, true, validId);
  if (!current || !current.some(rule => rule.path === recordPath && stock(rule))) return;
  const existing = metadata(current);
  if (existing.length !== 1 || existing[0].path !== metadataPath || !stock(existing[0])) return;

  const defaults = policy(configured, brand, false, validId);
  if (!defaults) return;
  const grants = metadata(defaults);
  if (grants.length !== 2 || !grants.every(rule => rule.path === metadataPath && stock(rule))) return;

  const librarianId = roleId('Librarians');
  const researcherId = roleId('Researcher');
  if (!librarianId || !researcherId || !validId(librarianId) || !validId(researcherId)) return;
  const librarian = canonical(librarianId);
  const researcher = canonical(researcherId);
  if (librarian === researcher || existing[0].role !== researcher) return;

  // A populated name must agree with its ID in both directions, even on other paths.
  for (const { role, roleName } of current) {
    if (roleName === undefined) continue;
    if ((role === librarian) !== (roleName === 'Librarians') || (role === researcher) !== (roleName === 'Researcher'))
      return;
  }
  const isLibrarian = (rule: Rule) => rule.role === 'Librarians' || rule.role === librarian;
  const isResearcher = (rule: Rule) => rule.role === 'Researcher' || rule.role === researcher;
  if (grants.filter(isLibrarian).length !== 1 || grants.filter(isResearcher).length !== 1) return;

  for (const rules of [current, defaults]) {
    const owned = rules.filter(rule => (rules === current ? rule.role === librarian : isLibrarian(rule)));
    const record = owned.filter(rule => rule.path === recordPath);
    if (
      record.length !== 1 ||
      !stock(record[0]) ||
      owned.some(rule => rule.can_read !== true && rule.can_update !== true)
    )
      return;
  }
  return { path: metadataPath, role: librarian, branding: brand, can_update: true };
}
