import UrlPattern from 'url-pattern';

export interface PathRule {
  readonly path?: string;
  readonly role: string | number | { readonly id?: string | number };
  readonly branding: string | number | { readonly id?: string | number; readonly name?: string };
  readonly can_read?: boolean;
  readonly can_update?: boolean;
}
export interface RuleRole {
  readonly id?: string | number;
}

function scalarId(id: unknown): string | undefined {
  if (typeof id === 'number' && Number.isSafeInteger(id)) return String(id);
  return typeof id === 'string' && id.length > 0 && id.trim() === id ? id : undefined;
}

function identifier(value: PathRule['role']): string | undefined {
  return scalarId(typeof value === 'object' && !Array.isArray(value) ? value?.id : value);
}

function normalizePath(path: string): string {
  return (path.length > 1 ? path.replace(/\/$/, '') : path).toLowerCase();
}

function compile(rule: PathRule) {
  if (typeof rule?.path !== 'string' || !rule.path.trim() || !identifier(rule.role) || !identifier(rule.branding)) {
    throw new Error('Path rules require a path, role ID and branding ID.');
  }
  // Only a configured rule defines the pattern. Requests supply the subject to its bound matcher.
  const pattern = new UrlPattern(normalizePath(rule.path));
  return { matchPath: pattern.match.bind(pattern), rule };
}

/** Bootstrap and explicit refresh own all reads. Requests see the last complete snapshot. */
export class PathRules {
  private patterns?: readonly ReturnType<typeof compile>[];
  private loading?: Promise<PathRule[]>;

  public constructor(private readonly read: () => Promise<PathRule[]>) {}

  public loadRules(): Promise<PathRule[]> {
    if (!this.loading) {
      this.loading = Promise.resolve()
        .then(() => this.read())
        .then(rows => {
          if (!Array.isArray(rows)) throw new Error('Expected an array of path rules.');
          // Array.from visits holes too. Publish only after every pattern has compiled.
          this.patterns = Array.from(structuredClone(rows), compile);
          return rows;
        })
        .finally(() => {
          this.loading = undefined;
        });
    }
    return this.loading;
  }

  public getRulesFromPath(path: string, brand: { readonly id?: string }): PathRule[] | null {
    if (!this.patterns) throw new Error('Initialize path rules before serving requests.');
    const normalized = normalizePath(path);
    const brandId = scalarId(brand?.id);
    const matched = this.patterns
      .filter(item => identifier(item.rule.branding) === brandId && item.matchPath(normalized) !== null)
      .map(item => item.rule);
    return matched.length ? structuredClone(matched) : null;
  }

  public canRead(rules: readonly PathRule[], roles: readonly RuleRole[], brandName: string): boolean {
    if (typeof brandName !== 'string' || !brandName.trim()) return false;
    return rules.some(rule => {
      const roleId = identifier(rule?.role);
      return (
        roleId !== undefined &&
        typeof rule.branding === 'object' &&
        identifier(rule.branding) !== undefined &&
        rule.branding.name === brandName &&
        roles.some(role => scalarId(role?.id) === roleId) &&
        (rule.can_read === true || rule.can_update === true)
      );
    });
  }

  public canWrite(rules: readonly PathRule[], roles: readonly RuleRole[], brandName: string): boolean {
    return this.canRead(
      rules.filter(rule => rule?.can_update === true),
      roles,
      brandName
    );
  }
}
