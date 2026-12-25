import {createSinonStubLogger} from "../logger.test";

let expect: Chai.ExpectStatic;
import("chai").then(mod => expect = mod.expect);
import * as sinon from 'sinon';
import { setupServiceTestGlobals, cleanupServiceTestGlobals, createMockSails } from './testHelper';

describe('FormVocabularyService', function () {
  let mockSails: any;
  let FormVocabularyService: any;

  beforeEach(function () {
    mockSails = createMockSails({
      config: {
        appPath: '/app',
        vocab: {
          external: {
            testProvider: {
              url: 'https://external.example.com/search?q=${query}',
              method: 'get',
              options: {}
            }
          },
          services: {
            testLookup: {
              serviceName: 'LookupTestService',
              methodName: 'lookupPeople',
              options: { includeInactive: true }
            },
            dataciteDois: {
              serviceName: 'DoiService',
              methodName: 'lookupDataciteDois',
              options: {
                baseUrl: 'https://api.datacite.org',
                timeoutMs: 10000,
                maxRows: 25,
                defaultParams: {
                  'disable-facets': true,
                  state: 'findable',
                  sort: 'relevance'
                },
                fields: ['doi', 'titles', 'publisher', 'publicationYear', 'types', 'url'],
                valueField: 'doi',
                includeRaw: true,
                allowEmptySearch: false
              }
            }
          },
          queries: {
            'db-source': {
              querySource: 'database',
              databaseQuery: { queryName: 'test-query' },
              queryField: { type: 'text', property: 'text_field' },
              userQueryFields: [{ property: 'user_field', userValueProperty: 'username' }]
            },
            'solr-source': {
              querySource: 'solr',
              searchQuery: { baseQuery: 'q=*:*', searchCore: 'core1' },
              queryField: { type: 'text', property: 'text_field' },
              userQueryFields: [{ property: 'user_field', userValueProperty: 'username' }]
            }
          }
        },
        search: {
          serviceName: 'solrsearchservice'
        }
      },
      log: createSinonStubLogger(sinon),
      services: {
        solrsearchservice: {
          searchAdvanced: sinon.stub().resolves({ response: { docs: [] } })
        },
        lookuptestservice: {
          lookupPeople: sinon.stub().resolves({
            data: [
              { label: 'Jane Doe', value: 'party-1', raw: { id: 'party-1' } }
            ],
            meta: { total: 1 }
          })
        },
        doiservice: {
          lookupDataciteDois: sinon.stub().resolves({
            data: [
              { label: 'Example DOI', value: '10.1000/example', raw: { id: '10.1000/example' } }
            ],
            meta: { total: 1, source: 'datacite' }
          })
        }
      }
    });

    setupServiceTestGlobals(mockSails);

    (global as any).NamedQueryService = {
      getNamedQueryConfig: sinon.stub().resolves({}),
      performNamedQueryFromConfig: sinon.stub().resolves({ records: [] })
    };

    delete require.cache[require.resolve('../../src/services/FormVocabularyService')];
    const { Services } = require('../../src/services/FormVocabularyService');
    FormVocabularyService = new Services.FormVocabulary();
  });

  afterEach(function () {
    cleanupServiceTestGlobals();
    delete (global as any).NamedQueryService;
    sinon.restore();
  });

  it('inspects database text and user bindings before applying defaults', async () => {
    const queryParams = { text_field: { required: true }, user_field: { required: true },
      title: { required: true, whenUndefined: 'defaultValue', defaultValue: '' } };
    (global as any).NamedQueryService.getNamedQueryConfig.resolves({ queryParams });
    const inspect = () => FormVocabularyService.inspectNamedQueryLookup('db-source', {}, 'rdmp');
    const issues = await inspect();
    expect(issues).to.have.length(1);
    expect(issues[0].reason).to.equal('title is a required parameter');
    queryParams.title.required = false;
    expect(await inspect()).to.deep.equal([]);
  });

  it('rejects stale optional bindings and recognizes parameters consumed by active templates', async () => {
    const alias = mockSails.config.vocab.queries['db-source'];
    const lookup = (global as any).NamedQueryService.getNamedQueryConfig;
    const inspect = () => FormVocabularyService.inspectNamedQueryLookup('db-source', {}, 'rdmp');
    lookup.resolves(require('../../../../bootstrap-data/namedqueries/listParties.json'));
    alias.queryField.property = 'title';
    alias.userQueryFields = [{ property: 'email', userValueProperty: 'email' }];
    expect((await inspect()).map((d: { reason: string }) => d.reason)).to.deep.equal([
      'Undeclared lookup parameter: title', 'Undeclared lookup parameter: email',
    ]);
    alias.queryField.property = 'search';
    alias.userQueryFields = [];
    expect(await inspect()).to.deep.equal([]);
    alias.queryField.property = 'title';
    alias.userQueryFields = [{ property: 'email', userValueProperty: 'email' }];
    const queryParams = {
      search: { template: '{{toLower paramMap.title}}', whenUndefined: 'defaultValue' },
      owner: { template: 'paramMap["email"]' },
    };
    lookup.resolves({ queryParams });
    expect(await inspect()).to.deep.equal([]);
    queryParams.search.template = '{{toLower (lookup paramMap "title")}}';
    queryParams.owner.template = '{{lookup paramMap "email"}}';
    expect(await inspect()).to.deep.equal([]);
    queryParams.search.whenUndefined = 'ignore';
    expect((await inspect())[0].reason).to.equal('Undeclared lookup parameter: title');
    queryParams.search.whenUndefined = 'defaultValue';
    queryParams.search.template = '{{! paramMap.title }}{{paramMap.titleSuffix}}';
    expect((await inspect())[0].reason).to.equal('Undeclared lookup parameter: title');
  });

  it('resolves Handlebars contexts and literal lookups without accepting unrelated keys', async () => {
    const alias = mockSails.config.vocab.queries['db-source'];
    alias.userQueryFields = [];
    const search = { template: '' };
    (global as any).NamedQueryService.getNamedQueryConfig.resolves({ queryParams: { search } });
    const inspect = () => FormVocabularyService.inspectNamedQueryLookup('db-source', {}, 'rdmp');
    for (const template of [
      '{{#with paramMap}}{{toLower title}}{{/with}}',
      '{{lookup @root.paramMap "title"}}',
      '{{#with paramMap as |p|}}{{lookup p "title"}}{{/with}}',
      '{{#with paramMap as |p|}}{{#with p.title}}{{../title}}{{/with}}{{/with}}',
      '{{#with paramMap as |p|}}{{#if value}}{{p.title}}{{/if}}{{/with}}',
      '{{#with @root as |r|}}{{r.paramMap.title}}{{/with}}',
      '{{#with paramMap}}{{lookup this "title"}}{{/with}}',
      '{{#with value}}{{../paramMap.title}}{{/with}}',
    ]) {
      search.template = template;
      alias.queryField.property = 'title';
      expect(await inspect(), template).to.deep.equal([]);
      alias.queryField.property = 'stale';
      expect((await inspect())[0]?.code, template).to.equal('LOOKUP_PARAMETER_UNKNOWN');
    }
  });

  it('skips unknown keys across a query with opaque parameter access while preserving required checks', async () => {
    const search = { template: '' };
    const queryParams = { search, owner: { required: true } };
    (global as any).NamedQueryService.getNamedQueryConfig.resolves({ queryParams });
    for (const template of [
      'paramMap', '{{lookup paramMap value}}', '{{helper paramMap}}', '{{> filter}}',
      '{{#each paramMap}}{{this}}{{/each}}', '{{#with paramMap as |p|}}{{helper p}}{{/with}}',
      '{{helper data=@root.paramMap}}', '{{#with paramMap}}{{lookup this @root.value}}{{/with}}',
    ]) {
      search.template = template;
      const issues = await FormVocabularyService.inspectNamedQueryLookup('db-source', {}, 'rdmp');
      expect(issues.map((d: { code: string }) => d.code), template).to.deep.equal(['LOOKUP_PARAMETER_REQUIRED']);
    }
  });

  describe('buildNamedQueryParamMap', function () {
    it('should build param map from config and user', function () {
      const config = mockSails.config.vocab.queries['db-source'];
      const user = { username: 'testuser' };

      const params = FormVocabularyService.buildNamedQueryParamMap(config, 'search text', user);

      expect(params.text_field).to.equal('search text');
      expect(params.user_field).to.equal('testuser');
    });
  });

  describe('buildSolrParams (private)', function () {
    it('should build solr query parameters', function () {
      const brand = { id: 'brand-1' };
      const config = mockSails.config.vocab.queries['solr-source'];
      const user = { username: 'testuser' };

      const query = (FormVocabularyService as any).buildSolrParams(brand, 'search text', config, 0, 10, 'json', user);

      expect(query).to.be.instanceOf(URLSearchParams);
      expect(query.get('q')).to.equal('*:*');
      expect(query.getAll('fq')).to.deep.equal([
        'metaMetadata_brandId:brand-1',
        'text_field:search text*',
        'user_field:testuser',
      ]);
    });

    it('preserves ampersands in dynamic filter values', function () {
      const brand = { id: 'brand-1' };
      const config = mockSails.config.vocab.queries['solr-source'];
      const user = { username: 'alice&bob' };

      const query = (FormVocabularyService as any).buildSolrParams(brand, 'research & data', config, 0, 10, 'json', user);

      expect(query.getAll('fq')).to.deep.equal([
        'metaMetadata_brandId:brand-1',
        'text_field:research & data*',
        'user_field:alice&bob',
      ]);
    });

    it('maps a raw base expression to the required q parameter', function () {
      const brand = { id: 'brand-1' };
      const config = _.cloneDeep(mockSails.config.vocab.queries['solr-source']);
      config.searchQuery.baseQuery = 'type:vocabulary&fq=status:active';

      const query = (FormVocabularyService as any).buildSolrParams(
        brand, '', config, 0, 10, 'json', { username: 'testuser' }
      );

      expect(query.get('q')).to.equal('type:vocabulary');
      expect(query.getAll('fq')).to.deep.equal([
        'status:active',
        'metaMetadata_brandId:brand-1',
        'user_field:testuser',
      ]);
    });
  });

  describe('findRecords', function () {
    it('should query database source', async function () {
      const brand = { id: 'brand-1' };
      const user = { username: 'testuser' };

      await FormVocabularyService.findRecords('db-source', brand, 'query', 0, 10, user);

      expect((global as any).NamedQueryService.getNamedQueryConfig.called).to.be.true;
      expect((global as any).NamedQueryService.performNamedQueryFromConfig.called).to.be.true;
    });

    it('should query solr source', async function () {
      const brand = { id: 'brand-1' };
      const user = { username: 'testuser' };

      await FormVocabularyService.findRecords('solr-source', brand, 'query', 0, 10, user);

      expect(mockSails.services.solrsearchservice.searchAdvanced.called).to.be.true;
    });

    it('rejects unknown query vocabularies', async function () {
      const brand = { id: 'brand-1' };
      const user = { username: 'testuser' };

      try {
        await FormVocabularyService.findRecords('missing-source', brand, 'query', 0, 10, user);
        throw new Error('Expected missing query vocabulary to throw');
      } catch (error) {
        expect((error as { code?: string }).code).to.equal('query-vocab-not-configured');
      }
    });
  });

  describe('findInExternalService', function () {
    it('keeps punctuation and Unicode inside a single URL parameter', function () {
      const interpolate = FormVocabularyService.getTemplateStringFunction(
        'https://external.example.com/search?q=${query}&rows=7', 'testProvider'
      );
      const term = ' café & Zealand#x?admin=true + 20% ';
      const url = new URL(interpolate({ query: term }));
      expect([...url.searchParams.keys()]).to.deep.equal(['q', 'rows']);
      expect(url.searchParams.get('q')).to.equal(term);
      expect(url.hash).to.equal('');
    });

    it('escapes literal Solr punctuation while retaining the configured prefix wildcard', function () {
      const interpolate = FormVocabularyService.getTemplateStringFunction(
        'https://external.example.com/select?q=basic_name%3A(${query|solr}*)&rows=7', 'testProvider'
      );
      for (const term of ['Australia & Zealand', 'SCU " : & no-place', 'a+b?c*d\\e', 'café Δ']) {
        const url = new URL(interpolate({ query: term }));
        const escaped = term.replace(/[+\-&|!(){}\[\]^"~*?:\\]/g, '\\$&');
        expect(url.searchParams.get('q')).to.equal(`basic_name:(${escaped}*)`);
        expect([...url.searchParams.keys()]).to.deep.equal(['q', 'rows']);
      }
    });

    it('rejects unsupported interpolation modifiers', function () {
      const interpolate = FormVocabularyService.getTemplateStringFunction(
        'https://external.example.com/search?q=${query|eval}', 'testProvider'
      );
      expect(() => interpolate({ query: 'x' })).to.throw('unsupported template path');
    });

    it('treats slash and Boolean syntax as literal Solr input and trims only its boundary whitespace', function () {
      const interpolate = FormVocabularyService.getTemplateStringFunction(
        'https://external.example.com/select?q=basic_name:(${query|solr}*)&raw=${query}', 'testProvider'
      );
      const term = ' /foo/ AND New York NOT OR ';
      const url = new URL(interpolate({ query: term }));
      expect(url.searchParams.get('q')).to.equal('basic_name:(\\/foo\\/ \\AND New York \\NOT \\OR*)');
      expect(url.searchParams.get('raw')).to.equal(term);
    });

    it('escapes every Lucene punctuation character along with slash and backslash', function () {
      const interpolate = FormVocabularyService.getTemplateStringFunction(
        'https://external.example.com/select?q=basic_name:(${query|solr}*)', 'testProvider'
      );
      const term = '+-&|!(){}[]^"~*?:\\/end';
      const escaped = String.raw`\+\-\&\|\!\(\)\{\}\[\]\^\"\~\*\?\:\\\/end`;
      expect(new URL(interpolate({ query: term })).searchParams.get('q')).to.equal(`basic_name:(${escaped}*)`);
    });

    it('preserves literal backslashes before slash, punctuation and Boolean tokens', function () {
      const interpolate = FormVocabularyService.getTemplateStringFunction(
        'https://external.example.com/select?q=basic_name:(${query|solr}*)&raw=${query}', 'testProvider'
      );
      for (const [term, escaped] of [
        [String.raw`\/foo/`, String.raw`\\\/foo\/`],
        [String.raw`\\NOT`, String.raw`\\\\\NOT`],
        [String.raw`\NOT /foo/`, String.raw`\\\NOT \/foo\/`],
        [String.raw`\) OR *:*`, String.raw`\\\) \OR \*\:\*`],
        [String.raw`\AND\OR\NOT`, String.raw`\\\AND\\\OR\\\NOT`],
      ]) {
        const url = new URL(interpolate({ query: term }));
        expect(url.searchParams.get('q')).to.equal(`basic_name:(${escaped}*)`);
        expect(url.searchParams.get('raw')).to.equal(term);
      }
    });

    it('interpolates simple property paths without executing code', function () {
      const interpolate = (FormVocabularyService as any).getTemplateStringFunction(
        'https://external.example.com/search?q=${query}&dept=${user.department}&id=${results.0.id}',
        'testProvider'
      );

      const actual = interpolate({
        query: 'smith',
        user: { department: 'science' },
        results: [{ id: 42 }]
      });

      expect(actual).to.equal('https://external.example.com/search?q=smith&dept=science&id=42');
    });

    it('rejects unknown external providers', async function () {
      try {
        await FormVocabularyService.findInExternalService('missingProvider', { options: { query: 'smith' } });
        throw new Error('Expected missing external provider to throw');
      } catch (error) {
        expect((error as { code?: string }).code).to.equal('external-vocab-not-configured');
      }
    });

    it('rejects unsafe external template expressions', async function () {
      mockSails.config.vocab.external.badTemplate = {
        url: 'https://external.example.com/search?q=${query.toUpperCase()}',
        method: 'get',
        options: {}
      };

      try {
        await FormVocabularyService.findInExternalService('badTemplate', { options: { query: 'smith' } });
        throw new Error('Expected unsafe template to throw');
      } catch (error) {
        expect((error as { code?: string }).code).to.equal('external-vocab-invalid-config');
      }
    });
  });

  describe('findInServiceLookup', function () {
    it('returns normalized service lookup response', async function () {
      const brand = { id: 'brand-1', name: 'Default', css: '', roles: [] };
      const response = await FormVocabularyService.findInServiceLookup('testLookup', {
        search: 'jan',
        start: 0,
        rows: 25,
        branding: 'default',
        portal: 'rdmp',
        brand,
        user: { username: 'user1' }
      });

      expect(response).to.deep.equal({
        data: [
          { label: 'Jane Doe', value: 'party-1', sourceType: 'service', raw: { id: 'party-1' } }
        ],
        meta: { total: 1 }
      });
      expect(mockSails.services.lookuptestservice.lookupPeople.calledOnce).to.be.true;
      const requestArg = mockSails.services.lookuptestservice.lookupPeople.firstCall.args[0];
      expect(requestArg).to.include({
        serviceId: 'testLookup',
        search: 'jan',
        start: 0,
        rows: 25,
        branding: 'default',
        portal: 'rdmp'
      });
      expect(requestArg.options).to.deep.equal({ includeInactive: true });
    });

    it('rejects unknown service lookup ids', async function () {
      try {
        await FormVocabularyService.findInServiceLookup('missingLookup', {
          search: '',
          start: 0,
          rows: 25,
          branding: 'default',
          portal: 'rdmp',
          brand: { id: 'brand-1' },
          user: {}
        });
        throw new Error('Expected missing lookup to throw');
      } catch (error) {
        expect((error as { code?: string }).code).to.equal('service-lookup-not-configured');
      }
    });

    it('rejects missing target service methods', async function () {
      mockSails.config.vocab.services.badTarget = {
        serviceName: 'LookupTestService',
        methodName: 'missingMethod'
      };

      try {
        await FormVocabularyService.findInServiceLookup('badTarget', {
          search: '',
          start: 0,
          rows: 25,
          branding: 'default',
          portal: 'rdmp',
          brand: { id: 'brand-1' },
          user: {}
        });
        throw new Error('Expected invalid target to throw');
      } catch (error) {
        expect((error as { code?: string }).code).to.equal('service-lookup-invalid-target');
      }
    });

    it('rejects invalid service lookup responses', async function () {
      mockSails.services.lookuptestservice.lookupPeople.resolves({ meta: { total: 0 } });

      try {
        await FormVocabularyService.findInServiceLookup('testLookup', {
          search: '',
          start: 0,
          rows: 25,
          branding: 'default',
          portal: 'rdmp',
          brand: { id: 'brand-1' },
          user: {}
        });
        throw new Error('Expected invalid response to throw');
      } catch (error) {
        expect((error as { code?: string }).code).to.equal('service-lookup-invalid-response');
      }
    });

    it('rejects invalid service lookup options', async function () {
      mockSails.services.lookuptestservice.lookupPeople.resolves({
        data: [{ label: '', value: 'party-1' }]
      });

      try {
        await FormVocabularyService.findInServiceLookup('testLookup', {
          search: '',
          start: 0,
          rows: 25,
          branding: 'default',
          portal: 'rdmp',
          brand: { id: 'brand-1' },
          user: {}
        });
        throw new Error('Expected invalid option to throw');
      } catch (error) {
        expect((error as { code?: string }).code).to.equal('service-lookup-invalid-response');
      }
    });

    it('resolves the default dataciteDois provider to DoiService.lookupDataciteDois', async function () {
      const brand = { id: 'brand-1', name: 'Default', css: '', roles: [] };

      const response = await FormVocabularyService.findInServiceLookup('dataciteDois', {
        search: 'climate data',
        start: 0,
        rows: 25,
        branding: 'default',
        portal: 'rdmp',
        brand,
        user: { username: 'user1' }
      });

      expect(response).to.deep.equal({
        data: [
          { label: 'Example DOI', value: '10.1000/example', sourceType: 'service', raw: { id: '10.1000/example' } }
        ],
        meta: { total: 1, source: 'datacite' }
      });
      expect(mockSails.services.doiservice.lookupDataciteDois.calledOnce).to.be.true;
      expect(mockSails.services.doiservice.lookupDataciteDois.firstCall.args[0]).to.include({
        serviceId: 'dataciteDois',
        search: 'climate data',
        start: 0,
        rows: 25,
        branding: 'default',
        portal: 'rdmp'
      });
    });
  });

  describe('getResultObjectMappings', function () {
    it('returns nested metadata for dotted typeahead mappings', function () {
      const config = { resultObjectMapping: {
        'metadata.fullName': '<%= record.name %>',
        'metadata.email': 'record.email',
        'metadata.orcid': 'record.orcid'
      } };
      const records = [{ name: 'A', email: 'a@example.org', orcid: '123' }];
      for (const source of [{ records }, { response: { docs: records } }]) {
        expect(FormVocabularyService.getResultObjectMappings(source, config)).to.deep.equal([
          { metadata: { fullName: 'A', email: 'a@example.org', orcid: '123' } }
        ]);
      }
    });

    it('should map results using template', function () {
      const results = { records: [{ title: 'Title 1' }] };
      const config = {
        resultObjectMapping: {
          mappedTitle: '<% return record.title %>'
        }
      };

      const mapped = FormVocabularyService.getResultObjectMappings(results, config);

      expect(mapped).to.have.length(1);
      expect(mapped[0].mappedTitle).to.equal('Title 1');
    });
  });

  describe('exports', function () {
    it('should export all public methods', function () {
      const exported = FormVocabularyService.exports();

      expect(exported).to.have.property('findInExternalService');
      expect(exported).to.have.property('findInServiceLookup');
      expect(exported).to.have.property('findRecords');
      expect(exported).to.have.property('buildNamedQueryParamMap');
      expect(exported).to.have.property('getResultObjectMappings');
    });
  });
});
