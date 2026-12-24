/** Local fixture spies shared by service suites. These are never installed as
 * Sails models or globals and never acquire a connection. */
export const repositoryFixtures: Record<string, any> = {};

/** Restore only the named spies, including any defaults installed by test/setup. */
export function scopeRepositoryFixtures(...names: string[]): void {
  let previous: Map<string, PropertyDescriptor | undefined>;
  beforeEach(() => {
    previous = new Map(names.map(name => [name, Object.getOwnPropertyDescriptor(repositoryFixtures, name)]));
  });
  afterEach(() => {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(repositoryFixtures, name, descriptor);
      else delete repositoryFixtures[name];
    }
  });
}
