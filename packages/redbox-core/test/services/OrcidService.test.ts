import assert from 'node:assert/strict';
import { of } from 'rxjs';
import * as sinon from 'sinon';
import { Services } from '../../src/integrations/Orcid';
import { bindPeopleSearch, peopleSearch } from '../../src/config/peopleSearch.config';
import { baselineConfigurationFixtures } from '../configuration/legacyInventoryTypes';

describe('ORCID search ownership', () => {
  for (const label of ['orcid', 'nla']) {
    it('binds current and historical ' + label + ' searches to the selected instance', () => {
      const historical = baselineConfigurationFixtures.find(item => 'peopleSearch' in item);
      assert(historical && 'peopleSearch' in historical && historical.peopleSearch);
      const owner = new Services.Orcids({ url: 'https://example.invalid', method: 'GET' });
      assert.equal(typeof owner.searchOrcid, 'function');
      const result = of({ numFound: 0, items: [] });
      const search = sinon.stub(owner, 'searchOrcid').returns(result);
      try {
        for (const config of [peopleSearch, historical.peopleSearch]) {
          const bound = bindPeopleSearch(config, owner.searchOrcid.bind(owner));
          assert.equal(bound[label]('Ada Maria', 'Li', 3), result);
        }
        sinon.assert.calledTwice(search);
        for (const call of search.getCalls()) {
          assert.equal(call.thisValue, owner);
          assert.deepEqual(call.args, ['Ada Maria', 'Li', 3]);
        }
      } finally {
        search.restore();
      }
    });
  }
});
