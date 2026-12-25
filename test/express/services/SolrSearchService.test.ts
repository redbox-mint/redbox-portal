import { expect } from 'chai';
const { current, service } = require('../../helpers/portalFixture.cjs');
import { cloneDeep } from 'lodash';
import { randomUUID } from 'node:crypto';
const { Services: { SolrSearchService } } = require('@researchdatabox/redbox-core/dist/queries/Solr.js');

describe('The Solr Indexing Service', function () {
  let search: any;
  let config: any;
  before(async function () {
    this.timeout(120000);
    const selected = service('SolrSearchService');
    expect(selected).to.be.instanceOf(SolrSearchService);
    config = cloneDeep(selected.input.config);
    expect(Object.keys(config.cores)).not.to.be.empty;
    for (const core of Object.values<any>(config.cores)) {
      expect(core.options.host).to.be.oneOf(['127.0.0.1', 'localhost', 'solr']);
      expect(String(core.options.port)).to.match(/^[0-9]+$/);
      expect(core.options.core).to.match(/^[a-zA-Z0-9_.-]+$/);
    }
    search = new SolrSearchService({ ...selected.input, config, queue: undefined });
    await search.initialize();
  });

  it("Should start Indexing", async function () {
    const coreIds = Object.keys(config.cores);
    for (const coreId of coreIds) {
      this.timeout(5000);
      const oid = randomUUID();
      let record = {
        metaMetadata: {
          searchCore: coreId
        }
      };
      try {
        expect(await search.index(oid, record)).to.equal(true);
        const result = await search.searchAdvanced(coreId, null, 'test');
        current().log.debug("Index result: ");
        current().log.debug(result);
        expect(result).to.not.be.null &&
          expect(result).to.have.property('responseHeader')
            .and.to.have.property('status')
            .and.equal(0) &&
          expect(result).to.have.property('response')
            .and.to.have.property('numFound')
            .and.equal(0)
      } catch (error) {
        current().log.error(error);
        throw error;
      } finally {
        await search.solrDelete({ attrs: { data: { id: oid, searchCore: coreId } } });
      }
    }
  });

  it("Should produce a transformed document", function () {

    let coreIds = Object.keys(config.cores);
    for(let coreId of coreIds) {

      const core = config.cores[coreId];
      const original = Object.getOwnPropertyDescriptor(core, 'preIndex');
      let testPreIndexConfig = {
        move: [
          {
            source: 'movedPropertyOriginalPosition',
            dest: 'movedPropertyNewPosition'
          }
        ],
        copy: [
          {
            source: 'copiedPropertyOriginalPosition',
            dest: 'copiedPropertyNewPosition'
          }
        ],
        flatten: {
          special: [
            {
              source: 'specialFlattenObject',
              options: {
                safe: false,
                delimiter: '_'
              }
            }
          ]
        },
        jsonString: [{
          source: 'specialFlattenObject',
          dest: 'jsonStringifiedObject'
        }],
        template: [
          {
            template: '<%= data.specialFlattenObject.property1 + data.specialFlattenObject.property2 %>',
            dest: "templatespecialFlattenObjectProperty1AndProperty2"
          }
        ]
      }

      let testObject = {
        metaMetadata: {
          searchCore: coreId
        },
        movedPropertyOriginalPosition: "movedValue",
        copiedPropertyOriginalPosition: "copiedValue",
        specialFlattenObject: {
          property1: "value1",
          property2: "value2"
        }
      }

      try {
        config.cores[coreId].preIndex = testPreIndexConfig;

        let result = search.preIndex(testObject);

        // Test move function
        expect(result, 'movedPropertyOriginalPosition does not exist').to.not.have.property('movedPropertyOriginalPosition');
        expect(result, 'movedPropertyNewPosition exists and has correct value').to.have.property('movedPropertyNewPosition').and.equal("movedValue");

        // Test copy function
        expect(result, 'copiedPropertyOriginalPosition exists and has correct value').to.have.property('copiedPropertyOriginalPosition').and.equal("copiedValue");
        expect(result, 'copiedPropertyNewPosition exists and has correct value').to.have.property('copiedPropertyNewPosition').and.equal("copiedValue");

        // Test special flatten function
        expect(result, 'specialFlattenObject_property1 exists and has correct value').to.have.property('specialFlattenObject_property1').and.equal("value1");
        expect(result, 'specialFlattenObject_property2 exists and has correct value').to.have.property('specialFlattenObject_property2').and.equal("value2");

        // Test jsonString function
        expect(result, 'stringified version of specialFlattenObject exists on property jsonStringifiedObject').to.have.property('jsonStringifiedObject').and.equal(JSON.stringify(testObject.specialFlattenObject));

        // Test template function
        expect(result, 'template evaluated correctly and stored into property templatespecialFlattenObjectProperty1AndProperty2').to.have.property('templatespecialFlattenObjectProperty1AndProperty2').and.equal('value1value2');

      } finally {
        if (original) Object.defineProperty(core, 'preIndex', original);
        else delete core.preIndex;
      }
    }
  });
});
