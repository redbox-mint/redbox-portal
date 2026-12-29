import assert from 'node:assert/strict';
import { of } from 'rxjs';
import { bindPeopleSearch, peopleSearch } from '../../src/config/peopleSearch.config';
import { baselineConfigurationFixtures } from './legacyInventoryTypes';

describe('people search bindings', () => {
  it('passes both current and historical labels to the selected owner without changing arguments or results', () => {
    const historical = baselineConfigurationFixtures.find(item => 'peopleSearch' in item);
    assert(historical && 'peopleSearch' in historical && historical.peopleSearch);
    const result = of({ matches: [] });
    const calls: unknown[][] = [];
    for (const config of [peopleSearch, historical.peopleSearch]) {
      const bound = bindPeopleSearch(config, (...args) => {
        calls.push(args);
        return result;
      });
      for (const name of ['orcid', 'nla']) assert.equal(bound[name]('Ada Maria', 'Li', 3), result);
    }
    assert.deepEqual(calls, Array(4).fill(['Ada Maria', 'Li', 3]));
  });

  it('keeps owners separate, preserves supplied functions and rejects unregistered paths', () => {
    const first = () => of(1);
    const second = () => of(2);
    assert.equal(bindPeopleSearch(peopleSearch, first).nla, first);
    assert.equal(bindPeopleSearch(peopleSearch, second).nla, second);
    assert.equal(bindPeopleSearch({ local: first }, second).local, first);
    assert.throws(() => bindPeopleSearch({ local: 'other.searchOrcid' }, first), /Unsupported/);
  });
});
