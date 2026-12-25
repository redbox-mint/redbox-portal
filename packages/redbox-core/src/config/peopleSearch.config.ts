import type { Observable } from 'rxjs';

export type PeopleSearchFunction = (givenNames: string, surname: string, page: number) => Observable<unknown>;
export interface PeopleSearchConfig {
  [searchType: string]: PeopleSearchFunction | string;
}

// Both historic defaults query ORCID, including the NLA label.
export const peopleSearch: PeopleSearchConfig = {
  orcid: 'orcid.searchOrcid',
  nla: 'orcid.searchOrcid',
};

/** Convert only the historical ORCID declaration. Never resolve arbitrary object paths. */
export function bindPeopleSearch(
  configured: Readonly<Record<string, unknown>>,
  searchOrcid: PeopleSearchFunction
): Readonly<Record<string, PeopleSearchFunction>> {
  const bindings: Record<string, PeopleSearchFunction> = Object.create(null);
  for (const [name, operation] of Object.entries(configured)) {
    if (typeof operation === 'function') {
      bindings[name] = operation as PeopleSearchFunction;
    } else if (
      operation === 'orcid.searchOrcid' ||
      (typeof operation === 'string' && /^sails\.services\.orcidservice\.searchOrcid$/.test(operation))
    ) {
      bindings[name] = searchOrcid;
    } else {
      throw new Error('Unsupported people search operation');
    }
  }
  return Object.freeze(bindings);
}
