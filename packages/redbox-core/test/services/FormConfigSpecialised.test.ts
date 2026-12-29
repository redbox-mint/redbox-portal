import assert from 'node:assert/strict';
import {
  handlebarsInstance,
  inspectFiles,
  inspectFormValidator,
  inspectLookup,
  isEditViewPair,
  nothingLogger,
  type AvailableFormComponentDefinitionFrames,
  type ReusableFormDefinitions,
} from '@researchdatabox/sails-ng-common';
import { vocab } from '../../src/config/vocab.config';
import { lintFormConfig } from '../../src/forms/FormConfigLint';
import { vocabularyLookupSearch } from '../../src/forms/FormConfigLookupChoices';
import { inspectSharedFields, lookupProviderCatalog } from '../../src/forms/FormConfigSpecialised';
import type { NamedQueryDefinitionRow } from '../../src/persistence/reference/ReferenceRepositories';

const sourceConfig = {
  ...vocab,
  queries: {
    ...vocab.queries,
    ror: {
      querySource: 'solr' as const,
      searchQuery: { searchCore: 'ror', baseQuery: '' },
      queryField: { property: 'q', type: 'text' },
    },
    funding: {
      querySource: 'solr' as const,
      searchQuery: { searchCore: 'funding', baseQuery: '' },
      queryField: { property: 'q', type: 'text' },
    },
  },
};
const projections: Record<string, object> = {
  brand_listParties: { fullName: '', givenName: '', surname: '', email: '', orcid: '' },
  brand_listRDMPRecords: { contributor_ci: '', contributor_data_manager: '' },
};
const catalog = () =>
  lookupProviderCatalog(
    'brand',
    sourceConfig,
    {
      async findByKey(key): Promise<NamedQueryDefinitionRow | null> {
        const resultObjectMapping = projections[key];
        return resultObjectMapping
          ? {
              id: key,
              branding: 'brand',
              name: key,
              collectionName: 'record',
              mongoQuery: '{}',
              queryParams: '{}',
              resultObjectMapping: JSON.stringify(resultObjectMapping),
            }
          : null;
      },
    },
    [{ id: 'one', name: 'Subjects', slug: 'subjects' }],
  );

const presence =
  "($present := function($v) { $type($v) = 'string' ? $length($trim($v)) > 0 : false }; $present(title) or $present(description))";
const field = (name: string) => ({
  name,
  component: { class: 'SimpleInputComponent' },
  model: { class: 'SimpleInputModel' },
});

describe('Stage H form configuration inspection', () => {
  const providers: Array<[string, Record<string, unknown>, string, string]> = [
    ['fixed suggestions', {}, 'Option label', 'Option code'],
    [
      'vocabulary',
      { sourceType: 'vocabulary', vocabRef: 'subjects', labelField: 'ignored' },
      'Entry label',
      'Entry code',
    ],
    [
      'ROR',
      { sourceType: 'namedQuery', queryId: 'ror', labelField: 'display_name', valueField: 'display_name' },
      'Organisation name',
      'Organisation name',
    ],
    [
      'Party',
      { sourceType: 'namedQuery', queryId: 'party', labelField: 'metadata.fullName', valueField: 'metadata.orcid' },
      'Full name',
      'ORCID',
    ],
    [
      'RDMP',
      { sourceType: 'namedQuery', queryId: 'rdmp', labelField: 'title', valueField: 'oid' },
      'Project name',
      'ReDBox record identifier',
    ],
    [
      'Funding',
      { sourceType: 'namedQuery', queryId: 'funding', labelField: 'title', valueField: 'title' },
      'Grant title',
      'Grant title',
    ],
    [
      'GeoNames Countries',
      {
        sourceType: 'external',
        provider: 'geonamesCountries',
        resultArrayProperty: 'response.docs',
        labelField: 'utf8_name',
        valueField: 'utf8_name',
      },
      'Country name',
      'Country name',
    ],
    [
      'GeoNames Places',
      {
        sourceType: 'external',
        provider: 'geonames',
        resultArrayProperty: 'response.docs',
        labelField: 'utf8_name',
        valueField: 'utf8_name',
      },
      'Place name',
      'Place name',
    ],
    ['DataCite', { sourceType: 'service', serviceId: 'dataciteDois' }, 'Citation', 'DOI'],
  ];
  for (const [name, config, shown, stored] of providers)
    it('recognises ' + name, async () => {
      const result = inspectLookup(config, await catalog());
      assert.equal(result.shown, shown);
      assert.equal(result.stored, stored);
      assert.equal(result.advanced, undefined);
    });

  it('blocks a required vocabulary lookup when even the longest active label cannot match', async () => {
    const labels = ['Pure basic research', 'Strategic basic research', 'Applied research', 'Experimental development'];
    const search = await vocabularyLookupSearch(
      {
        defaultBrand: () => 'default',
        async getEntries() {
          return {
            entries: labels.map((label, index) => ({
              id: String(index),
              label,
              labelLower: label.toLowerCase(),
              value: String(index + 1),
              valueLower: String(index + 1),
              vocabulary: 'toa',
            })),
            meta: { total: labels.length },
          };
        },
      },
      'default',
      'toa',
    );
    assert.equal(search?.maxLabelLength, 24);
    const config = { sourceType: 'vocabulary', vocabRef: 'toa', minChars: 99, requireSelection: true };
    const validators = [{ class: 'required' }];
    const draft = {
      name: 'draft',
      componentDefinitions: [
        {
          name: 'activity',
          component: { class: 'TypeaheadInputComponent', config },
          model: { class: 'TypeaheadInputModel', config: { validators } },
        },
      ],
    };
    const findings = () =>
      lintFormConfig(draft, 'draft', new Map(), {
        vocabularySearch: new Map([['/componentDefinitions/0', search]]),
      });
    const error = findings().find((finding) => finding.code === 'required-choice-without-choices');
    assert.equal(error?.severity, 'error');
    assert.match(error?.pointer ?? '', /minChars$/);
    assert.match(error?.message ?? '', /24 characters/);
    config.minChars = 24;
    assert.equal(findings().filter((finding) => finding.severity === 'error').length, 0);
    config.minChars = 99;
    validators.length = 0;
    assert.equal(findings().find((finding) => finding.code === 'lookup-suggestions-unreachable')?.severity, 'warning');
    config.requireSelection = false;
    assert.equal(
      findings().some((finding) => finding.code === 'lookup-suggestions-unreachable'),
      false,
    );
  });

  it('locates an object lookup that would print an object in its paired repeatable View template', () => {
    const template =
      '{{#if content}}{{#if (isArray content)}}<ul>{{#each content}}<li>{{this}}</li>{{/each}}</ul>{{else}}<div>{{content}}</div>{{/if}}{{/if}}';
    const config = { valueMode: 'optionObject' };
    const makeVersion = (mode: 'view' | 'edit') => ({
      name: 'partners',
      constraints: { allowModes: [mode] },
      model: { class: 'RepeatableModel' },
      component: {
        class: 'RepeatableComponent',
        config: {
          elementTemplate: {
            name: '',
            model: { class: 'TypeaheadInputModel' },
            component: { class: 'TypeaheadInputComponent', config: mode === 'edit' ? config : { valueMode: 'value' } },
          },
        },
      },
      ...(mode === 'view' && { overrides: { formModeClasses: { view: { component: 'ContentComponent', template } } } }),
    });
    const draft = { name: 'draft', componentDefinitions: [makeVersion('edit'), makeVersion('view')] };
    const check = () =>
      lintFormConfig(draft, 'draft', new Map()).find((finding) => finding.code === 'lookup-shape-view-template');
    const runtime = handlebarsInstance();
    assert.match(runtime.compile(template)({ content: [{ label: 'Example University' }] }), /\[object Object\]/);
    assert.equal(check()?.severity, 'error');
    assert.equal(check()?.location, '/componentDefinitions/1/overrides/formModeClasses/view/template');
    config.valueMode = 'value';
    assert.equal(check(), undefined);
    assert.match(runtime.compile(template)({ content: ['Example University'] }), /Example University/);

    const single = {
      name: 'lead',
      component: { class: 'TypeaheadInputComponent', config: { valueMode: 'optionObject' } },
      model: { class: 'TypeaheadInputModel' },
      overrides: { formModeClasses: { view: { component: 'ContentComponent', template: '<div>{{content}}</div>' } } },
    };
    assert.equal(
      lintFormConfig({ name: 'draft', componentDefinitions: [single] }, 'draft', new Map()).some(
        (finding) => finding.code === 'lookup-shape-view-template',
      ),
      false,
    );
  });

  it('checks both directions of a lookup shape change in a custom group View', () => {
    const config = { valueMode: 'optionObject' };
    const view = { component: 'ContentComponent', template: '{{default content.name content.text_full_name}}' };
    const group = (mode: 'edit' | 'view', child: object) => ({
      name: 'contributor',
      constraints: { allowModes: [mode] },
      component: { class: 'GroupComponent', config: { componentDefinitions: [child] } },
      ...(mode === 'view' && { overrides: { formModeClasses: { view } } }),
    });
    const draft = {
      name: 'draft',
      componentDefinitions: [
        group('edit', {
          name: 'name',
          component: { class: 'TypeaheadInputComponent', config },
          model: { class: 'TypeaheadInputModel' },
        }),
        group('view', field('name')),
      ],
    };
    const finding = () =>
      lintFormConfig(draft, 'draft', new Map()).find((entry) => entry.code === 'lookup-shape-view-template');
    assert.match(finding()?.message ?? '', /object Object/);
    view.template = '{{default content.name.label content.name}}';
    assert.equal(finding(), undefined);
    config.valueMode = 'value';
    assert.equal(finding(), undefined);
    view.template = '{{content.name.label}}';
    assert.match(finding()?.message ?? '', /Saving text would leave the display blank/);
  });

  it('describes DataCite object fields and keeps an unknown mapping in Advanced without mutation', async () => {
    const config = {
      sourceType: 'service',
      serviceId: 'dataciteDois',
      valueMode: 'optionObject',
      optionObjectFields: { first: 'attributes.titles[0].title', citation: 'label', legacy: 'custom.path' },
      custom: null,
    };
    const authored = JSON.stringify(config);
    const result = inspectLookup(config, await catalog());
    assert.deepEqual(result.mapping, [
      { key: 'first', field: 'First title' },
      { key: 'citation', field: 'Citation' },
      { key: 'legacy', field: undefined },
    ]);
    assert.match(result.advanced!, /custom result settings/);
    assert.equal(JSON.stringify(config), authored);
    assert.match(inspectLookup({ sourceType: 'another' }).advanced!, /unrecognised/);
  });

  it('uses the reusable expander to resolve captions and replacement names without writing into definitions', () => {
    const reusable = {
      person: [
        {
          name: 'person',
          component: { class: 'GroupComponent', config: { componentDefinitions: [field('email')] } },
          layout: { class: 'DefaultLayout', config: { label: 'Person' } },
        },
      ],
    } as ReusableFormDefinitions;
    const reference = {
      name: 'contact',
      overrides: { reusableFormName: 'person' },
      component: {
        class: 'ReusableComponent',
        config: {
          componentDefinitions: [
            {
              name: 'person',
              overrides: { replaceName: 'contact' },
              component: { class: 'GroupComponent' },
              layout: { class: 'DefaultLayout', config: { label: 'Contact' } },
            },
          ],
        },
      },
    } as AvailableFormComponentDefinitionFrames;
    const before = JSON.stringify({ reusable, reference });
    assert.deepEqual(inspectSharedFields(reusable, 'person', nothingLogger)[0].children[0].path, ['person', 'email']);
    const [applied] = inspectSharedFields(reusable, 'person', nothingLogger, reference);
    assert.equal(applied.label, 'Contact');
    assert.deepEqual(applied.children[0].path, ['contact', 'email']);
    assert.equal(JSON.stringify({ reusable, reference }), before);
  });

  it('recognises a single pair, refusing ambiguous or all-mode groups', () => {
    const edit = { mode: 'edit' };
    const view = { mode: 'view' };
    assert.equal(isEditViewPair([view, edit]), true);
    assert.equal(isEditViewPair([edit, view, view]), false);
    assert.equal(isEditViewPair([edit, { mode: 'all' }]), false);
  });

  it('reads file and PDF defaults as well as explicit settings', () => {
    const config = {
      enabledSources: ['dropbox', 'googleDrive'],
      companionUrl: '/companion',
      allowUploadWithoutSave: true,
      restrictions: { maxFileSize: 1024 ** 2, allowedFileTypes: ['application/pdf', '.csv'] },
    };
    assert.deepEqual(inspectFiles(config, false).sources, ['Device', 'Dropbox', 'Google Drive']);
    assert.deepEqual(inspectFiles(config, false).types, ['application/pdf', '.csv']);
    assert.equal(inspectFiles({}, false).timing, 'After the first save');
    assert.deepEqual(inspectFiles({}, true), { family: 'rdmp-pdf', recent: 5, version: 'Hidden' });
    assert.deepEqual(inspectFiles({ startsWith: 'dataset', recentPdfLimit: 3, showVersionColumn: true }, true), {
      family: 'dataset',
      recent: 3,
      version: 'Shown',
    });
  });

  it('recognises the approved date-order template and its two fields', () => {
    const expression =
      "( $s := $lookup($, 'dc:coverage_vivo:DateTimeInterval_vivo:start'); $e := $lookup($, 'dc:coverage_vivo:DateTimeInterval_vivo:end'); $text := function($v) { $replace($trim($string($v)), /^\"|\"$/, '') }; $blank := function($v) { $not($exists($v)) or $v = null or $text($v) = '' }; $day := function($v) { $substring($text($v), 0, 10) }; $valid := function($v) { ($t := $text($v); $d := $day($v); $exists($match($t, /^[0-9]{4}-[0-9]{2}-[0-9]{2}(T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\\.[0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})?)?$/)) ? $substring($fromMillis($toMillis($d)), 0, 10) = $d and ($t = $d or $exists($toMillis($t))) : false) }; ($blank($s) or $blank($e)) ? true : $valid($s) and $valid($e) and $day($e) > $day($s) )";
    const rule = inspectFormValidator({ class: 'jsonata-expression', config: { expression } });
    assert.equal(rule.name, 'End date after Start date');
    assert.deepEqual(rule.fields, [
      ['dc:coverage_vivo:DateTimeInterval_vivo:start'],
      ['dc:coverage_vivo:DateTimeInterval_vivo:end'],
    ]);
    assert.equal(
      inspectFormValidator({ class: 'jsonata-expression', config: { expression: expression.replace(' > ', ' >= ') } })
        .advanced,
      true,
    );
  });

  it('recognises the presence template and leaves a changed expression in Advanced', () => {
    const rule = { class: 'jsonata-expression', config: { expression: presence }, message: 'Choose one.' };
    assert.deepEqual(inspectFormValidator(rule).fields, [['title'], ['description']]);
    assert.equal(inspectFormValidator(rule).name, 'At least one answer');
    assert.equal(
      inspectFormValidator({ ...rule, config: { expression: presence.replace(' or ', ' and ') } }).advanced,
      true,
    );
  });

  it('accepts the exact different-values validator shipped in both stock demo drafts', () => {
    const validators = [{ class: 'different-values', config: { controlNames: ['text_1_event', 'text_2'] } }];
    const draft = { name: 'draft', validators, componentDefinitions: [field('text_1_event'), field('text_2')] };
    assert.deepEqual(
      lintFormConfig(draft, 'draft', new Map()).filter((finding) => finding.pointer.startsWith('/validators')),
      [],
    );
  });

  it('gives storable legacy validator settings a lint location and resolves the valid error targets', () => {
    const compare = { class: 'different-values', config: { controlNames: ['start', 'end'] } };
    const targets = [
      42,
      { dataModel: ['missing'] },
      { formConfig: ['componentDefinitions', 0], dataModel: ['end'] },
      { dataModel: ['end'] },
      { formConfig: ['componentDefinitions', 1], angularComponents: ['end'], layout: ['end-layout'] },
    ];
    const draft = {
      name: 'draft',
      componentDefinitions: [field('start'), field('end')],
      validators: [...targets.map((targetField) => ({ ...compare, targetField })), { ...compare, message: [] }],
    };
    const findings = lintFormConfig(draft, 'draft', new Map()).filter((finding) =>
      finding.pointer.startsWith('/validators/'),
    );
    assert.deepEqual(
      findings.map(({ pointer, code, severity }) => [pointer, code, severity]),
      [
        ['/validators/0/targetField', 'invalid-validator-setting', 'error'],
        ['/validators/5/message', 'invalid-validator-setting', 'warning'],
        ['/validators/1/targetField', 'missing-validator-field', 'error'],
        ['/validators/2/targetField', 'missing-validator-field', 'warning'],
      ],
    );
    assert.ok(findings.every((finding) => finding.checkLabel?.startsWith('Different answers:')));
  });

  it('warns only for uploads the server cannot attach to the record', () => {
    const upload = (name: string) => ({ name, component: { class: 'FileUploadComponent' } });
    const draft = {
      name: 'draft',
      attachmentFields: ['listed', 'nested'],
      componentDefinitions: [
        upload('listed'),
        upload('unlisted'),
        {
          name: 'group',
          component: {
            class: 'GroupComponent',
            config: { componentDefinitions: [upload('nested')] },
          },
        },
      ],
    };
    const findings = lintFormConfig(draft, 'draft', new Map()).filter((item) => item.code === 'unlisted-file-upload');
    assert.deepEqual(
      findings.map((item) => [item.pointer, item.severity]),
      [
        ['/componentDefinitions/1/name', 'warning'],
        ['/componentDefinitions/2/component/config/componentDefinitions/0/name', 'warning'],
      ],
    );
    assert.match(findings[0].message, /won’t be attached to the record.*attachment list/);
  });

  it('warns for PDF version sources that cannot provide a number or a scalar list in the PDF mode', () => {
    const input = (name: string | null, type: string, allowModes = ['view']) => ({
      name,
      component: { class: 'SimpleInputComponent', config: { type } },
      constraints: { allowModes },
    });
    const list = (name: string, elementTemplate: object) => ({
      name,
      component: { class: 'RepeatableComponent', config: { elementTemplate } },
      constraints: { allowModes: ['view'] },
    });
    const pdf = {
      name: 'pdf',
      component: { class: 'PDFListComponent', config: {} as Record<string, unknown> },
      constraints: { allowModes: ['view'] },
    };
    const drafts = {
      name: 'draft',
      componentDefinitions: [
        pdf,
        input('title', 'text'),
        input('number', 'number'),
        input('editNumber', 'number', ['edit']),
        input('transformed', 'number', []),
        list('versions', input(null, 'text')),
        list('people', { name: null, component: { class: 'GroupComponent' } }),
        { name: 'date', component: { class: 'DateInputComponent' } },
        {
          name: 'section',
          component: { class: 'GroupComponent', config: { componentDefinitions: [input('child', 'number')] } },
          constraints: { allowModes: ['edit'] },
        },
      ],
    };
    for (const [source, valid] of Object.entries({
      number: true,
      versions: true,
      title: false,
      date: false,
      people: false,
      'section.child': false,
      editNumber: false,
      transformed: false,
      missing: false,
    })) {
      pdf.component.config = { versionColumnValueField: source, showVersionColumn: true };
      const findings = lintFormConfig(drafts, 'draft', new Map()).filter(
        (item) => item.code === 'invalid-pdf-version-source',
      );
      assert.deepEqual(
        findings.map((item) => [item.pointer, item.severity]),
        valid ? [] : [['/componentDefinitions/0/component/config/versionColumnValueField', 'warning']],
        source,
      );
    }
  });

  it('checks the roles of the PDF list against a shared version source and its enclosing sections', () => {
    const pdf = {
      name: 'pdf',
      constraints: { allowModes: ['view'] },
      component: {
        class: 'PDFListComponent',
        config: { versionColumnValueField: 'section.count', showVersionColumn: false },
      },
    };
    const reference = {
      name: 'release',
      constraints: { allowModes: ['edit'] },
      overrides: { reusableFormName: 'release' },
      component: { class: 'ReusableComponent' },
    } as AvailableFormComponentDefinitionFrames;
    const section = {
      name: 'section',
      constraints: { allowModes: ['view'], authorization: { allowRoles: ['Admin', 'Researcher'] } },
      component: { class: 'GroupComponent', config: { componentDefinitions: [reference] } },
    };
    const count = {
      ...field('count'),
      component: { class: 'SimpleInputComponent', config: { type: 'number', visible: false } },
      constraints: { allowModes: ['view'], authorization: { denyRoles: ['External'] } },
    };
    const draft = { name: 'draft', componentDefinitions: [pdf, section] };
    const warnings = () =>
      lintFormConfig(draft, 'draft', new Map(), {
        sharedFields: {
          '/componentDefinitions/1/component/config/componentDefinitions/0': {
            applied: inspectSharedFields(
              { release: [count] } as ReusableFormDefinitions,
              'release',
              nothingLogger,
              reference,
            ),
          },
        },
      }).filter((finding) => finding.code === 'invalid-pdf-version-source');
    assert.match(warnings()[0].message, /some roles that can see the PDF list in View/);
    assert.match(warnings()[0].message, /choose None/);
    assert.doesNotMatch(warnings()[0].message, /hide the version column/);
    Object.assign(pdf.constraints, { authorization: { allowRoles: ['Researcher'] } });
    assert.equal(warnings().length, 1, 'Researcher and External together lose the source');
    Object.assign(pdf.constraints, { authorization: { allowRoles: ['Researcher'], denyRoles: ['External'] } });
    assert.deepEqual(warnings(), [], 'expanded control inherits the section, with the reference wrapper removed');
    section.constraints.authorization.allowRoles = ['Admin'];
    assert.equal(warnings().length, 1, 'enclosing section excludes Researchers');
    pdf.component.config.versionColumnValueField = '';
    assert.deepEqual(warnings(), [], 'None clears the source warning');
  });

  it('resolves literal and nested control names and identifies missing controls without exposing the path', () => {
    const group = {
      name: 'contacts',
      component: { class: 'GroupComponent', config: { componentDefinitions: [field('primary'), field('secondary')] } },
    };
    const compare = (...controlNames: string[]) => ({ class: 'different-values', config: { controlNames } });
    const draft = {
      name: 'draft',
      componentDefinitions: [
        group,
        {
          ...field('contacts.primary'),
          component: { class: 'SimpleInputComponent', config: { label: 'Literal answer' } },
        },
      ],
      validators: [compare('contacts.primary', 'contacts.secondary'), compare('contacts.primary', 'missing:control')],
    };
    const findings = lintFormConfig(draft, 'draft', new Map()).filter((finding) =>
      finding.pointer.startsWith('/validators'),
    );
    assert.equal(findings.length, 1);
    assert.equal(findings[0].code, 'missing-validator-field');
    assert.match(findings[0].message, /Different answers: Literal answer and Missing field/);
    assert(!findings[0].message.includes('missing:control'));
  });

  it('resolves Name and Email from the expanded contributor, including in a repeatable item', () => {
    const reusable = {
      contributor: [
        {
          name: 'contributor',
          component: {
            class: 'GroupComponent',
            config: {
              componentDefinitions: [
                { ...field('name'), layout: { class: 'DefaultLayout', config: { label: 'Name' } } },
                { ...field('email'), layout: { class: 'DefaultLayout', config: { label: 'Email' } } },
              ],
            },
          },
          layout: { class: 'DefaultLayout', config: { label: 'Chief investigator' } },
        },
      ],
    } as ReusableFormDefinitions;
    const reference = {
      name: 'contributor_ci',
      overrides: { reusableFormName: 'contributor' },
      component: {
        class: 'ReusableComponent',
        config: {
          componentDefinitions: [
            {
              name: 'contributor',
              overrides: { replaceName: 'contributor_ci' },
              component: { class: 'GroupComponent' },
            },
          ],
        },
      },
    } as AvailableFormComponentDefinitionFrames;
    const shared = { applied: inspectSharedFields(reusable, 'contributor', nothingLogger, reference) };
    const compare = (prefix: string[], index?: number) => ({
      class: 'different-values',
      config: { controlNames: ['name', 'email'].map((name) => [...prefix, name].join('.')) },
      targetField: { dataModel: index === undefined ? [...prefix, 'email'] : [prefix[0], index, prefix[2], 'email'] },
    });
    const configuration = {
      name: 'draft',
      componentDefinitions: [
        reference,
        {
          name: 'contributors',
          component: { class: 'RepeatableComponent', config: { elementTemplate: reference } },
          model: { class: 'RepeatableModel' },
        },
      ],
      validators: [compare(['contributor_ci']), compare(['contributors', '0', 'contributor_ci'], 0)],
    };
    const findings = lintFormConfig(configuration, 'draft', new Map(), {
      sharedFields: {
        '/componentDefinitions/0': shared,
        '/componentDefinitions/1/component/config/elementTemplate': shared,
      },
    });
    assert.deepEqual(
      findings.filter((finding) => finding.pointer.startsWith('/validators')),
      [],
    );
  });

  it('reports a layout-only View transform at the authored property', () => {
    const definition = { ...field('title'), overrides: { formModeClasses: { view: { layout: 'DefaultLayout' } } } };
    const findings = lintFormConfig({ name: 'draft', componentDefinitions: [definition] }, 'draft', new Map());
    assert.deepEqual(
      findings
        .filter((finding) => finding.code === 'invalid-mode-transform')
        .map(({ pointer, severity }) => [pointer, severity]),
      [['/componentDefinitions/0/overrides/formModeClasses/view/layout', 'error']],
    );
  });

  it('merges unavailable query lint for paired, unlabelled lookup definitions', async () => {
    const field = (mode: 'edit' | 'view') => ({
      name: 'partner',
      model: { class: 'TypeaheadInputModel' },
      component: { class: 'TypeaheadInputComponent', config: { sourceType: 'namedQuery', queryId: 'ror' } },
      constraints: { allowModes: [mode] },
    });
    const draft = {
      name: 'draft',
      componentDefinitions: [
        {
          name: 'people',
          component: {
            class: 'GroupComponent',
            config: { label: 'Partner institutions', componentDefinitions: [field('edit'), field('view')] },
          },
        },
      ],
    };
    const lookupProviders = await lookupProviderCatalog('brand', undefined, undefined, []);
    const findings = lintFormConfig(draft, 'draft', new Map(), { lookupProviders }).filter(
      (item) => item.code === 'missing-lookup-source',
    );
    assert.equal(findings.length, 1);
    assert.match(findings[0].message, /Partner institutions \/ .+”/);
    assert.match(findings[0].message, /Edit version.*People can still type an answer.*Edit lookup settings/);
  });

  it('lints missing queries and providers, shared references, broken pairs, file limits and validator fields at their entries', async () => {
    const draft = {
      name: 'draft',
      componentDefinitions: [
        {
          name: 'registry',
          component: { class: 'TypeaheadInputComponent', config: { sourceType: 'namedQuery', queryId: 'funding' } },
        },
        {
          name: 'locations',
          component: { class: 'TypeaheadInputComponent', config: { sourceType: 'external', provider: 'missing' } },
        },
        { name: 'contact', component: { class: 'ReusableComponent' }, overrides: { reusableFormName: 'unknown' } },
        { ...field('title'), constraints: { allowModes: ['edit'] } },
        { ...field('title'), constraints: { allowModes: ['view'] }, overrides: { replaceName: 'different_answer' } },
        {
          name: 'upload',
          component: { class: 'FileUploadComponent', config: { restrictions: { maxNumberOfFiles: 0 } } },
        },
        { name: 'history', component: { class: 'PDFListComponent', config: { recentPdfLimit: 0 } } },
      ],
      validators: [{ class: 'jsonata-expression', config: { expression: presence } }],
    };
    const before = JSON.stringify(draft);
    const lookupProviders = await lookupProviderCatalog('brand', undefined, undefined, []);
    const findings = lintFormConfig(draft, 'draft', new Map(), { lookupProviders, reusableNames: new Set() });
    for (const [code, pointer] of [
      ['missing-lookup-source', '/componentDefinitions/0/component/config/queryId'],
      ['missing-lookup-source', '/componentDefinitions/1/component/config/provider'],
      ['missing-shared-definition', '/componentDefinitions/2/overrides/reusableFormName'],
      ['broken-edit-view-pair', '/componentDefinitions/4'],
      ['invalid-file-limit', '/componentDefinitions/5/component/config/restrictions/maxNumberOfFiles'],
      ['invalid-file-limit', '/componentDefinitions/6/component/config/recentPdfLimit'],
      ['missing-validator-field', '/validators/0'],
    ])
      assert(
        findings.some((finding) => finding.code === code && finding.pointer === pointer),
        code + ' at ' + pointer,
      );
    assert.match(
      findings.find((finding) => finding.pointer.endsWith('/queryId'))?.message ?? '',
      /^Named query “Funding grants” is unavailable for “[^”]+”\./,
    );
    assert.match(
      findings.find((finding) => finding.pointer.endsWith('/provider'))?.message ?? '',
      /^The selected external provider is unavailable for “[^”]+”\./,
    );
    assert.match(
      findings.find((finding) => finding.code === 'missing-shared-definition')?.message ?? '',
      /refers to an unknown shared definition\.$/,
    );
    assert.equal(JSON.stringify(draft), before);
  });
});
