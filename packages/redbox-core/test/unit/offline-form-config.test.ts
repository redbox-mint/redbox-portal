import assert from 'node:assert/strict';
import { consoleLogger, FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { vocab } from '../../src/config/vocab.config';
import { buildOfflineLookupInventory, migrateFormConfigVerify } from '../../src/visitor/visitor-helpers';
import { ConstructFormConfigVisitor } from '../../src/visitor/construct.visitor';
import { VocabInlineFormConfigVisitor } from '../../src/visitor/vocab-inline.visitor';
import { MigrationV4ToV5FormConfigVisitor } from '../../src/visitor/migrate-config-v4-v5.visitor';

/** Dev-tools imports the verifier without lifting Sails or installing service globals. */
describe('offline form configuration verification', () => {
  const globals = [
    'sails',
    'BrandingService',
    'FormVocabularyService',
    'NamedQueryService',
    'RecordGraphqlService',
    'VocabularyService',
  ];
  let previous: Map<string, PropertyDescriptor | undefined>;
  let warnings: string[];
  const logger = {
    ...consoleLogger,
    warn: (message: unknown) => {
      warnings.push(String(message));
    },
  };
  const frame = (): FormConfigFrame =>
    JSON.parse(
      JSON.stringify({
        name: 'offline',
        componentDefinitions: [
          {
            name: 'party',
            component: { class: 'TypeaheadInputComponent', config: { sourceType: 'namedQuery', queryId: 'party' } },
            model: { class: 'TypeaheadInputModel', config: {} },
          },
        ],
      })
    );

  beforeEach(() => {
    warnings = [];
    previous = new Map(globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    for (const key of globals) Reflect.deleteProperty(globalThis, key);
  });
  afterEach(() => {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  it('checks offline references after expanding hook reusable definitions', async () => {
    const shared = frame().componentDefinitions;
    const vocabulary = frame().componentDefinitions[0];
    vocabulary.name = 'person';
    Reflect.deleteProperty(vocabulary.component.config!, 'queryId');
    Object.assign(vocabulary.component.config!, { sourceType: 'vocabulary', vocabRef: 'people' });
    shared.unshift(vocabulary);
    const form = JSON.parse(JSON.stringify({ name: 'offline', componentDefinitions: [
      { name: 'hook', component: { class: 'ReusableComponent' }, overrides: { reusableFormName: 'hook' } }
    ] }));
    const offline = { vocabRefs: new Set<string>(), queryIds: new Set<string>() };
    const verify = () => migrateFormConfigVerify(form, logger, { reusableFormDefs: { hook: shared }, offline });
    await assert.rejects(verify(), /Unknown vocabulary: people/);
    offline.vocabRefs.add('people');
    await assert.rejects(verify(), /Unknown named query: party/);
    offline.queryIds.add('party');
    assert.equal((await verify()).componentDefinitions[1].name, 'party');
  });

  it('resolves named-query typeaheads by queryId alone when vocabRef names the domain', async () => {
    const form = frame();
    const config = form.componentDefinitions[0].component.config!;
    Object.assign(config, { queryId: 'ror-search', vocabRef: 'ror' });
    const offline = { vocabRefs: new Set<string>(), queryIds: new Set(['ror-search']) };
    await migrateFormConfigVerify(form, logger, { offline });
    offline.vocabRefs.add('ror');
    offline.queryIds.clear();
    await assert.rejects(migrateFormConfigVerify(form, logger, { offline }), /Unknown named query: ror-search/);
    Object.assign(config, { queryId: '   ' });
    await assert.rejects(migrateFormConfigVerify(form, logger, { offline }), /typeaheadQueryId/);
  });

  it('accepts a JSON named-query typeahead without runtime globals and warns that compatibility is unverified', async () => {
    assert.ok(globals.every(key => !Reflect.has(globalThis, key)));
    const result = await migrateFormConfigVerify(frame(), logger);
    assert.equal(result.componentDefinitions[0].component.class, 'TypeaheadInputComponent');
    assert.ok(warnings.some(message => message.includes('compatibility is unverified in offline config tooling')));
  });
  it('checks nested component sources without interpreting model defaults as lookups', async () => {
    for (const sourceType of ['vocabulary', 'namedQuery']) {
      const child = frame().componentDefinitions[0];
      Object.assign(child.model!.config!, { defaultValue: { label: 'Alex', value: '123', sourceType } });
      const form = JSON.parse(JSON.stringify({ name: 'nested', componentDefinitions: [{
        name: 'group', model: { class: 'GroupModel', config: {} },
        component: { class: 'GroupComponent', config: { componentDefinitions: [child] } },
      }] }));
      const offline = { vocabRefs: new Set<string>(), queryIds: new Set<string>() };
      await assert.rejects(migrateFormConfigVerify(form, logger, { offline }), /Unknown named query: party/);
      offline.queryIds.add('party');
      await migrateFormConfigVerify(form, logger, { offline });
    }
  });

  for (const [sourceType, error] of [
    ['static', 'typeaheadStaticOptions'],
    ['vocabulary', 'typeaheadVocabRef'],
    ['query', 'typeaheadQueryId'],
    ['service', 'typeaheadServiceId'],
    ['external', 'typeaheadProvider'],
  ]) {
    it(`reports the component validator error for an incomplete migrated ${sourceType} source`, async () => {
      const migrated = await new MigrationV4ToV5FormConfigVisitor(logger).start({
        data: { name: 'incomplete', fields: [{
          class: 'VocabField', compClass: 'VocabFieldComponent',
          definition: { name: 'party', sourceType, ...(sourceType === 'static' ? { options: [] } : {}) },
        }] },
      });
      const offline = { vocabRefs: new Set<string>(), queryIds: new Set<string>() };
      await assert.rejects(migrateFormConfigVerify(migrated, logger, { offline }), new RegExp(error));
    });
  }

  for (const [sourceType, field, id, error] of [
    ['external', 'provider', 'ror', /Unknown external provider: ror/],
    ['service', 'serviceId', 'institutionalPeople', /Unknown service lookup: institutionalPeople/],
  ] as const) {
    it(`requires a registered ${sourceType} alias for migrated required VocabFields`, async () => {
      const form = await new MigrationV4ToV5FormConfigVisitor(logger).start({
        data: { name: 'legacy', fields: [{
          class: 'VocabField', compClass: 'VocabFieldComponent',
          definition: { name: 'party', required: true, sourceType, [field]: id },
        }] },
      });
      const otherIds = { vocabRefs: new Set([id]), queryIds: new Set([id]) };
      await assert.rejects(migrateFormConfigVerify(form, logger, { offline: otherIds }), error);
      const wrongRegistry = buildOfflineLookupInventory({
        external: { institutionalPeople: vocab.external.geonames },
        services: { ror: vocab.services.dataciteDois },
      }, []);
      await assert.rejects(migrateFormConfigVerify(form, logger, { offline: wrongRegistry }), error);
      const offline = buildOfflineLookupInventory({
        ...vocab,
        external: { ...vocab.external, ror: { method: 'get', url: 'https://example.org', options: {} } },
        services: { ...vocab.services, institutionalPeople: { serviceName: 'PeopleService', methodName: 'find' } },
      }, ['subjects']);
      assert.ok(offline.queryIds.has('party') && offline.vocabRefs.has('subjects'));
      assert.ok(offline.providerIds.has('geonames') && offline.serviceIds.has('dataciteDois'));
      await migrateFormConfigVerify(form, logger, { offline });
    });
  }

  it('resolves a required migrated database alias against merged queries and bootstrap JSON names', async () => {
    const form = await new MigrationV4ToV5FormConfigVisitor(logger).start({
      data: { name: 'legacy', fields: [{
        class: 'VocabField', compClass: 'VocabFieldComponent',
        definition: { name: 'party', required: true, sourceType: 'query', vocabQueryId: 'rdmp' },
      }] },
    });
    const verify = (queryName: string, sources: Parameters<typeof buildOfflineLookupInventory>[2] = {}) => {
      const rdmp = { ...vocab.queries.rdmp, databaseQuery: { queryName } };
      const offline = buildOfflineLookupInventory({ queries: { ...vocab.queries, rdmp } }, [], sources);
      return migrateFormConfigVerify(form, logger, { offline });
    };
    const definition = { collectionName: 'records', queryParams: {} };
    const bootstrapDefinitions = { 'namedqueries/listRDMPRecords.json': definition, 'listInstitutionRDMPRecords.txt': definition };
    await assert.rejects(verify('listInstitutionRDMPRecords', { bootstrapDefinitions }), /LOOKUP_QUERY_UNKNOWN: listInstitutionRDMPRecords/);
    await assert.rejects(verify('  '), /LOOKUP_QUERY_UNKNOWN/);
    await assert.rejects(verify('constructor'), /LOOKUP_QUERY_UNKNOWN/);
    await verify('listRDMPRecords', { bootstrapDefinitions });
    const namedQueries = { saved: { collectionName: 'records', queryParams: { title: { type: 'string' } } } };
    await verify('saved', { namedQueries });
    await assert.rejects(verify('saved', { namedQueries: { saved: {} } }), /LOOKUP_QUERY_INVALID/);
    await assert.rejects(verify('saved', { namedQueries, bootstrapDefinitions: { 'saved.json': { source: 'invalid' } } }), /LOOKUP_QUERY_INVALID/);
    await verify('saved', { namedQueries: { saved: {} }, bootstrapDefinitions: { 'saved.json': namedQueries.saved } });
    await assert.rejects(migrateFormConfigVerify(form, logger, { offline: buildOfflineLookupInventory({}, []) }), /LOOKUP_ALIAS_UNKNOWN/);
  });

  it('checks migrated text and user bindings against required parameters in a parsed RDMP seed', async () => {
    const form = await new MigrationV4ToV5FormConfigVisitor(logger).start({
      data: { name: 'legacy', fields: [{
        class: 'VocabField', compClass: 'VocabFieldComponent',
        definition: { name: 'party', required: true, sourceType: 'query', vocabQueryId: 'rdmp' },
      }] },
    });
    const saved = structuredClone(require('../../../../bootstrap-data/namedqueries/listRDMPRecords.json'));
    saved.queryParams.title.required = true;
    const verify = (rdmp = vocab.queries.rdmp) => migrateFormConfigVerify(form, logger, {
      offline: buildOfflineLookupInventory({ queries: { rdmp } }, [], {
        bootstrapDefinitions: { 'listRDMPRecords.json': saved },
      }),
    });
    const wrong = { ...vocab.queries.rdmp, queryField: vocab.queries.party.queryField };
    await assert.rejects(verify(wrong), /title is a required parameter/);
    await verify();
    await verify({ ...wrong, queryField: { type: 'none', property: '' }, userQueryFields: [{ property: 'title', userValueProperty: 'title' }] });
  });

  it('rejects stale text and user bindings even when the party search is optional', async () => {
    const form = await new MigrationV4ToV5FormConfigVisitor(logger).start({
      data: { name: 'legacy', fields: [{
        class: 'VocabField', compClass: 'VocabFieldComponent',
        definition: { name: 'party', required: true, sourceType: 'query', vocabQueryId: 'party' },
      }] },
    });
    const saved = structuredClone(require('../../../../bootstrap-data/namedqueries/listParties.json'));
    const verify = (party = vocab.queries.party) => migrateFormConfigVerify(form, logger, {
      offline: buildOfflineLookupInventory({ queries: { party } }, [], {
        bootstrapDefinitions: { 'listParties.json': saved },
      }),
    });
    await verify();
    await assert.rejects(verify({ ...vocab.queries.party, queryField: vocab.queries.rdmp.queryField }),
      /LOOKUP_PARAMETER_UNKNOWN: Undeclared lookup parameter: title/);
    await assert.rejects(verify({ ...vocab.queries.party, userQueryFields: [{ property: 'email', userValueProperty: 'email' }] }),
      /Undeclared lookup parameter: email/);
    saved.queryParams.search.whenUndefined = 'defaultValue';
    for (const template of [
      '{{#with paramMap}}{{toLower title}}{{/with}}',
      '{{lookup @root.paramMap "title"}}',
      '{{lookup paramMap value}}',
    ]) {
      saved.queryParams.search.template = template;
      await verify({ ...vocab.queries.party, queryField: vocab.queries.rdmp.queryField });
    }
  });

  it('rejects unsupported sources and accepts Solr without a database seed', () => {
    const query = { ...vocab.queries.party, searchQuery: { searchCore: 'records', baseQuery: '' } };
    const inspect = (querySource: string) => buildOfflineLookupInventory(
      JSON.parse(JSON.stringify({ queries: { test: { ...query, querySource } } })), []
    ).inspect('namedQuery', 'test', {});
    assert.deepEqual(inspect('unknown'), ['LOOKUP_SOURCE_INVALID']);
    assert.deepEqual(inspect('solr'), []);
  });

  it('checks Solr, external template and registered service targets without invoking them', () => {
    const inspect = buildOfflineLookupInventory({
      queries: { solr: { querySource: 'solr', queryField: vocab.queries.party.queryField, searchQuery: { searchCore: ' ', baseQuery: '' } } },
      external: { ...vocab.external, bad: { ...vocab.external.geonames, url: 'https://example.org/?q=${query|raw}' } },
      services: { ...vocab.services, missing: { serviceName: 'DoiService', methodName: 'missing' } },
    }, [], { serviceMethods: { doiservice: new Set(['lookupDataciteDois']) } }).inspect;
    assert.deepEqual(inspect('namedQuery', 'solr', {}), ['query-vocab-invalid-config']);
    assert.deepEqual(inspect('external', 'geonames', {}), []);
    assert.deepEqual(inspect('external', 'bad', {}), ['external-vocab-invalid-config']);
    assert.deepEqual(inspect('service', 'dataciteDois', {}), []);
    assert.deepEqual(inspect('service', 'missing', {}), ['service-lookup-invalid-target']);
  });

  it('reports all typeahead configuration failures before inventory errors', async () => {
    const form = frame();
    Object.assign(form.componentDefinitions[0].component.config!, { queryId: '', multiSelect: true });
    const offline = { vocabRefs: new Set<string>(), queryIds: new Set<string>() };
    await assert.rejects(migrateFormConfigVerify(form, logger, { offline }), /typeaheadQueryId.*typeaheadMultiSelect/);
  });

  describe('offline choice sources', () => {
    const offline = { vocabRefs: new Set(['subjects']), queryIds: new Set<string>() };
    const verify = (kind: string, config: Record<string, unknown>) => migrateFormConfigVerify(
      JSON.parse(JSON.stringify({ name: 'choices', componentDefinitions: [{
        name: 'subjects', component: { class: kind + 'Component', config },
        model: { class: kind + 'Model', config: {} },
      }] })), logger, { offline });

    it('rejects a migrated required ANDSVocab with no vocabulary or static tree', async () => {
      const migrated = await new MigrationV4ToV5FormConfigVisitor(logger).start({
        data: { name: 'legacy', fields: [{ class: 'ANDSVocab', definition: { name: 'subjects', required: true } }] },
      });
      await assert.rejects(migrateFormConfigVerify(migrated, logger, {
        offline: { vocabRefs: new Set(), queryIds: new Set() },
      }), /subjects: CheckboxTreeComponent has no selectable options/);
    });

    it('requires a reachable selectable tree node or a known vocabulary', async () => {
      const leaf = { id: 'a', label: 'A', value: 'a' };
      const branch = { id: 'b', label: 'B', value: 'b', hasChildren: true };
      for (const treeData of [[], [branch], [{ ...leaf, disabled: true }], [{ ...leaf, id: '' }]]) {
        await assert.rejects(verify('CheckboxTree', { treeData }), /no selectable options/);
      }
      await verify('CheckboxTree', { treeData: [{ ...branch, children: [leaf] }] });
      await verify('CheckboxTree', { treeData: [branch], leafOnly: false });
      await verify('CheckboxTree', { vocabRef: 'subjects' });
      await assert.rejects(verify('CheckboxTree', { vocabRef: 'missing' }), /Unknown vocabulary/);
    });

    it('only relies on a tree vocabulary when hydration or a deferred fetch can run', async () => {
      const disabled = { id: 'a', label: 'A', value: 'a', disabled: true };
      const deferred = { vocabRef: 'subjects', inlineVocab: false };
      const treeData = [disabled];
      await assert.rejects(verify('CheckboxTree', { ...deferred, treeData }), /no selectable options/);
      await verify('CheckboxTree', { ...deferred, treeData, inlineVocab: true });
      await verify('CheckboxTree', { ...deferred, treeData: [{ ...disabled, id: ' ' }] });
      await verify('CheckboxTree', { ...deferred, treeData: [{ ...disabled, disabled: false }] });
      const branch = { ...deferred, treeData: [{ ...disabled, hasChildren: true }] };
      await verify('CheckboxTree', branch);
      await assert.rejects(verify('CheckboxTree', { ...branch, maxDepth: 1 }), /no selectable options/);
    });

    for (const kind of ['RadioInput', 'DropdownInput', 'CheckboxInput', 'CheckboxWithDetails']) {
      it('intersects enabledOptionValues with selectable options for ' + kind, async () => {
        const options = [{ value: 'a', label: 'A' }, { value: 'b', label: 'B', disabled: true }];
        for (const enabledOptionValues of [[], ['b'], ['missing']]) {
          await assert.rejects(verify(kind, { options, enabledOptionValues }), /no selectable options/);
        }
        await verify(kind, { options, enabledOptionValues: ['a'] });
        await verify(kind, { options, enabledOptionValues: null });
        await assert.rejects(verify(kind, { vocabRef: 'subjects', inlineVocab: true, enabledOptionValues: [] }),
          /no selectable options/);
      });

      it('requires static choices or a loadable vocabulary for ' + kind, async () => {
        await assert.rejects(verify(kind, {}), /no selectable options/);
        await verify(kind, { options: [{ label: 'A', value: 'a' }] });
        await verify(kind, { vocabRef: 'subjects', inlineVocab: true });
        await assert.rejects(verify(kind, { vocabRef: 'missing', inlineVocab: true }), /Unknown vocabulary/);
        if (kind === 'CheckboxWithDetails') await verify(kind, { vocabRef: 'subjects' });
        else await assert.rejects(verify(kind, { vocabRef: 'subjects' }), /no selectable options/);
      });
    }

    it('accepts standalone boolean toggles and rejects placeholder-only dropdowns', async () => {
      await verify('CheckboxInput', { booleanMode: true, options: [] });
      await verify('CheckboxInput', { booleanMode: true, enabledOptionValues: ['true'] });
      await assert.rejects(verify('CheckboxInput', { booleanMode: true, enabledOptionValues: ['false'] }), /no selectable options/);
      await assert.rejects(verify('DropdownInput', { options: [{ label: '', value: '' }] }), /no selectable options/);
    });
  });

  it('requires a nonempty known vocabulary for migrated typeaheads', async () => {
    const offline = { vocabRefs: new Set<string>(), queryIds: new Set<string>() };
    for (const vocabRef of [undefined, '   ', 'people']) {
      const migrated = await new MigrationV4ToV5FormConfigVisitor(logger).start({
        data: { name: 'v4-vocabulary', fields: [{
          class: 'VocabField', compClass: 'VocabFieldComponent',
          definition: { name: 'party', sourceType: 'vocabulary', vocabRef },
        }] },
      });
      await assert.rejects(migrateFormConfigVerify(migrated, logger, { offline }), vocabRef === 'people' ? /Unknown vocabulary/ : /typeaheadVocabRef/);
      if (vocabRef === 'people') {
        offline.vocabRefs.add('people');
        await migrateFormConfigVerify(migrated, logger, { offline });
      }
    }
  });

  it('verifies the real v4 query-vocabulary migration without runtime globals', async () => {
    const migrated = await new MigrationV4ToV5FormConfigVisitor(logger).start({
      data: {
        name: 'v4-query',
        fields: [
          {
            class: 'VocabField',
            compClass: 'VocabFieldComponent',
            definition: { name: 'party', sourceType: 'query', vocabQueryId: 'party' },
          },
        ],
      },
    });
    const result = await migrateFormConfigVerify(migrated, logger);
    const component = result.componentDefinitions[0].component;
    if (component.class !== 'TypeaheadInputComponent') throw new Error('Expected migrated typeahead');
    assert.equal(component.config?.sourceType, 'namedQuery');
    assert.ok(component.config && 'queryId' in component.config);
    assert.equal(component.config.queryId, 'party');
    assert.ok(warnings.some(message => message.includes('compatibility is unverified')));
  });
  it('does not call partial service globals in an offline process', async () => {
    let calls = 0;
    Object.assign(globalThis, {
      sails: { config: { auth: { defaultBrand: 'default', defaultPortal: 'rdmp' } } },
      BrandingService: {
        getBrand: () => {
          calls += 1;
          throw new Error('Offline');
        },
      },
      FormVocabularyService: {
        inspectNamedQueryLookup: async () => {
          calls += 1;
          return [];
        },
      },
    });
    assert.ok(!Reflect.has(globalThis, 'NamedQueryService') && !Reflect.has(globalThis, 'RecordGraphqlService'));
    await migrateFormConfigVerify(frame(), logger);
    assert.equal(calls, 0);
    assert.ok(warnings.some(message => message.includes('offline config tooling')));
  });
  it('does not inspect a service registry without runtime auth configuration', async () => {
    let calls = 0;
    const unexpected = () => {
      calls += 1;
      return undefined;
    };
    Object.assign(globalThis, {
      sails: { config: {} },
      BrandingService: { getBrand: unexpected },
      FormVocabularyService: {
        inspectNamedQueryLookup: async () => {
          calls += 1;
          return [];
        },
      },
      NamedQueryService: { getNamedQueryConfig: unexpected },
      RecordGraphqlService: { getBootstrapReadSchema: unexpected },
    });
    await migrateFormConfigVerify(frame(), logger);
    assert.equal(calls, 0);
    assert.ok(warnings.some(message => message.includes('offline config tooling')));
  });
  it('hydrates ordinary inline vocabulary with explicit branding when auth/defaultPortal is absent', async () => {
    let calls = 0;
    Object.assign(globalThis, {
      sails: { config: {} },
      VocabularyService: {
        getEntries: async () => {
          calls += 1;
          return { entries: [{ label: 'Open', value: 'open' }] };
        },
      },
    });
    const form = await new ConstructFormConfigVisitor(logger).start({
      data: {
        name: 'inline',
        componentDefinitions: [
          {
            name: 'status',
            component: { class: 'DropdownInputComponent', config: { inlineVocab: true, vocabRef: 'status' } },
          },
        ],
      },
      formMode: 'edit',
    });
    await new VocabInlineFormConfigVisitor(logger).resolveVocabs(form, 'default');
    assert.equal(calls, 1);
    const component = form.componentDefinitions[0].component;
    if (component.class !== 'DropdownInputComponent') throw new Error('Expected dropdown');
    assert.equal(component.config?.options?.[0].label, 'Open');
    assert.equal(component.config?.options?.[0].value, 'open');
  });
  it('treats unavailable inspection as nonfatal even when a tooling scope was explicitly supplied', async () => {
    await migrateFormConfigVerify(frame(), logger, { branding: 'default', portal: 'rdmp' });
    assert.ok(warnings.some(message => message.includes('LOOKUP_CONFIG_UNAVAILABLE')));
  });
});
