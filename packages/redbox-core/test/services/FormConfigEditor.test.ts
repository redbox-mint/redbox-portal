import { lintFormConfig, walkFormConfig } from '../../src/forms/FormConfigLint';
import { formSchemaProblems } from '../../src/forms/FormConfigSchema';
import { reusableContributorFormDefinitions as stockReusableForms } from '../../src/config/reusableContributorFormDefinitions.config';
import assert from 'node:assert/strict';
import stockPlan from '../../../redbox-hook-dev/src/form-config/default-1.0-draft';
import stockDataRecord from '../../../redbox-hook-dev/src/form-config/dataRecord-1.0-draft';
import { projectedConstructionFailures } from '../../src/forms/FormConfigConstruction';
import { ObjectId } from 'mongodb';
import {
  nothingLogger,
  createFormDefinition,
  formValidatorTemplateExpression,
  generatedRulePair,
  handlebarsCompile,
  jsonataCompile,
  formValidatorsSharedDefinitions,
  type FormConfigFrame,
  type ReusableFormDefinitions,
  type TextAreaFormComponentDefinitionFrame,
} from '@researchdatabox/sails-ng-common';
import type { FormAnswerRepair } from '@researchdatabox/sails-ng-common';
import { FormConfigEditor, FormConfigEditorError } from '../../src/forms/FormConfigEditor';
import { sanitizeNewFormContent } from '../../src/forms/FormConfigContent';
import { Forms } from '../../src/forms/Forms';
import { ConstructFormConfigVisitor } from '../../src/visitor/construct.visitor';
import { ClientFormConfigVisitor } from '../../src/visitor/client.visitor';
import { RoleModel } from '../../src/model/storage/RoleModel';
import { BrandingModel } from '../../src/model/storage/BrandingModel';
import { RecordValidation } from '../../src/forms/RecordValidation';
import { formEditorOverride, formEditorOverrideKey } from '../../src/persistence/reference/ReferenceRepositories';
import { referenceRepositories } from '../../src/persistence/reference/PrismaReferenceRepositories';
import type { ReferenceDocuments } from '../../src/persistence/reference/PrismaReferenceRepositories';

const brand = {
  id: new ObjectId().toHexString(),
  name: 'test',
  roles: ['Researcher', 'Admin', 'Reviewer'].map((name) => Object.assign(new RoleModel(), { name })),
};
const otherBrand = { id: new ObjectId().toHexString(), name: 'other' };
const formId = new ObjectId();
const typeId = new ObjectId();
const draftId = new ObjectId();
const reviewId = new ObjectId();
const formName = 'dataset-draft';

function required(name: string, group: string) {
  return {
    name,
    component: { class: 'SimpleInputComponent', config: { label: '@field-' + name } },
    model: {
      class: 'SimpleInputModel',
      config: { validators: [{ class: 'required', groups: { include: [group] } }] },
    },
  } as const;
}

function draft(): FormConfigFrame {
  return {
    name: formName,
    type: 'dataset',
    validationGroups: {
      submit: { description: 'Required on submission', initialMembership: 'none' },
      advisory: { description: 'Suggestions', initialMembership: 'none' },
    },
    validationOperations: {
      submit: { enabledValidationGroups: ['submit'], roles: ['Researcher'], allowedTargetSteps: ['review'] },
    },
    componentDefinitions: [
      { name: 'title', component: { class: 'SimpleInputComponent', config: { label: '@field-title' } } },
    ],
  };
}
function proposed() {
  return {
    ...draft(),
    componentDefinitions: [
      required('title', 'submit'),
      required('description', 'advisory'),
      {
        name: 'suggestions',
        component: { class: 'SuggestedValidationSummaryComponent', config: { enabledValidationGroups: ['advisory'] } },
      },
    ],
  };
}

function fixture(reusableFormDefinitions?: ReusableFormDefinitions) {
  const physical: Record<string, unknown> = {
    _id: formId,
    name: formName,
    branding: new ObjectId(brand.id),
    updatedAt: '2026-10-01T00:00:00.000Z',
  };
  const stages = [
    {
      _id: draftId,
      name: 'draft',
      recordType: typeId,
      config: { form: formName, workflow: { stageLabel: '@draft-stage' } },
      form: formId,
      starting: true,
    },
    {
      _id: reviewId,
      name: 'review',
      recordType: typeId,
      config: { form: 'dataset-review' },
      form: null,
      starting: false,
    },
  ];
  const rows = (collection: string) => {
    switch (collection) {
      case 'form':
        return [physical];
      case 'workflowstep':
        return stages;
      case 'recordtype':
        return [{ _id: typeId, name: 'dataset', branding: new ObjectId(brand.id) }];
      default:
        return [];
    }
  };
  function select(collection: string, where: Record<string, unknown>) {
    return rows(collection).filter((row) =>
      Object.entries(where).every(([key, value]) => {
        const entry = Reflect.get(row, key);
        return entry instanceof ObjectId ? entry.equals(value as ObjectId) : entry === value;
      }),
    );
  }
  const documents: ReferenceDocuments = {
    list: async (collection, where) => select(collection, where),
    find: async (collection, where) => select(collection, where)[0] ?? null,
    create: async () => {
      throw new Error('Unexpected insert');
    },
    delete: async () => {
      throw new Error('Unexpected delete');
    },
    update: async (collection, where, values) => {
      const row = select(collection, where)[0];
      return row ? Object.assign(row, values) : null;
    },
  };
  const repository = referenceRepositories(documents);
  const readers = {
    loadRecord: async () => null,
    loadRecordType: (branding: string, type: string) => repository.recordTypes.findByName(branding, type),
    loadWorkflowStep: async (_type: unknown, step: string) => repository.workflows.findByName(typeId.toString(), step),
    loadStartingWorkflowStep: async () => repository.workflows.findStarting(typeId.toString()),
    loadWorkflowSteps: async () => repository.workflows.listForRecordType(typeId.toString()),
    loadForm: async (name: string, branding: string) => {
      const form = await repository.forms.findByName(name, branding);
      return form && { ...form, configuration: form.configuration as FormConfigFrame };
    },
  };
  const validation = new RecordValidation({
    readers,
    config: {
      validators: { definitions: formValidatorsSharedDefinitions },
      recordValidation: { mode: 'enforce', timeoutMs: 1_000 },
    },
    log: nothingLogger,
    html: { htmlSanitizationMode: () => 'sanitize', sanitizeWithProfile: (html) => html },
    isDisabledVocabularyChoice: async (brandId, reference, value) =>
      brandId === brand.id && reference === 'historical' && value === 'retired',
  });
  const unused = (): never => {
    throw new Error('Unexpected fixture dependency');
  };
  const getVocabularyEntries = async (brandName: string, vocabulary: string) => {
    assert.equal(brandName, brand.name);
    if (vocabulary === 'missing') return null;
    if (vocabulary === 'empty') return { entries: [], meta: { total: 0 } };
    if (vocabulary === 'historical')
      return {
        entries: [
          {
            id: 'retired-id',
            vocabulary,
            label: 'Retired',
            labelLower: 'retired',
            value: 'retired',
            valueLower: 'retired',
            historical: true,
          },
          { id: 'active-id', vocabulary, label: 'Active', labelLower: 'active', value: 'active', valueLower: 'active' },
        ],
        meta: { total: 2 },
      };
    if (vocabulary === 'nested')
      return {
        entries: [
          { id: 'root-id', vocabulary: 'nested', label: 'Root', labelLower: 'root', value: 'r', valueLower: 'r' },
          {
            id: 'leaf-id',
            vocabulary: 'nested',
            label: 'Leaf',
            labelLower: 'leaf',
            value: 'l',
            valueLower: 'l',
            parent: 'root-id',
          },
        ],
        meta: { total: 2 },
      };
    assert.equal(vocabulary, 'choices');
    return {
      entries: [
        {
          id: 'choice-id',
          vocabulary: 'choices-id',
          label: 'First choice',
          labelLower: 'first choice',
          value: 'first',
          valueLower: 'first',
        },
      ],
      meta: { total: 1 },
    };
  };
  const forms = new Forms({
    repository,
    log: nothingLogger,
    config: { appmode: { bootstrapAlways: true } },
    validation,
    formRegistry: () => ({ [formName]: draft() }),
    defaultBrand: () => Object.assign(new BrandingModel(), brand),
    records: { resolveRelatedMetadata: unused, getMeta: unused, hasEditAccess: unused, hasViewAccess: unused, hasTransitionRoleAuthorization: unused },
    recordTypes: { get: unused },
    workflowSteps: { getFirst: unused, getAllForRecordType: unused },
    vocabulary: { getEntries: getVocabularyEntries, defaultBrand: unused },
  });
  physical.configuration = forms.registeredFormDefault(formName);
  const translations = new Map([
    ['@field-title', 'Project title'],
    ['@form-config-section-one', 'Section 1'],
    ['literal-key', 'literal-key'],
    ['draft-stage', 'Draft stage'],
    ['form-help', 'Read the guide.'],
    ['@validator-error-max-items', 'Maximum item count is {{requiredLength}}.'],
    ['@validator-error-pattern', 'Value does not match the pattern: {{description}}.'],
    [
      '@validator-error-aggregate-max-length',
      'Combined value must be at most {{requiredLength}} characters long (currently {{actualLength}}).',
    ],
    ['@validator-error-required-retired-choice', 'This answer is retired. Choose an available option.'],
  ]);
  const editor = new FormConfigEditor({
    repository,
    forms,
    validation,
    log: nothingLogger,
    reusableFormDefinitions,
    validators: formValidatorsSharedDefinitions,
    vocabulary: {
      list: async (brandId, includeCounts) =>
        brandId === brand.id
          ? [
              { id: 'choices-id', slug: 'choices', name: 'Example choices', ...(includeCounts ? { count: 1 } : {}) },
              { id: 'nested-id', slug: 'nested', name: 'Example tree', ...(includeCounts ? { count: 2 } : {}) },
            ]
          : [],
      defaultBrand: unused,
      getEntries: getVocabularyEntries,
    },
    translationExists: (key, locale) => locale === 'en' && translations.has(key),
    translate: (key, locale, _brand, params) => {
      const text = locale === 'en' ? (translations.get(key) ?? key) : key;
      return params ? text.replace(/{{(\w+)}}/g, (full, name: string) => String(params[name] ?? full)) : text;
    },
  });
  return { editor, repository, forms, validation, physical };
}

function applyAnswerRepair<T>(draft: T, repair: FormAnswerRepair): T {
  const candidate = structuredClone(draft);
  for (const change of repair.changes) {
    const parts = change.pointer.slice(1).split('/');
    const property = parts.pop()!;
    const target = parts.reduce<unknown>((object, key) => Reflect.get(object as object, key), candidate) as Record<
      string,
      unknown
    >;
    assert.deepEqual(target[property], change.before);
    if (change.after === undefined) delete target[property];
    else target[property] = structuredClone(change.after);
  }
  return candidate;
}

describe('form configuration editor domain', () => {
  const answer = (name: string, label: string) => ({
    name,
    component: { class: 'SimpleInputComponent', config: { label } },
    model: { class: 'SimpleInputModel' },
  });
  const compare = { class: 'different-values', config: { controlNames: ['opusTitleA', 'opusTitleB'] } };
  const comparedFields = [answer('opusTitleA', 'First title'), answer('opusTitleB', 'Second title')];

  it('checks structured lookup, upload and PDF edits against the draft authority and both previews', async () => {
    const { editor } = fixture();
    const configurations = [
      { sourceType: 'static', staticOptions: [{ label: 'Alpha', value: 'alpha' }], requireSelection: true },
      { sourceType: 'vocabulary', vocabRef: 'choices', requireSelection: true },
      {
        sourceType: 'namedQuery',
        queryId: 'ror',
        vocabRef: 'ror',
        labelField: 'display_name',
        valueField: 'display_name',
      },
      { sourceType: 'namedQuery', queryId: 'party', labelField: 'metadata.fullName', valueField: 'metadata.orcid' },
      { sourceType: 'namedQuery', queryId: 'rdmp', labelField: 'title', valueField: 'oid' },
      { sourceType: 'namedQuery', queryId: 'funding', labelField: 'title', valueField: 'title' },
      ...['geonames', 'geonamesCountries'].map((provider) => ({
        sourceType: 'external',
        provider,
        resultArrayProperty: 'response.docs',
        labelField: 'utf8_name',
        valueField: 'utf8_name',
      })),
      {
        sourceType: 'service',
        serviceId: 'dataciteDois',
        valueMode: 'optionObject',
        optionObjectFields: { citation: 'label', doi: 'value', title: 'attributes.titles[0].title' },
      },
    ];
    const configuration = {
      ...draft(),
      attachmentFields: ['files'],
      componentDefinitions: [
        ...configurations.map((config, index) => ({
          name: 'lookup_' + index,
          component: { class: 'TypeaheadInputComponent', config: { ...config, minChars: 1 } },
          model: { class: 'TypeaheadInputModel', config: { validators: [{ class: 'required' }] } },
        })),
        {
          name: 'files',
          component: {
            class: 'FileUploadComponent',
            config: {
              restrictions: {
                allowedFileTypes: ['application/pdf', '.csv'],
                maxFileSize: 25 * 1024 ** 2,
                maxNumberOfFiles: 5,
              },
              enabledSources: ['dropbox', 'googleDrive'],
              companionUrl: '/companion',
              allowUploadWithoutSave: true,
            },
          },
          model: { class: 'FileUploadModel' },
        },
        {
          name: 'pdf',
          component: {
            class: 'PDFListComponent',
            config: { startsWith: 'rdmp-pdf', recentPdfLimit: 3, showVersionColumn: true },
          },
          model: { class: 'PDFListModel' },
          constraints: { allowModes: ['view'] },
          overrides: { formModeClasses: { view: { component: 'PDFListComponent' } } },
        },
      ],
    };
    const before = JSON.stringify(configuration);
    for (const types of [['application/pdf', '.csv'], null]) {
      const candidate = structuredClone(configuration);
      const file = candidate.componentDefinitions.find((definition) => definition.name === 'files')!;
      Object.assign(Reflect.get(file.component.config, 'restrictions'), { allowedFileTypes: types });
      const check = await editor.validate(brand, formName, candidate, 'en');
      assert.deepEqual(
        check.findings.filter((finding) => finding.severity === 'error' || finding.code === 'invalid-draft-setting'),
        [],
      );
      assert.equal(
        check.findings.some((finding) => finding.code === 'unlisted-file-upload'),
        false,
      );
      for (const mode of ['edit', 'view'] as const) {
        const preview = await editor.prepareDraftPreview(
          brand,
          'test',
          'session',
          formName,
          candidate,
          mode,
          ['Admin'],
          undefined,
        );
        assert(preview.token);
      }
    }
    assert.equal(JSON.stringify(configuration), before);
    const broken = structuredClone(configuration);
    Object.assign(broken.componentDefinitions[0].component.config, { minChars: 99 });
    const rejected = await editor.validate(brand, formName, broken, 'en');
    assert(rejected.findings.some((finding) => finding.severity === 'error' && finding.pointer.endsWith('/minChars')));
  });

  it('uses expanded stock contributor paths to check a new reference and reject a projected collision', async () => {
    const { editor } = fixture(stockReusableForms);
    const group = 'standard-contributor-fields-group';
    const catalog = await editor.list(brand);
    assert(catalog.reusableFields[group].some((field) => field.children.some((child) => child.name === 'orcid')));
    const reference = (name: string) => ({
      name,
      overrides: { reusableFormName: group },
      component: {
        class: 'ReusableComponent',
        config: {
          componentDefinitions: [
            {
              name: 'standard_contributor_fields_group',
              overrides: { replaceName: name },
              component: { class: 'GroupComponent' },
              layout: { class: 'DefaultLayout', config: { label: 'Principal investigator' } },
            },
          ],
        },
      },
    });
    const original = { ...draft(), componentDefinitions: [answer('title', 'Project'), reference('contributor_ci')] };
    const next = (name: string) => ({
      ...original,
      componentDefinitions: [...original.componentDefinitions, reference(name)],
    });
    const check = (name: string) =>
      editor.validate(brand, formName, original, 'en', {
        candidate: next(name),
        affected: [{ after: '/componentDefinitions/2' }],
      });
    assert.deepEqual((await check('contributor_other')).findings, []);
    assert.equal((await check('contributor_ci')).findings[0].code, 'arrangement-answer-collision');
    const validated = await editor.validate(brand, formName, next('contributor_other'), 'en');
    assert.deepEqual(
      validated.findings.filter((finding) => finding.severity === 'error' || finding.code === 'invalid-draft-setting'),
      [],
    );
    const fields = validated.sharedFields!['/componentDefinitions/2'].applied;
    assert.deepEqual(
      fields[0].children.map((child) => child.path),
      [
        ['contributor_other', 'name'],
        ['contributor_other', 'email'],
        ['contributor_other', 'orcid'],
      ],
    );
  });

  for (const [key, value, reason] of [
    ['targetField', 42, /Different answers: First title and Second title.*error location that isn’t a field/],
    ['targetField', 'opusTitleB', /Different answers: First title and Second title.*error location that isn’t a field/],
    [
      'targetField',
      { dataModel: 'opusTitleB' },
      /Different answers: First title and Second title.*error location that isn’t a field/,
    ],
    ['message', 5, /Different answers: First title and Second title.*needs a text message/],
    ['groups', { include: ['missing'] }, /validation group/i],
    ['groups', { exclude: { all: true } }, /group|list/i],
    ['config', [], /validator settings/i],
  ] as const) {
    it(`blocks saving the reviewed validator setting ${key} = ${JSON.stringify(value)} at its source`, async () => {
      const { editor, physical } = fixture();
      const revision = (await editor.get(brand, formName, 'en')).revision;
      const configuration = {
        ...draft(),
        componentDefinitions: comparedFields,
        validators: [{ ...compare, [key]: value }],
      };
      const inspect = (findings: readonly { pointer: string; message: string; severity: string }[]) =>
        findings.some(
          (finding) =>
            finding.pointer.startsWith('/validators/0/' + key) &&
            finding.severity === 'error' &&
            reason.test(finding.message),
        );
      assert(inspect((await editor.validate(brand, formName, configuration, 'en')).findings));
      await assert.rejects(
        () => editor.save(brand, formName, revision, configuration, 'en'),
        (error) => error instanceof FormConfigEditorError && error.status === 422 && inspect(error.findings),
      );
      await assert.rejects(
        () =>
          editor.prepareDraftPreview(brand, 'test', 'session', formName, configuration, 'edit', ['Admin'], undefined),
        (error) => error instanceof FormConfigEditorError && error.status === 422 && inspect(error.findings),
      );
      assert.equal(physical.updatedAt, '2026-10-01T00:00:00.000Z');
    });
  }

  it('reports both rejected settings in an unchanged legacy validator', async () => {
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      componentDefinitions: comparedFields,
      validators: [{ ...compare, targetField: 42, message: 5 }],
    };
    const expected = ['/validators/0/message', '/validators/0/targetField'];
    const errorPointers = (findings: readonly { pointer: string; severity: string }[]) =>
      findings
        .filter((finding) => finding.severity === 'error')
        .map((finding) => finding.pointer)
        .sort();
    const { revision } = await editor.get(brand, formName, 'en');
    assert.deepEqual(errorPointers((await editor.validate(brand, formName, configuration, 'en')).findings), expected);
    await assert.rejects(
      () => editor.save(brand, formName, revision, configuration, 'en'),
      (error) =>
        error instanceof FormConfigEditorError &&
        JSON.stringify(errorPointers(error.findings)) === JSON.stringify(expected),
    );
    await assert.rejects(
      () => editor.prepareDraftPreview(brand, 'test', 'session', formName, configuration, 'edit', ['Admin'], undefined),
      (error) =>
        error instanceof FormConfigEditorError &&
        JSON.stringify(errorPointers(error.findings)) === JSON.stringify(expected),
    );
  });

  for (const [overrides, leaf, reason] of [
    [{ layout: 'DefaultLayout' }, 'layout', /component class for this transform/],
    [{ model: 'SimpleInputModel' }, 'model', /component class for this transform/],
    [{ layout: { class: 'DefaultLayout' } }, 'layout', /layout class name.*DefaultLayout/],
    [{ component: 'DropdownInputComponent' }, 'component', /compatible component for the View transform/],
  ] as const) {
    it(`locates the reviewed View transform ${JSON.stringify(overrides)} and keeps Edit available`, async () => {
      const { editor } = fixture();
      const configuration = {
        ...draft(),
        componentDefinitions: [
          ...comparedFields,
          {
            ...answer('customView', 'Reviewed presentation'),
            overrides: { formModeClasses: { view: overrides } },
          },
        ],
      };
      const pointer = '/componentDefinitions/2/overrides/formModeClasses/view/' + leaf;
      const inspect = (findings: readonly { pointer: string; message: string; severity: string }[]) =>
        findings.some(
          (finding) =>
            finding.pointer === pointer &&
            finding.severity === 'error' &&
            /Reviewed presentation/.test(finding.message) &&
            reason.test(finding.message),
        );
      const { revision } = await editor.get(brand, formName, 'en');
      assert(inspect((await editor.validate(brand, formName, configuration, 'en')).findings));
      await assert.rejects(
        () => editor.save(brand, formName, revision, configuration, 'en'),
        (error) => error instanceof FormConfigEditorError && inspect(error.findings),
      );
      await assert.rejects(
        () =>
          editor.prepareDraftPreview(brand, 'test', 'session', formName, configuration, 'view', ['Admin'], undefined),
        (error) => error instanceof FormConfigEditorError && inspect(error.findings),
      );
      assert(
        await editor.prepareDraftPreview(
          brand,
          'test',
          'session',
          formName,
          configuration,
          'edit',
          ['Admin'],
          undefined,
        ),
      );
    });
  }

  it('publishes the actual renderer class for Edit, automatic View, template View and explicit View', async () => {
    const { editor, forms } = fixture();
    const configuration: FormConfigFrame = {
      ...draft(),
      componentDefinitions: [
        {
          ...answer('explicitEdit', 'Read only Edit'),
          overrides: { formModeClasses: { edit: { component: 'ContentComponent' } } },
        },
        answer('autoView', 'Automatic read-only View'),
        {
          ...answer('templatedView', 'Custom template'),
          overrides: { formModeClasses: { view: { template: '<b>{{content}}</b>' } } },
        },
        { ...answer('explicitView', 'View-only input'), constraints: { allowModes: ['view'] } },
      ] as FormConfigFrame['componentDefinitions'],
    };
    const check = await editor.validate(brand, formName, configuration, 'en');
    for (const mode of ['edit', 'view'] as const) {
      const rendered = await forms.buildClientFormConfig(
        configuration,
        mode,
        ['Admin'],
        undefined,
        undefined,
        brand.name,
      );
      for (const [index, definition] of configuration.componentDefinitions.entries()) {
        const projected = rendered.componentDefinitions.find((field) => field.name === definition.name);
        assert.equal(
          check.presentations?.['/componentDefinitions/' + index]?.[mode]?.component,
          projected?.component.class,
        );
      }
    }
    assert.deepEqual(check.presentations?.['/componentDefinitions/0']?.edit, { component: 'ContentComponent' });
    assert.deepEqual(check.presentations?.['/componentDefinitions/2']?.view, {
      component: 'ContentComponent',
      template: true,
    });
    for (const [index, field] of configuration.componentDefinitions.entries()) {
      if (!field.model || index > 1) continue;
      field.model.config = { defaultValue: 'Sample answer' };
    }
    const withDefaults = await editor.validate(brand, formName, configuration, 'en');
    assert.deepEqual(withDefaults.presentations?.['/componentDefinitions/0']?.edit, { component: 'ContentComponent' });
    assert.deepEqual(withDefaults.presentations?.['/componentDefinitions/1']?.view, { component: 'ContentComponent' });
    const broken = {
      ...configuration,
      componentDefinitions: [
        ...configuration.componentDefinitions,
        {
          name: 'missingShared',
          component: { class: 'ReusableComponent' },
          layout: { class: 'DefaultLayout', config: { label: 'Missing shared field' } },
          overrides: { reusableFormName: 'definition-that-is-unavailable' },
        },
      ],
    };
    const draftCheck = await editor.validate(brand, formName, broken, 'en');
    assert.deepEqual(
      draftCheck.presentations?.['/componentDefinitions/2'],
      check.presentations?.['/componentDefinitions/2'],
    );
    assert(
      draftCheck.findings.some(
        (finding) =>
          finding.severity === 'error' && finding.pointer === '/componentDefinitions/4/overrides/reusableFormName',
      ),
    );
  });

  it('blocks saving when a Preview role has no fields in a mode', async () => {
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      componentDefinitions: [
        { ...answer('viewOnly', 'View answer'), constraints: { allowModes: ['view'] } },
        {
          ...answer('restrictedEdit', 'Edit answer'),
          constraints: { allowModes: ['edit'], authorization: { allowRoles: ['Admin'] } },
        },
      ],
    };
    const inspect = (findings: readonly { pointer: string; message: string; severity: string }[]) =>
      findings.some(
        (finding) =>
          finding.pointer === '/componentDefinitions' &&
          finding.severity === 'error' &&
          /No fields are available in the Edit form/.test(finding.message),
      );
    const { revision } = await editor.get(brand, formName, 'en');
    assert(inspect((await editor.validate(brand, formName, configuration, 'en')).findings));
    await assert.rejects(
      () => editor.save(brand, formName, revision, configuration, 'en'),
      (error) => error instanceof FormConfigEditorError && inspect(error.findings),
    );
    await assert.rejects(
      () =>
        editor.prepareDraftPreview(
          brand,
          'test',
          'session',
          formName,
          configuration,
          'edit',
          ['Researcher'],
          undefined,
        ),
      (error) => error instanceof FormConfigEditorError && inspect(error.findings),
    );
    assert(
      await editor.prepareDraftPreview(brand, 'test', 'session', formName, configuration, 'edit', ['Admin'], undefined),
    );
  });

  it('accepts the complete serializable RDMP and Data Record stock demo forms', async () => {
    const { editor } = fixture(stockReusableForms);
    for (const stock of [stockPlan, stockDataRecord]) {
      const configuration: FormConfigFrame = JSON.parse(
        JSON.stringify(stock, (_key, value) => (value instanceof RegExp ? value.source : value)),
      );
      const findings = (
        await editor.validate(brand, formName, { ...configuration, name: formName, type: 'dataset' }, 'en')
      ).findings;
      assert.deepEqual(
        findings.filter((finding) => finding.severity === 'error'),
        [],
        stock.name,
      );
    }
  });

  it('names the shared reference and locates an unknown local override', async () => {
    const { editor } = fixture(stockReusableForms);
    const configuration = JSON.parse(JSON.stringify({ ...stockPlan, name: formName, type: 'dataset' }));
    let pointer = '';
    walkFormConfig(configuration, (node, at) => {
      if (node.name !== 'contributor_ci' || (node.component as { class?: string }).class !== 'ReusableComponent')
        return;
      const component = node.component as {
        config: {
          label?: string;
          componentDefinitions: Array<{ component: { config: Record<string, unknown> } }>;
        };
      };
      component.config.label = 'Chief investigator';
      component.config.componentDefinitions[0].component.config.componentDefinitions = [
        { name: 'unknown-local-override', component: { class: 'SimpleInputComponent' } },
      ];
      pointer = at + '/component/config/componentDefinitions/0/component/config/componentDefinitions/0/name';
    });
    assert(pointer);
    const found = (findings: readonly { severity: string; pointer: string; message: string }[]) =>
      findings.some(
        (finding) =>
          finding.severity === 'error' &&
          finding.pointer === pointer &&
          /Chief investigator.*shared definition/.test(finding.message),
      );
    assert(found((await editor.validate(brand, formName, configuration, 'en')).findings));
    const { revision } = await editor.get(brand, formName, 'en');
    await assert.rejects(
      () => editor.save(brand, formName, revision, configuration, 'en'),
      (error) => error instanceof FormConfigEditorError && found(error.findings),
    );
    await assert.rejects(
      () => editor.prepareDraftPreview(brand, 'rdmp', 'session', formName, configuration, 'edit', ['Admin'], {}),
      (error) => error instanceof FormConfigEditorError && found(error.findings),
    );
  });

  const setValue = (config: Record<string, unknown> = {}) => ({
    type: 'setValue',
    config: { fieldPath: '/roundFiveA', fieldPathKind: 'componentJsonPointer', valueTemplate: '"copied"', ...config },
  });
  const opening = (extra: Record<string, unknown> = {}) => ({
    name: 'Review opening behaviour',
    conditionKind: 'jsonpointer',
    condition: '::form.definition.ready',
    runOnFormReady: true,
    actions: [setValue()],
    ...extra,
  });
  const content = (template: unknown) => ({
    name: 'roundFiveContent',
    component: {
      class: 'ContentComponent',
      config: { content: 'Expected authored content', template },
    },
  });
  const viewTemplate = (template: string) => ({
    ...answer('roundFiveView', 'Review View answer'),
    overrides: { formModeClasses: { view: { component: 'ContentComponent', template } } },
  });
  const configuredField = (className: string, modelClass: string, config: Record<string, unknown>) => ({
    name: 'roundFiveField',
    component: { class: className, config },
    model: { class: modelClass },
  });

  it('locates both copies when shared wrappers expand to the same stored name', async () => {
    const { editor } = fixture({
      investigator: [
        {
          name: 'template',
          component: { class: 'SimpleInputComponent', config: { label: 'Investigator' } },
          model: { class: 'SimpleInputModel' },
          overrides: { replaceName: 'investigator' },
        },
      ],
    });
    const reference = (name: string, mode?: 'edit' | 'view') => ({
      name,
      component: { class: 'ReusableComponent' },
      overrides: { reusableFormName: 'investigator' },
      ...(mode && { constraints: { allowModes: [mode] } }),
    });
    const modes = ['edit', 'view'] as const;
    const { revision } = await editor.get(brand, formName, 'en');
    for (const copies of [
      [reference('investigator'), reference('investigator_copy')],
      [reference('investigator', 'edit'), reference('investigator', 'view')],
    ]) {
      const configuration = { ...draft(), componentDefinitions: copies };
      const pointers = copies.map((_, index) => `/componentDefinitions/${index}/name`);
      const inspect = (
        findings: readonly { code: string; severity: string; pointer: string; mode?: string }[],
        mode: string,
      ) =>
        findings
          .filter(
            (finding) =>
              finding.code === 'duplicate-projected-field-name' &&
              finding.severity === 'error' &&
              finding.mode === mode,
          )
          .map((finding) => finding.pointer);
      const findings = (await editor.validate(brand, formName, configuration, 'en')).findings;
      for (const mode of modes) {
        assert.deepEqual(inspect(findings, mode), pointers);
        await assert.rejects(
          () => editor.prepareDraftPreview(brand, 'rdmp', 'session', formName, configuration, mode, ['Admin'], {}),
          (error) => error instanceof FormConfigEditorError && inspect(error.findings, mode).length === 2,
        );
      }
      await assert.rejects(
        () => editor.save(brand, formName, revision, configuration, 'en'),
        (error) => error instanceof FormConfigEditorError && inspect(error.findings, 'edit').length === 2,
      );
    }
    const configuration = {
      ...draft(),
      componentDefinitions: modes.map((mode) => ({
        ...answer('paired', 'Paired field'),
        constraints: { allowModes: [mode] },
      })),
    };
    assert(
      !(await editor.validate(brand, formName, configuration, 'en')).findings.some(
        (finding) => finding.severity === 'error',
      ),
    );
  });

  it('blocks required choice fields when all fixed answers are unavailable', async () => {
    const { editor } = fixture();
    const { revision } = await editor.get(brand, formName, 'en');
    for (const input of ['Dropdown', 'Radio', 'Checkbox', 'Typeahead']) {
      const lookup = input === 'Typeahead';
      const key = lookup ? 'staticOptions' : 'options';
      const field = configuredField(`${input}InputComponent`, `${input}InputModel`, {
        ...(lookup && { requireSelection: true }),
        [key]: [],
      });
      const model = { ...field.model, config: { validators: [{ class: 'required' }] } };
      const config = { ...draft(), componentDefinitions: [{ ...field, model }] };
      const found = (findings: readonly { code: string; severity: string; pointer: string }[]) =>
        findings.some(
          (finding) =>
            finding.code === 'required-choice-without-choices' &&
            finding.severity === 'error' &&
            finding.pointer.endsWith('/' + key),
        );
      assert(found((await editor.validate(brand, formName, config, 'en')).findings), input);
      await assert.rejects(
        () => editor.save(brand, formName, revision, config, 'en'),
        (error) => error instanceof FormConfigEditorError && found(error.findings),
      );
      field.component.config[key] = [{ label: 'A choice', value: 'a' }];
      assert(
        !(await editor.validate(brand, formName, config, 'en')).findings.some(
          (finding) => finding.severity === 'error',
        ),
        input,
      );
    }
  });

  it('blocks required fixed lookups whose normalized results cannot store a reachable answer', async () => {
    const { editor } = fixture();
    const { revision } = await editor.get(brand, formName, 'en');
    const options = [
      { label: 'Alpha', value: 'a' },
      { label: 'Alpine', value: 'b' },
    ];
    const fixtures: Array<[Record<string, unknown>, string]> = [
      [{ staticOptions: [{ label: 'Alpha', value: [] }] }, '/staticOptions/0/value'],
      [{ minChars: 7 }, '/minChars'],
      [{ valueMode: 'optionObject', optionObjectFields: { code: 'vale' } }, '/optionObjectFields/code'],
      [{ valueMode: 'optionObject', optionObjectFields: { code: 5 } }, '/optionObjectFields/code'],
      [
        {
          maxResults: 1,
          staticOptions: [
            { label: 'Alphabet', value: 'a', disabled: true },
            { label: 'Alpha', value: 'a' },
          ],
        },
        '/maxResults',
      ],
    ];
    const configuration = (extra: Record<string, unknown>) => ({
      ...draft(),
      componentDefinitions: [
        {
          ...configuredField('TypeaheadInputComponent', 'TypeaheadInputModel', {
            staticOptions: options,
            minChars: 1,
            requireSelection: true,
            ...extra,
          }),
          model: { class: 'TypeaheadInputModel', config: { validators: [{ class: 'required' }] } },
        },
      ],
    });
    for (const [extra, suffix] of fixtures) {
      const value = configuration(extra);
      const unavailable = (findings: readonly { code: string; severity: string; pointer: string }[]) =>
        findings.some(
          (finding) =>
            finding.code === 'required-choice-without-choices' &&
            finding.severity === 'error' &&
            finding.pointer.endsWith(suffix),
        );
      assert(unavailable((await editor.validate(brand, formName, value, 'en')).findings), suffix);
      await assert.rejects(
        () => editor.save(brand, formName, revision, value, 'en'),
        (error) => error instanceof FormConfigEditorError && unavailable(error.findings),
      );
    }
    for (const config of [
      { staticOptions: [{ label: 'A', value: 'findable-code' }], minChars: 6 },
      { requireSelection: false, minChars: 50 },
      { staticOptions: [{ label: 'Alpha', value: {} }] },
      { valueMode: 'optionObject', optionObjectFields: { code: 'vale', key: 'value' } },
      {
        valueMode: 'optionObject',
        optionObjectFields: { text: 'title' },
        labelField: 'title',
        staticOptions: [{ label: 'Alpha', raw: { title: 'Mapped name' } }],
      },
    ])
      assert(
        !(await editor.validate(brand, formName, configuration(config), 'en')).findings.some(
          (f) => f.severity === 'error',
        ),
      );
  });

  it('blocks unresolved form-level error targets and keeps valid or summary targets', async () => {
    const { editor } = fixture();
    const { revision } = await editor.get(brand, formName, 'en');
    const fields = [answer('firstAnswer', 'First'), answer('secondAnswer', 'Second')];
    const rule = { class: 'different-values', config: { controlNames: fields.map((field) => field.name) } };
    const configuration = {
      ...draft(),
      componentDefinitions: fields,
      validators: [{ ...rule, targetField: { dataModel: ['removedAnswer'] } }],
    };
    const found = (findings: readonly { code: string; severity: string; pointer: string }[]) =>
      findings.some(
        (finding) =>
          finding.code === 'missing-validator-field' &&
          finding.severity === 'error' &&
          finding.pointer === '/validators/0/targetField',
      );
    assert(found((await editor.validate(brand, formName, configuration, 'en')).findings));
    await assert.rejects(
      () => editor.save(brand, formName, revision, configuration, 'en'),
      (error) => error instanceof FormConfigEditorError && found(error.findings),
    );
    for (const targetField of [undefined, { dataModel: ['secondAnswer'] }]) {
      const valid = { ...configuration, validators: [{ ...rule, ...(targetField && { targetField }) }] };
      assert(!(await editor.validate(brand, formName, valid, 'en')).findings.some((f) => f.severity === 'error'));
    }
    const withViewTarget = {
      ...configuration,
      componentDefinitions: [
        ...fields,
        { ...answer('removedAnswer', 'View only'), constraints: { allowModes: ['view'] } },
      ],
    };
    assert(!found((await editor.validate(brand, formName, withViewTarget, 'en')).findings));
  });

  it('locates plain string choices and offers conversion for a fully unlabelled list', async () => {
    const { editor } = fixture();
    const { revision } = await editor.get(brand, formName, 'en');
    for (const input of ['Dropdown', 'Radio', 'Checkbox']) {
      const field = configuredField(input + 'InputComponent', input + 'InputModel', { options: ['Yes', 'No'] });
      const configuration = { ...draft(), componentDefinitions: [field] };
      const found = (findings: readonly { code: string; severity: string; pointer: string }[]) =>
        findings.some(
          (finding) =>
            finding.code === 'invalid-option-entry' &&
            finding.severity === 'error' &&
            finding.pointer.endsWith('/options/0'),
        );
      const checked = await editor.validate(brand, formName, configuration, 'en');
      assert(found(checked.findings));
      assert(checked.findings.some((f) => f.fix === 'label-string-choices'));
      await assert.rejects(
        () => editor.save(brand, formName, revision, configuration, 'en'),
        (error) => error instanceof FormConfigEditorError && found(error.findings),
      );
      field.component.config.options = [
        { label: 'Yes', value: 'Yes' },
        { label: 'No', value: 'No' },
      ];
      assert(
        !(await editor.validate(brand, formName, configuration, 'en')).findings.some((f) => f.severity === 'error'),
      );
    }
  });

  it('warns about a same-name role split when the roles cannot see both fields', async () => {
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      componentDefinitions: [
        { ...answer('roleAnswer', 'Admin answer'), constraints: { authorization: { allowRoles: ['Admin'] } } },
        { ...answer('roleAnswer', 'Other answer'), constraints: { authorization: { denyRoles: ['Admin'] } } },
      ],
    };
    const { findings } = await editor.validate(brand, formName, configuration, 'en');
    assert(findings.some((f) => f.code === 'duplicate-field-name' && f.severity === 'warning'));
    assert(!findings.some((f) => f.severity === 'error'));
    for (const role of ['Admin', 'Researcher'])
      assert(
        (await editor.prepareDraftPreview(brand, 'rdmp', 'session', formName, configuration, 'edit', [role], {})).token,
      );
  });

  it('accepts the numeric string that the record form uses for minimum length', async () => {
    const { editor } = fixture();
    const field = answer('shortText', 'Short text');
    const configuration = {
      ...draft(),
      componentDefinitions: [
        {
          ...field,
          model: { ...field.model, config: { validators: [{ class: 'minLength', config: { minLength: '3' } }] } },
        },
      ],
    };
    assert.deepEqual(
      (await editor.validate(brand, formName, configuration, 'en')).findings.filter((f) => f.severity === 'error'),
      [],
    );
  });

  const reviewedCases: Array<[string, unknown, string, RegExp, 'edit' | 'view']> = [
    [
      'numeric Content template',
      content(42),
      '/componentDefinitions/1/component/config/template',
      /text for template/,
      'edit',
    ],
    [
      'invalid Content template',
      content('{{#if'),
      '/componentDefinitions/1/component/config/template',
      /template.*cannot compile/,
      'edit',
    ],
    [
      'invalid View template',
      viewTemplate('{{#if'),
      '/componentDefinitions/1/overrides/formModeClasses/view/template',
      /template.*cannot compile/,
      'view',
    ],
    [
      'unknown helper',
      content('{{formatDat content}}'),
      '/componentDefinitions/1/component/config/template',
      /unknown helper “formatDat”.*Did you mean “formatDate”/,
      'edit',
    ],
    [
      'unknown block helper',
      content('{{#iff content}}Yes{{/iff}}'),
      '/componentDefinitions/1/component/config/template',
      /unknown helper “iff”.*Did you mean “if”/,
      'edit',
    ],
    [
      'unknown unescaped helper',
      content('{{{markdown content}}}'),
      '/componentDefinitions/1/component/config/template',
      /unknown helper “markdown”/,
      'edit',
    ],
    [
      'unknown subexpression helper',
      content('{{#if (formatDat content)}}Yes{{/if}}'),
      '/componentDefinitions/1/component/config/template',
      /unknown helper “formatDat”/,
      'edit',
    ],
    [
      'missing View helper',
      viewTemplate('{{upppercase content}}'),
      '/componentDefinitions/1/overrides/formModeClasses/view/template',
      /unknown helper “upppercase”/,
      'view',
    ],
    [
      'missing partial',
      content('{{#*inline "ethicsBlurb"}}Hello{{/inline}}{{> ethicBlurb}}'),
      '/componentDefinitions/1/component/config/template',
      /unknown partial “ethicBlurb”.*Did you mean “ethicsBlurb”/,
      'edit',
    ],
    [
      'missing partial without a near match',
      content('{{> ethicsBlurb}}'),
      '/componentDefinitions/1/component/config/template',
      /unknown partial “ethicsBlurb”.*Use a registered partial/,
      'edit',
    ],
    [
      'numeric date format',
      configuredField('DateInputComponent', 'DateInputModel', { dateFormat: 5 }),
      '/componentDefinitions/1/component/config/dateFormat',
      /text for date format/,
      'view',
    ],
    [
      'numeric picker date format',
      configuredField('DateInputComponent', 'DateInputModel', { bsFullConfig: { dateInputFormat: 5 } }),
      '/componentDefinitions/1/component/config/bsFullConfig/dateInputFormat',
      /text for date input format/,
      'edit',
    ],
    [
      'wrong file types',
      configuredField('FileUploadComponent', 'FileUploadModel', { restrictions: { allowedFileTypes: [5] } }),
      '/componentDefinitions/1/component/config/restrictions/allowedFileTypes/0',
      /text/,
      'edit',
    ],
    [
      'numeric PDF name template',
      configuredField('PDFListComponent', 'PDFListModel', { fileNameTemplate: 5 }),
      '/componentDefinitions/1/component/config/fileNameTemplate',
      /text for file name template/,
      'edit',
    ],
    [
      'invalid PDF name template',
      {
        ...configuredField('PDFListComponent', 'PDFListModel', { fileNameTemplate: '{{#if}}' }),
        constraints: { allowModes: ['view'] },
      },
      '/componentDefinitions/1/component/config/fileNameTemplate',
      /template.*cannot compile/,
      'view',
    ],
    [
      'numeric replacement name',
      { ...answer('required', 'Reviewed field'), overrides: { replaceName: 5 } },
      '/componentDefinitions/1/overrides/replaceName',
      /text for the stored answer name/,
      'edit',
    ],
    [
      'null radio option',
      configuredField('RadioInputComponent', 'RadioInputModel', { options: [{ label: 'A', value: 'a' }, null] }),
      '/componentDefinitions/1/component/config/options/1',
      /cannot display as a labelled choice/,
      'edit',
    ],
    [
      'null checkbox option',
      configuredField('CheckboxInputComponent', 'CheckboxInputModel', { options: [{ label: 'A', value: 'a' }, null] }),
      '/componentDefinitions/1/component/config/options/1',
      /cannot display as a labelled choice/,
      'edit',
    ],
    [
      'string radio options',
      configuredField('RadioInputComponent', 'RadioInputModel', { options: 'abc' }),
      '/componentDefinitions/1/component/config/options',
      /list for options/,
      'edit',
    ],
    [
      'string dropdown options',
      configuredField('DropdownInputComponent', 'DropdownInputModel', { options: 'abc' }),
      '/componentDefinitions/1/component/config/options',
      /list for options/,
      'edit',
    ],
  ];
  for (const [label, field, pointer, message, mode] of reviewedCases) {
    it('blocks and locates ' + label + ' with a sample answer', async () => {
      const { editor } = fixture();
      const configuration = { ...draft(), componentDefinitions: [answer('roundFiveA', 'Review first answer'), field] };
      const { revision } = await editor.get(brand, formName, 'en');
      const found = (findings: readonly { severity: string; pointer: string; message: string }[]) =>
        findings.some(
          (finding) => finding.severity === 'error' && finding.pointer === pointer && message.test(finding.message),
        );
      const findings = (await editor.validate(brand, formName, configuration, 'en')).findings;
      assert(found(findings), JSON.stringify(findings));
      await assert.rejects(
        () => editor.save(brand, formName, revision, configuration, 'en'),
        (error) => error instanceof FormConfigEditorError && found(error.findings),
      );
      await assert.rejects(
        () =>
          editor.prepareDraftPreview(brand, 'rdmp', 'session', formName, configuration, mode, ['Admin'], {
            roundFiveA: 'Sample answer',
            roundFiveView: 'Sample answer',
            roundFiveField: '2026-12-04',
          }),
        (error) => error instanceof FormConfigEditorError && found(error.findings),
      );
    });
  }

  it('accepts institutional defaults, legacy empty options and typed choices in both modes', async () => {
    const { editor } = fixture();
    const fieldWithDefault = (field: ReturnType<typeof configuredField>, name: string, defaultValue: unknown) => ({
      ...field,
      name,
      model: { ...field.model, config: { defaultValue } },
    });
    const options = [
      { label: 'Select…', value: '' },
      { label: 'Zero', value: 0 },
      { label: 'No', value: false },
    ];
    const configuration = {
      ...draft(),
      componentDefinitions: [
        fieldWithDefault(
          configuredField('SimpleInputComponent', 'SimpleInputModel', { type: 'number' }),
          'established',
          0,
        ),
        fieldWithDefault(configuredField('SimpleInputComponent', 'SimpleInputModel', { type: 'text' }), 'count', 5),
        fieldWithDefault(configuredField('TextAreaComponent', 'TextAreaModel', { rows: '4', cols: '40' }), 'types', []),
        fieldWithDefault(configuredField('TextAreaComponent', 'TextAreaModel', {}), 'domains', null),
        fieldWithDefault(configuredField('DropdownInputComponent', 'DropdownInputModel', { options }), 'choice', 0),
        fieldWithDefault(configuredField('RadioInputComponent', 'RadioInputModel', { options }), 'radio', false),
        fieldWithDefault(
          configuredField('CheckboxInputComponent', 'CheckboxInputModel', { options, multipleValues: true }),
          'checks',
          [0, false],
        ),
        content(
          '{{#*inline "blurb"}}{{#if content}}{{content}}{{/if}}{{/inline}}{{> blurb}}{{#formData.visible}}Visible{{/formData.visible}}',
        ),
      ],
    };
    const { findings } = await editor.validate(brand, formName, configuration, 'en');
    assert.deepEqual(
      findings.filter(
        (finding) =>
          finding.severity === 'error' ||
          finding.code === 'invalid-draft-setting' ||
          finding.code === 'empty-option-value',
      ),
      [],
    );
    for (const mode of ['edit', 'view'] as const) {
      const { token } = await editor.prepareDraftPreview(
        brand,
        'rdmp',
        'session',
        formName,
        configuration,
        mode,
        ['Admin'],
        undefined,
      );
      const result = editor.getDraftPreview(brand.id, 'rdmp', 'session', token);
      assert.equal(result.configuration.componentDefinitions.length, configuration.componentDefinitions.length);
    }
  });

  it('locates tolerated schema type mismatches as warnings', async () => {
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      componentDefinitions: [configuredField('TextAreaComponent', 'TextAreaModel', { cols: false, visible: 'no' })],
    };
    const { findings } = await editor.validate(brand, formName, configuration, 'en');
    assert.equal(
      findings.some((finding) => finding.severity === 'error'),
      false,
    );
    assert(
      findings.some(
        (finding) =>
          finding.severity === 'warning' &&
          finding.pointer.endsWith('/cols') &&
          finding.message.endsWith('for the number of columns.'),
      ),
    );
    assert(findings.some((finding) => finding.severity === 'warning' && finding.pointer.endsWith('/visible')));
  });

  it('reports unknown presentation values without blocking a legacy lookup or text field', async () => {
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      componentDefinitions: [
        configuredField('TypeaheadInputComponent', 'TypeaheadInputModel', { sourceType: 'custom-lookup' }),
        { ...configuredField('SimpleInputComponent', 'SimpleInputModel', { type: 'custom-input' }), name: 'second' },
      ],
    };
    const findings = (await editor.validate(brand, formName, configuration, 'en')).findings;
    assert.equal(
      findings.some((finding) => finding.severity === 'error'),
      false,
    );
    assert(
      findings.some(
        (finding) =>
          finding.pointer === '/componentDefinitions/0/component/config/sourceType' && finding.severity === 'warning',
      ),
    );
    assert(
      findings.some(
        (finding) =>
          finding.pointer === '/componentDefinitions/1/component/config/type' && finding.severity === 'warning',
      ),
    );
  });

  for (const [label, behaviours, pointer, message] of [
    [
      'opening formula',
      [opening({ actions: [setValue({ valueTemplate: '(' })] })],
      '/behaviours/0/actions/0/config/valueTemplate',
      /Review opening behaviour.*Do.*Step 1.*cannot compile/,
    ],
    [
      'JSONata condition',
      [opening({ conditionKind: 'jsonata', condition: '((( $$' })],
      '/behaviours/0/condition',
      /When.*cannot compile/,
    ],
    ['numeric condition', [opening({ condition: 5 })], '/behaviours/0/condition', /When.*text/],
    ['null condition', [opening({ condition: null })], '/behaviours/0/condition', /When.*text/],
    [
      'unknown condition kind',
      [opening({ conditionKind: 'nosuch' })],
      '/behaviours/0/conditionKind',
      /Review opening behaviour/,
    ],
    [
      'numeric destination',
      [opening({ actions: [setValue({ fieldPath: 5 })] })],
      '/behaviours/0/actions/0/config/fieldPath',
      /Do.*Step 1.*text/,
    ],
    ['string behaviour list', 'abc', '/behaviours', /list of behaviours/],
    ['object behaviour list', {}, '/behaviours', /list of behaviours/],
    ['null behaviour', [null], '/behaviours/0', /Behaviour 1/],
    [
      'string Do steps',
      [opening({ actions: 'x' })],
      '/behaviours/0/actions',
      /Review opening behaviour.*Do.*list of steps/,
    ],
    [
      'string Process steps',
      [opening({ processors: 'x' })],
      '/behaviours/0/processors',
      /Review opening behaviour.*Process.*list of steps/,
    ],
    [
      'numeric Process step settings',
      [opening({ processors: [{ type: 'jsonataTransform', config: 5 }] })],
      '/behaviours/0/processors/0/config',
      /Review opening behaviour.*Process.*Step 1.*object/,
    ],
    [
      'string On error steps',
      [opening({ onError: 'x' })],
      '/behaviours/0/onError',
      /Review opening behaviour.*On error.*list of steps/,
    ],
  ] as const) {
    it('blocks and locates ' + label + ' consistently in Validate, Save, Edit and View', async () => {
      const { editor } = fixture();
      const configuration = {
        ...draft(),
        behaviours,
        componentDefinitions: [answer('roundFiveA', 'Review first answer')],
      };
      const { revision } = await editor.get(brand, formName, 'en');
      const found = (findings: readonly { severity: string; pointer: string; message: string }[]) =>
        findings.some(
          (finding) => finding.severity === 'error' && finding.pointer === pointer && message.test(finding.message),
        );
      assert(found((await editor.validate(brand, formName, configuration, 'en')).findings));
      await assert.rejects(
        () => editor.save(brand, formName, revision, configuration, 'en'),
        (error) => error instanceof FormConfigEditorError && found(error.findings),
      );
      for (const mode of ['edit', 'view'] as const) {
        await assert.rejects(
          () =>
            editor.prepareDraftPreview(brand, 'rdmp', 'session', formName, configuration, mode, ['Admin'], {
              roundFiveA: 'Sample answer',
            }),
          (error) => error instanceof FormConfigEditorError && found(error.findings),
        );
      }
    });
  }

  it('blocks or constructs deterministic wrong-type leaf mutations in stock validator and View settings', async function () {
    this.timeout(30_000);
    const { editor, forms } = fixture();
    type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
    const leaves = function* (value: Json, path: string[] = []): Generator<[string[], Json]> {
      if (value && typeof value === 'object' && Object.keys(value).length) {
        for (const [key, child] of Object.entries(value)) yield* leaves(child, [...path, key]);
      } else yield [path, value];
    };
    let accepted = 0;
    let rejected = 0;
    for (const stock of [stockPlan, stockDataRecord]) {
      // Keep the stock check and its exact control names. Project these two fields
      // in isolation so unrelated site dependencies cannot mask a mutation.
      const rules = stock.validators![0];
      const names = rules.config!.controlNames as string[];
      const config = {
        ...draft(),
        validators: [
          {
            ...rules,
            message: 'Different answers',
            targetField: { dataModel: [names[1]] },
            groups: { include: ['all'], exclude: ['advisory'] },
          },
        ],
        componentDefinitions: names.map((name) => ({
          ...answer(name, name),
          overrides: {
            replaceName: name,
            formModeClasses: {
              view: {
                component: 'ContentComponent',
                model: 'SimpleInputModel',
                layout: 'DefaultLayout',
                template: '<b>{{content}}</b>',
              },
            },
          },
        })),
      };
      assert.equal(
        (await editor.validate(brand, formName, config, 'en')).findings.filter((item) => item.severity === 'error')
          .length,
        0,
      );
      const json = config as unknown as Json;
      const candidates = [...leaves(json)].filter(([path]) => path[0] === 'validators' || path.includes('overrides'));
      for (const [path, original] of candidates) {
        const types: Json[] = [false, 42, 'wrong', ['wrong'], { unexpected: true }, null];
        const values = types.filter(
          (value) => typeof value !== typeof original || Array.isArray(value) !== Array.isArray(original),
        );
        if (path.join('/') === 'validators/0/message') values.push('Enter different answers.');
        for (const value of values) {
          const mutated = structuredClone(config);
          let parent: object = mutated;
          for (const segment of path.slice(0, -1)) parent = Reflect.get(parent, segment);
          Reflect.set(parent, path.at(-1)!, value);
          const errors = (await editor.validate(brand, formName, mutated, 'en')).findings.filter(
            (item) => item.severity === 'error',
          );
          if (errors.length) {
            rejected++;
            assert(
              errors.some((finding) => finding.pointer.startsWith('/' + path.slice(0, 2).join('/'))),
              JSON.stringify({ path, value, errors }),
            );
            continue;
          }
          for (const mode of ['edit', 'view'] as const)
            for (const role of brand.roles) {
              const actual = await forms.buildClientFormConfig(
                mutated as unknown as FormConfigFrame,
                mode,
                [role.name],
                undefined,
                undefined,
                brand.name,
                undefined,
                undefined,
                false,
                true,
                { locateConstruction: true },
              );
              assert.deepEqual(
                projectedConstructionFailures(actual, mode, formValidatorsSharedDefinitions),
                [],
                path.join('/'),
              );
            }
          accepted++;
        }
      }
    }
    assert(accepted > 0 && rejected > 0, JSON.stringify({ accepted, rejected }));
  });

  it('checks schema-derived leaf mutations and corrupt templates before running a sampled record form', async function () {
    this.timeout(30_000);
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      componentDefinitions: [
        {
          ...answer('roundFiveA', 'First answer'),
          expressions: [
            {
              name: 'value formula',
              config: { conditionKind: 'jsonata', condition: 'true', template: '"sample"', target: 'model.value' },
            },
          ],
        },
        configuredField('DateInputComponent', 'DateInputModel', { dateFormat: 'YYYY-MM-DD' }),
        content('<p>{{content}}</p>'),
        viewTemplate('<p>{{content}}</p>'),
      ],
      behaviours: [opening()],
    };
    const paths = [
      '/componentDefinitions/0/expressions/0/config/condition',
      '/componentDefinitions/0/expressions/0/config/template',
      '/componentDefinitions/1/component/config/dateFormat',
      '/componentDefinitions/2/component/config/template',
      '/componentDefinitions/3/overrides/formModeClasses/view/template',
      '/behaviours/0/condition',
      '/behaviours/0/actions/0/config/fieldPath',
      '/behaviours/0/actions/0/config/valueTemplate',
    ];
    let mutations = 0;
    let runs = 0;
    for (const path of paths) {
      const parts = path.slice(1).split('/');
      for (const value of [null, 5, false, [], {}, '{{#if', '"sample"']) {
        const mutated = structuredClone(configuration);
        let parent: object = mutated;
        for (const segment of parts.slice(0, -1)) parent = Reflect.get(parent, segment);
        Reflect.set(parent, parts.at(-1)!, value);
        const wrongType = formSchemaProblems(mutated).some((problem) => problem.pointer === path);
        if (typeof value !== 'string' && !wrongType) continue;
        // The event selector and date format are literal settings, not templates.
        if (
          typeof value === 'string' &&
          (path.includes('dateFormat') || path === '/behaviours/0/condition' || path.endsWith('/fieldPath'))
        )
          continue;
        mutations++;
        const findings = (await editor.validate(brand, formName, mutated, 'en')).findings;
        if (findings.some((finding) => finding.severity === 'error')) {
          assert(
            findings.some(
              (finding) =>
                finding.severity === 'error' &&
                (finding.pointer === path ||
                  (finding.pointer === path.split('/config/')[0] && /expressions/.test(path))),
            ),
            JSON.stringify({ path, findings }),
          );
          continue;
        }
        if (wrongType) assert(findings.some((finding) => finding.severity === 'warning' && finding.pointer === path));
        for (const mode of ['edit', 'view'] as const) {
          const sample = {
            roundFiveA: 'Sample answer',
            roundFiveField: '2026-12-04',
            roundFiveView: 'Sample View answer',
          };
          const { token } = await editor.prepareDraftPreview(
            brand,
            'rdmp',
            'mutations',
            formName,
            mutated,
            mode,
            ['Admin'],
            sample,
          );
          const projected = editor.getDraftPreview(brand.id, 'rdmp', 'mutations', token);
          assert.deepEqual(projected.sample, sample);
          assert(projected.configuration.componentDefinitions.length > 0);
          for (const entry of projected.templates) {
            if (entry.kind === 'jsonata') {
              await jsonataCompile(entry.value).evaluate({ formData: sample, value: sample.roundFiveA });
            } else if (entry.key.at(-1) === 'template' && /^(?:<p>|")/.test(entry.value)) {
              const rendered = handlebarsCompile(entry.value)({ content: sample.roundFiveView, formData: sample });
              assert.equal(typeof rendered, 'string');
            }
          }
        }
        runs++;
      }
    }
    assert.equal(mutations, 50);
    assert(runs > 0);
  });

  it('sanitizes changed static content and preserves installed legacy and templated content', () => {
    const legacy = '<p class="legacy-class">Legacy content</p>';
    const newHtml = '<p onclick="test()">Hello <a href="javascript:test()">world</a></p>';
    const content = (value: string, template?: string) => ({
      component: { class: 'ContentComponent', config: { content: value, ...(template && { template }) } },
    });
    const configuration = {
      componentDefinitions: [content(newHtml), content(legacy), content(newHtml, '{{content}}')],
    };
    const installed = { componentDefinitions: [content(legacy)] };
    const result = sanitizeNewFormContent(configuration, installed) as typeof configuration;
    assert.equal(result.componentDefinitions[0].component.config.content, '<p>Hello <a>world</a></p>');
    assert.equal(configuration.componentDefinitions[0].component.config.content, newHtml);
    assert.deepEqual(result.componentDefinitions.slice(1), configuration.componentDefinitions.slice(1));
  });

  it('lists installed brand forms with catalogue, resolved labels, source, and workflow usage', async () => {
    const { editor } = fixture();
    const list = await editor.list(brand);
    const text = list.components.find((item) => item.componentClass === 'SimpleInputComponent');
    assert.equal(text?.displayName, 'Text input');
    assert.equal(text.modelClass, 'SimpleInputModel');
    assert.deepEqual(text.allowedModels, ['SimpleInputModel']);
    assert(text.allowedInSlots.includes('root'));
    const tab = list.components.find((item) => item.componentClass === 'TabContentComponent');
    assert.deepEqual(tab?.allowedInSlots, ['tabs']);
    assert.deepEqual(tab.allowedModels, []);
    assert.equal(tab.layoutClass, 'TabContentLayout');
    assert.deepEqual(list.roles, [{ name: 'Admin' }, { name: 'Researcher' }, { name: 'Reviewer' }]);
    assert.deepEqual(list.vocabularies, [
      { id: 'choices-id', slug: 'choices', name: 'Example choices', count: 1 },
      { id: 'nested-id', slug: 'nested', name: 'Example tree', count: 2 },
    ]);
    assert.deepEqual((await editor.list(otherBrand)).vocabularies, []);
    assert(list.expressionOperations.includes('fetchMetadata'));
    assert(list.layouts.includes('DefaultLayout'));
    assert.equal(list.validators.find((entry) => entry.class === 'jsonata-expression')?.synchronous, false);
    for (const component of ['GroupComponent', 'RepeatableComponent', 'PDFListComponent', 'ContentComponent'])
      assert.equal(list.components.find((entry) => entry.componentClass === component)?.editableInput, false);
    assert.equal(list.components.find((entry) => entry.componentClass === 'SimpleInputComponent')?.editableInput, true);
    assert.deepEqual(
      list.validators.find((entry) => entry.class === 'min'),
      {
        class: 'min',
        label: 'Minimum value',
        params: { min: { type: 'number', required: true, label: 'Minimum value' } },
        defaultMessageKey: '@validator-error-min',
        synchronous: true,
        description: undefined,
      },
    );
    assert.deepEqual(
      list.forms.map((form) => [form.name, form.source, form.overridden]),
      [[formName, 'registered', false]],
    );
    assert.deepEqual(
      list.forms[0].stages.map((stage) => stage.name),
      ['draft'],
    );
    const detail = await editor.get(brand, formName, 'en');
    assert.equal(detail.translations['@field-title'], 'Project title');
    assert.equal(detail.translations['@draft-stage'], 'Draft stage');
    assert.deepEqual(
      detail.workflowStages.map((stage) => stage.name),
      ['draft', 'review'],
    );
    assert.deepEqual(detail.findings, []);
    assert.deepEqual((await editor.list(otherBrand)).forms, []);
    await assert.rejects(() => editor.get(otherBrand, formName, 'en'), { status: 404 });
  });

  it('rejects schema and policy errors and only offers a safe form-ready fix', async () => {
    const { editor } = fixture();
    const value = {
      ...proposed(),
      expressions: [
        {
          name: 'browser-event',
          config: {
            target: 'form.enabledValidationGroups',
            condition: '/title::field.value.changed',
            template: '{"include":["submit"]}',
          },
        },
        {
          name: 'disabled',
          config: {
            target: 'form.enabledValidationGroups',
            runOnFormReady: false,
            template: '{"include":["submit"]}',
          },
        },
      ],
      validationGroups: { advisory: { description: 'Wrong membership', initialMembership: 'all' } },
      validationOperations: { submit: { enabledValidationGroups: ['submit'], allowedTargetSteps: ['missing'] } },
    };
    const check = await editor.validate(brand, formName, value, 'en');
    assert(check.findings.some((item) => item.code === 'advisory-membership'));
    assert(check.findings.some((item) => item.code === 'missing-target-step'));
    assert(check.findings.some((item) => item.code === 'unknown-group'));
    assert.equal(check.findings.filter((item) => item.fix === 'enable-form-ready').length, 1);
    assert(check.findings.some((item) => item.pointer === '/expressions/0' && !item.fix));
    const detail = await editor.get(brand, formName, 'en');
    await assert.rejects(
      () => editor.save(brand, formName, detail.revision, { ...value, componentDefinitions: [{}] }, 'en'),
      (error: unknown) =>
        error instanceof FormConfigEditorError &&
        error.status === 422 &&
        error.findings.some((item) => item.pointer === '/componentDefinitions/0/component'),
    );
  });

  it('reports one friendly finding when an Advanced rule loses its event and data source', async () => {
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      componentDefinitions: [
        {
          name: 'machine_name',
          component: { class: 'SimpleInputComponent', config: { label: 'Project summary' } },
          expressions: [
            {
              name: 'internal-rule',
              config: {
                condition: '/oldSource::field.value.changed',
                template: 'formData.oldSource = "yes"',
                target: 'field.visible',
              },
            },
          ],
        },
      ],
    };
    const result = await editor.validate(brand, formName, configuration, 'en');
    const findings = result.findings.filter((item) => item.code === 'rule-reference-missing');
    assert.equal(findings.length, 1);
    assert.equal(findings[0].pointer, '/componentDefinitions/0/expressions/0/config/condition');
    assert.match(findings[0].message, /Project summary/);
    assert.doesNotMatch(findings[0].message, /oldSource|internal-rule|machine_name/);
  });

  it('checks only the selected behaviour and reports precise authored formula keys', async () => {
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      debugValue: false,
      serverSyncOnSave: 'preserveLocalEdits',
      behaviours: [
        { extension: { ignoredByThisCheck: true } },
        {
          name: 'Populate field',
          condition: '(',
          conditionKind: 'jsonata',
          processors: [{ type: 'jsonataTransform', config: { template: '(' } }],
          actions: [
            {
              type: 'setValues',
              config: {
                values: [
                  { fieldPath: '/name', valueTemplate: 'value' },
                  { fieldPathKind: 'jsonata', fieldPath: '(', valueTemplate: '(' },
                ],
              },
            },
          ],
          onError: [{ type: 'runTemplate', config: { template: '(' } }],
        },
      ],
    };
    const original = structuredClone(configuration);
    const result = await editor.validate(brand, formName, configuration, 'en', { kind: 'behaviour-compile', index: 1 });
    assert.deepEqual(
      result.findings.map((item) => item.pointer),
      [
        '/behaviours/1/condition',
        '/behaviours/1/processors/0/config/template',
        '/behaviours/1/actions/0/config/values/1/valueTemplate',
        '/behaviours/1/actions/0/config/values/1/fieldPath',
        '/behaviours/1/onError/0/config/template',
      ],
    );
    assert.deepEqual(configuration, original);
  });

  it('locates behaviour dependencies, reports broken references and offers a precise read-only repair', async () => {
    const { editor } = fixture();
    const text = (name: string, label: string) => ({
      name,
      component: { class: 'SimpleInputComponent', config: { label } },
      model: { class: 'SimpleInputModel' },
    });
    const configuration = {
      ...draft(),
      componentDefinitions: [text('source', 'Funding body'), text('result', 'Funding scheme')],
      behaviours: [
        {
          name: 'Prepare funding',
          condition: '::form.definition.ready',
          conditionKind: 'jsonpointer',
          runOnFormReady: true,
          actions: [
            {
              type: 'setUIProperties',
              config: { properties: [{ fieldPath: '/result', target: 'field.disabled', value: true }] },
            },
          ],
        },
        {
          name: 'Fill funding',
          condition: '/source::field.value.changed',
          conditionKind: 'jsonpointer',
          actions: [{ type: 'setValue', config: { fieldPath: '/result', valueTemplate: '4' } }],
          onError: [
            { type: 'emitEvent', config: { fieldId: '/source', sourceId: '*', eventType: 'field.value.changed' } },
          ],
        },
      ],
    };
    const checked = await editor.validate(brand, formName, configuration, 'en');
    assert.deepEqual(
      checked.rules?.behaviours?.uses['/componentDefinitions/0'].map(({ relation, fallback }) => [relation, fallback]),
      [
        ['Starts here', false],
        ['Announces change', true],
      ],
    );
    assert.deepEqual(
      checked.rules?.behaviours?.uses['/componentDefinitions/1'].map(({ relation }) => relation),
      ['Changes field display', 'Fills answer'],
    );
    const repair = checked.findings.find((item) => item.code === 'behaviour-disabled-stored-answer');
    assert.deepEqual(repair?.repair, {
      owner: '/componentDefinitions/1',
      changes: [
        {
          pointer: '/behaviours/0/actions/0/config/properties/0/target',
          before: 'field.disabled',
          after: 'field.readonly',
        },
      ],
    });
    assert.match(repair!.message, /Funding scheme.*Prepare funding/);
    assert.equal(checked.findings.filter((item) => item.pointer === repair?.pointer).length, 1);
    assert.equal(checked.findings.filter((item) => item.code === 'behaviour-circular-trigger').length, 1);
    assert.equal(
      checked.findings.find((item) => item.code === 'behaviour-wrong-value')?.pointer,
      '/behaviours/1/actions/0/config/valueTemplate',
    );
    const removed = await editor.validate(
      brand,
      formName,
      { ...configuration, componentDefinitions: configuration.componentDefinitions.slice(1) },
      'en',
    );
    assert.equal(
      removed.findings.find((item) => item.code === 'behaviour-source-missing')?.pointer,
      '/behaviours/1/condition',
    );
  });

  it('rejects logical paths inherited by error actions and a reserved result name', async () => {
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      behaviours: [
        {
          name: 'Prepare funding',
          condition: '::form.definition.ready',
          conditionKind: 'jsonpointer',
          runOnFormReady: true,
          actions: [{ type: 'runTemplate', config: { template: '1', resultKey: 'formData' } }],
          onError: [
            {
              type: 'setUIProperties',
              config: {
                fieldPath: '/repeatable/0/value',
                fieldPathKind: 'logical',
                properties: [{ target: 'field.readonly', value: true }],
              },
            },
          ],
        },
      ],
    };
    const checked = await editor.validate(brand, formName, configuration, 'en', {
      kind: 'behaviour-compile',
      index: 0,
    });
    assert.deepEqual(
      checked.findings.map(({ pointer, severity }) => [pointer, severity]),
      [
        ['/behaviours/0/actions/0/config/resultKey', 'error'],
        ['/behaviours/0/onError/0/config/properties/0/fieldPath', 'error'],
      ],
    );
  });

  it('indexes pointer, escaped data and lookup dependencies in authored order', async () => {
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      componentDefinitions: [
        { name: 'source.code', component: { class: 'SimpleInputComponent' } },
        {
          name: 'title',
          component: { class: 'SimpleInputComponent' },
          expressions: [
            {
              name: 'event',
              config: { condition: '/source.code-layout::field.ui-attribute.changed', template: 'value' },
            },
            {
              name: 'data',
              config: {
                conditionKind: 'jsonata',
                condition: '$lookup(formData, "source.code") = "yes"',
                template: 'formData.`source.code`',
              },
            },
            {
              name: 'query',
              config: { conditionKind: 'jsonata_query', condition: '$count(**) > 1', template: 'true' },
            },
            { name: 'missing', config: { condition: '/other', target: 'component.unknown', template: 'true' } },
          ],
        },
      ],
    };
    const result = await editor.validate(brand, formName, configuration, 'en');
    assert.deepEqual(result.rules?.uses['/componentDefinitions/0'], [
      '/componentDefinitions/1/expressions/0',
      '/componentDefinitions/1/expressions/1',
    ]);
    assert.equal(result.rules?.unresolved, 1);
    assert.deepEqual(
      result.findings.filter((item) => item.code === 'rule-reference-missing').map((item) => item.pointer),
      ['/componentDefinitions/1/expressions/3/config/target', '/componentDefinitions/1/expressions/3/config/condition'],
    );
  });

  it('resolves expanded rule sources and reports a missing static builder source', async () => {
    const { editor } = fixture({
      inputs: [{ name: 'reusableAnswer', component: { class: 'SimpleInputComponent' } }],
    });
    const configuration = {
      ...draft(),
      componentDefinitions: [
        { name: 'customInputs', component: { class: 'ReusableComponent' }, overrides: { reusableFormName: 'inputs' } },
        {
          name: 'dependent',
          component: { class: 'SimpleInputComponent', config: { label: 'More details' } },
          expressions: [
            ...generatedRulePair('show-when', 'show-when-old-source', [
              { path: ['oldSource'], kind: 'string', comparison: 'is', answer: 'yes' },
            ]),
            {
              name: 'reads-expanded-answer',
              config: {
                target: 'layout.visible',
                conditionKind: 'jsonata',
                condition: '$lookup(formData, "reusableAnswer") = "yes"',
                template: 'true',
              },
            },
          ],
        },
      ],
    };
    const result = await editor.validate(brand, formName, configuration, 'en');
    const missing = result.findings.filter((finding) => finding.code === 'rule-reference-missing');
    assert.deepEqual(
      missing.map((finding) => finding.pointer),
      [
        '/componentDefinitions/1/expressions/0/config/condition',
        '/componentDefinitions/1/expressions/1/config/condition',
      ],
    );
    assert.match(missing[0].message, /Rule source or target is missing.*oldSource/);
    assert.equal(missing[0].brokenVisibility?.field, 'More details');
    assert.equal(result.rules?.unresolved, 0);
    assert.deepEqual(result.rules?.uses['/componentDefinitions/0'], ['/componentDefinitions/1/expressions/2']);
  });

  it('maps JSONata and query compilation failures to the rule, property and field and retains a previous snapshot', async () => {
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      componentDefinitions: [
        {
          ...required('title', 'submit'),
          expressions: [
            { name: 'pointer-default', config: { condition: '/title::field.value.changed', template: 'true' } },
            { name: 'query rule', config: { conditionKind: 'jsonata_query', condition: 'true', template: 'true' } },
            { name: 'data rule', config: { conditionKind: 'jsonata', condition: 'true', template: 'false' } },
          ],
        },
      ],
    };
    const prepare = () =>
      editor.prepareDraftPreview(brand, 'test', 'session', formName, configuration, 'edit', ['Admin'], undefined);
    const { token } = await prepare();
    const previous = editor.getDraftPreview(brand.id, 'test', 'session', token);
    assert.equal(
      previous.templates.some((item) => item.key.at(-1) === 'condition' && item.key.at(-3) === '0'),
      false,
    );
    const rules = configuration.componentDefinitions[0].expressions;
    rules[1].config.condition = '$contains(';
    rules[2].config.template = '  ';
    const findings = (await editor.validate(brand, formName, configuration, 'en')).findings.filter(
      (item) => item.code === 'rule-cannot-compile',
    );
    assert.deepEqual(
      findings.map((item) => item.pointer),
      [
        '/componentDefinitions/0/expressions/1/config/condition',
        '/componentDefinitions/0/expressions/2/config/template',
      ],
    );
    assert.match(findings[0].message, /query rule.*Project title.*condition/);
    assert.match(findings[1].message, /data rule.*Project title.*template/);
    await assert.rejects(
      prepare,
      (error: unknown) =>
        error instanceof FormConfigEditorError &&
        error.status === 422 &&
        error.findings.some((item) => item.pointer === findings[0].pointer),
    );
    assert.equal(editor.getDraftPreview(brand.id, 'test', 'session', token), previous);
  });

  it('maps reusable-rule compile failures to the authored instance after projection prunes earlier fields', async () => {
    const { editor } = fixture({
      custom: [
        {
          name: 'child',
          component: { class: 'SimpleInputComponent', config: { label: 'Reusable input' } },
          expressions: [
            { name: 'inherited rule', config: { conditionKind: 'jsonata_query', condition: '(', template: 'true' } },
          ],
        },
      ],
    });
    const configuration = {
      ...draft(),
      componentDefinitions: [
        { ...required('title', 'submit'), constraints: { allowModes: ['view'] } },
        { name: 'shared', component: { class: 'ReusableComponent' }, overrides: { reusableFormName: 'custom' } },
      ],
    };
    const check = await editor.validate(brand, formName, configuration, 'en');
    assert(
      check.findings.some((item) => item.code === 'rule-cannot-compile' && item.pointer === '/componentDefinitions/1'),
    );
    await assert.rejects(
      () => editor.prepareDraftPreview(brand, 'test', 'session', formName, configuration, 'edit', ['Admin'], undefined),
      (error: unknown) =>
        error instanceof FormConfigEditorError &&
        error.status === 422 &&
        error.findings.some(
          (item) =>
            item.code === 'rule-cannot-compile' &&
            item.pointer === '/componentDefinitions/1' &&
            /inherited rule.*child.*condition/.test(item.message),
        ),
    );
  });

  it('persists an authored rule slot with false, unknown keys and adjacent rules intact', async () => {
    const { editor } = fixture();
    const rule = {
      note: 'legacy',
      name: 'middle',
      config: { extra: { enabled: false }, template: '"quoted"', runOnFormReady: false },
    };
    const rules = [
      { name: 'first', config: { template: 'true' } },
      rule,
      { name: 'last', config: { template: 'false' } },
    ];
    const configuration = {
      ...draft(),
      componentDefinitions: [{ ...required('title', 'submit'), expressions: rules }],
    };
    const { revision } = await editor.get(brand, formName, 'en');
    const saved = await editor.save(brand, formName, revision, configuration, 'en');
    assert.deepEqual((saved.configuration as FormConfigFrame).componentDefinitions?.[0].expressions, rules);
    assert.equal(
      JSON.stringify((saved.configuration as FormConfigFrame).componentDefinitions?.[0].expressions),
      JSON.stringify(rules),
    );
  });

  it('provides metadata and outline config keys for every registered catalogue component', async () => {
    const { editor } = fixture();
    const { components, modelConfigKeys } = await editor.list(brand);
    for (const component of components) {
      assert.notEqual(component.category, 'Other', component.componentClass);
      assert(component.description.trim(), component.componentClass);
      assert(component.configKeys.includes('onItemSelect'), component.componentClass);
    }
    assert.equal(
      components.find((item) => item.componentClass === 'WorkspaceSelectorComponent')?.displayName,
      'Workspace',
    );
    assert.deepEqual(
      components.map((item) => [item.category, item.displayName]),
      components
        .map((item) => [item.category, item.displayName])
        .sort(
          ([category, name], [otherCategory, otherName]) =>
            category.localeCompare(otherCategory) || name.localeCompare(otherName),
        ),
    );
    const keys = (name: string) => components.find((item) => item.componentClass === name)?.configKeys ?? [];
    for (const choice of ['DropdownInput', 'RadioInput', 'CheckboxInput', 'CheckboxTree']) {
      for (const key of ['vocabRef', 'inlineVocab', 'historicalVocabMode'])
        assert(keys(choice + 'Component').includes(key));
    }
    for (const choice of ['DropdownInput', 'RadioInput', 'CheckboxInput'])
      assert(keys(choice + 'Component').includes('options'));
    assert(!keys('CheckboxTreeComponent').includes('options'));
    assert(keys('CheckboxTreeComponent').includes('treeData'));
    for (const text of ['SimpleInput', 'TextArea', 'RichTextEditor', 'DateInput'])
      assert(keys(text + 'Component').includes('placeholder'));
    assert(keys('DateInputComponent').includes('dateFormat'));
    assert(keys('ValidationSummaryComponent').includes('includeTabLabel'));
    assert(modelConfigKeys.DateInputModel.includes('dateOnly'));
    assert(!modelConfigKeys.SimpleInputModel.includes('dateOnly'));
  });

  it('compiles and prepares Edit and View Preview for every palette recipe', async () => {
    const { editor } = fixture();
    const catalog = (await editor.list(brand)).components;
    const entries = catalog.filter((item) => item.palette);
    assert.equal(entries.length, 16);
    for (const item of entries) {
      const label = item.palette!.name;
      const definition = createFormDefinition(catalog, item, 'specimen', label, '<b>Plain instructions</b>');
      let specimen = definition;
      if (item.palette!.slots.includes('tabs') || item.palette!.slots.includes('panels')) {
        const slot = item.palette!.slots.includes('tabs') ? 'tabs' : 'panels';
        const parent = entries.find((entry) => entry.palette!.child === item.componentClass)!;
        specimen = createFormDefinition(catalog, parent, 'parent', 'Parent');
        specimen.component.config[slot] = [definition];
      }
      const configuration = { ...draft(), componentDefinitions: [...draft().componentDefinitions, specimen] };
      const lint = await editor.validate(brand, formName, configuration, 'en');
      assert.deepEqual(
        lint.findings.filter((finding) => finding.severity === 'error'),
        [],
        item.componentClass,
      );
      for (const mode of ['edit', 'view'] as const) {
        const { token } = await editor.prepareDraftPreview(
          brand,
          'rdmp',
          'palette',
          formName,
          configuration,
          mode,
          ['Admin'],
          {},
        );
        const snapshot = editor.getDraftPreview(brand.id, 'rdmp', 'palette', token);
        assert.equal(
          snapshot.configuration.componentDefinitions.length,
          item.palette!.editOnly && mode === 'view' ? 1 : 2,
          label,
        );
        if (specimen !== definition) {
          const projected = snapshot.configuration.componentDefinitions[1].component.config as Record<string, unknown>;
          const panels = (projected.tabs ?? projected.panels) as Array<{ name: string }>;
          assert.equal(panels[0]?.name, definition.name, label + ' in ' + mode);
        }
      }
    }
  });

  it('preflights effective bindings through reusable expansion and ignores unrelated legacy collisions', async () => {
    const field = (name: string) => ({ name, component: { class: 'SimpleInputComponent' as const } });
    const { editor } = fixture({ shared: [field('funding')] });
    const reusable = {
      name: 'shared',
      component: { class: 'ReusableComponent', config: { componentDefinitions: [] } },
      overrides: { reusableFormName: 'shared' },
    };
    const configuration = { ...draft(), componentDefinitions: [field('legacy'), field('legacy'), reusable] };
    const insert = (name: string) =>
      editor.validate(brand, formName, configuration, 'en', {
        candidate: { ...configuration, componentDefinitions: [...configuration.componentDefinitions, field(name)] },
        affected: [{ after: '/componentDefinitions/3' }],
      });
    assert.deepEqual((await insert('separate')).findings, []);
    assert.deepEqual(
      (await insert('funding')).findings.map((item) => item.code),
      ['arrangement-answer-collision'],
    );

    const source = { ...draft(), componentDefinitions: [field('title')] };
    const changesPath = await editor.validate(brand, formName, source, 'en', {
      candidate: {
        ...source,
        componentDefinitions: [
          {
            name: 'group',
            component: { class: 'GroupComponent', config: { componentDefinitions: [field('title')] } },
          },
        ],
      },
      affected: [
        { before: '/componentDefinitions/0', after: '/componentDefinitions/0/component/config/componentDefinitions/0' },
      ],
    });
    assert.deepEqual(
      changesPath.findings.map((item) => item.code),
      ['arrangement-answer-path'],
    );
    await assert.rejects(
      () =>
        editor.validate(brand, formName, source, 'en', {
          candidate: source,
          affected: [{ after: '/configuration' }],
        }),
      { status: 400 },
    );
  });

  it('classifies only independently locked calculations without a previous stored answer', async () => {
    const { editor } = fixture();
    const calculated = (name: string, condition?: string) => ({
      name,
      component: { class: 'SimpleInputComponent', config: { label: name, readonly: true, disabled: true } },
      expressions: [
        {
          name: 'calculate',
          config: {
            target: 'model.value',
            template: '$string(formData.title)',
            ...(condition ? { condition, conditionKind: 'jsonata' } : {}),
          },
        },
      ],
    });
    const configuration = {
      ...draft(),
      componentDefinitions: [
        calculated('calculated'),
        calculated('title'),
        calculated('suggestion', 'formData.show'),
        { name: 'plain', component: { class: 'SimpleInputComponent' } },
        { name: 'guide', component: { class: 'ContentComponent', config: { content: 'Guide' } } },
      ],
    };
    const result = await editor.validate(brand, formName, configuration, 'en');
    assert.deepEqual(result.answerKinds, {
      '/componentDefinitions/0': 'calculated',
      '/componentDefinitions/1': 'stored',
      '/componentDefinitions/2': 'stored',
      '/componentDefinitions/3': 'stored',
    });
    assert.deepEqual(
      result.findings.filter((issue) => issue.code === 'disabled-stored-answer').map((issue) => issue.owner),
      ['/componentDefinitions/1', '/componentDefinitions/2'],
    );
  });

  it('repairs static flags and all conditional writers together without changing conditions or timing', async () => {
    const { editor } = fixture();
    const owner = '/componentDefinitions/1';
    const disable = (name: string, template: string) => ({
      name,
      config: {
        target: 'field.disabled',
        condition: '/source::field.value.changed',
        runOnFormReady: false,
        template,
      },
    });
    const installed = draft();
    const other = {
      name: 'other',
      component: { class: 'SimpleInputComponent', config: { readonly: true, disabled: true } },
      layout: { class: 'DefaultLayout', config: { disabled: true, label: 'Other source' } },
      model: { class: 'SimpleInputModel', config: { disabled: true } },
      expressions: [disable('disable', 'true'), disable('release', '"false"')],
    };
    const configuration = { ...installed, componentDefinitions: [...installed.componentDefinitions, other] };
    const result = await editor.validate(brand, formName, configuration, 'en');
    const issues = result.findings.filter((issue) => issue.code === 'disabled-stored-answer');
    assert.deepEqual(
      issues.map((issue) => issue.pointer),
      [
        owner + '/component/config/disabled',
        owner + '/layout/config/disabled',
        owner + '/model/config/disabled',
        owner + '/expressions/0/config/target',
      ],
    );
    const repair = issues[0].repair!;
    assert.equal(repair.owner, owner);
    assert(issues.every((item) => item.message.startsWith('Other source:')));
    assert.deepEqual(
      repair.changes.map(({ pointer, after }) => [pointer, after]),
      [
        [owner + '/component/config/disabled', undefined],
        [owner + '/layout/config/disabled', undefined],
        [owner + '/model/config/disabled', undefined],
        [owner + '/expressions/0/config/target', 'field.readonly'],
        [owner + '/expressions/0/config/initialReadonly', true],
        [owner + '/expressions/1/config/target', 'field.readonly'],
      ],
    );
    const candidate = applyAnswerRepair(configuration, repair);
    const changed = candidate.componentDefinitions[1] as typeof other;
    assert.equal(changed.component.config.readonly, true);
    assert.equal(changed.expressions[0].config.condition, other.expressions[0].config.condition);
    assert.equal(changed.expressions[0].config.runOnFormReady, false);
    assert.equal(
      (await editor.validate(brand, formName, candidate, 'en')).findings.some(
        (issue) => issue.code === 'disabled-stored-answer',
      ),
      false,
    );
  });

  it('identifies inherited flags at reusable instances and reports the reach of a disabled ancestor', async () => {
    const { editor } = fixture({
      shared: [
        {
          name: 'sources',
          model: { class: 'GroupModel', config: { disabled: true } },
          component: {
            class: 'GroupComponent',
            config: {
              componentDefinitions: [
                {
                  name: 'source',
                  component: { class: 'SimpleInputComponent', config: { label: 'Other source' } },
                },
              ],
            },
          },
        },
      ],
    });
    const configuration = {
      ...draft(),
      componentDefinitions: [
        { name: 'shared', component: { class: 'ReusableComponent' }, overrides: { reusableFormName: 'shared' } },
      ],
    };
    const { findings } = await editor.validate(brand, formName, configuration, 'en');
    const warning = findings.find((item) => item.code === 'disabled-stored-answer');
    assert(warning);
    assert.equal(warning.pointer, '/componentDefinitions/0');
    assert.match(warning.message, /sources.*protects answers inside/);
    assert.equal(warning.fix, 'make-read-only');
    const repaired = applyAnswerRepair(configuration, warning.repair!);
    const checked = await editor.validate(brand, formName, repaired, 'en');
    assert(
      !checked.findings.some((item) => item.severity === 'error' || item.code === 'disabled-stored-answer'),
      JSON.stringify(checked.findings),
    );
  });

  it('links resolvable behaviour disable actions and marks dynamic instructions for review', async () => {
    const { editor } = fixture();
    const source = draft();
    source.componentDefinitions.push({ name: 'second', component: { class: 'SimpleInputComponent' } });
    const configuration = {
      ...source,
      behaviours: [
        {
          name: 'update',
          actions: [
            { type: 'setUIProperty', config: { fieldPath: '/title', target: 'model.disabled', value: true } },
            { type: 'setUIProperty', config: { fieldPath: '/title', target: 'model.disabled', value: false } },
            { type: 'runTemplate', config: { applyResults: true, template: 'formData.actions' } },
            {
              type: 'runTemplate',
              config: {
                applyResults: true,
                template: '{"fieldPath": "/second", "target": "model.disabled", "value": formData.locked}',
              },
            },
          ],
        },
      ],
    };
    const { findings } = await editor.validate(brand, formName, configuration, 'en');
    const warning = findings.find((item) => item.code === 'behaviour-disabled-stored-answer');
    assert.equal(warning?.pointer, '/behaviours/0/actions/0/config/target');
    assert.equal(warning?.repair?.owner, '/componentDefinitions/0');
    assert.deepEqual(warning?.repair?.changes, [
      { pointer: '/behaviours/0/actions/0/config/target', before: 'model.disabled', after: 'field.readonly' },
    ]);
    assert(
      findings.some(
        (item) => item.pointer === '/behaviours/0/actions/2/config/template' && item.code === 'review-disabled-target',
      ),
    );
    assert(
      findings.some(
        (item) =>
          item.pointer === '/behaviours/0/actions/3/config/template' &&
          item.code === 'disabled-stored-answer' &&
          item.owner === '/componentDefinitions/1',
      ),
    );
  });

  it('blocks an enforced Submit operation for each missing member of the submission group', async () => {
    const { editor } = fixture();
    const fields = ['submission_title', 'submission_reason', 'submission_contact'];
    const configuration = {
      ...draft(),
      validationGroups: { submission: { initialMembership: 'none', description: 'Required to submit' } },
      validationOperations: { submit: { enabledValidationGroups: ['submission'] } },
      componentDefinitions: fields.map((name) => {
        const definition = required(name, 'submission');
        return {
          ...definition,
          model: { ...definition.model, config: { validators: [...definition.model.config.validators] } },
        };
      }),
    };
    const test = () =>
      editor.test(
        brand,
        formName,
        {
          configuration,
          metadata: {},
          operation: 'submit',
          recordType: 'dataset',
          role: 'Researcher',
        },
        'en',
      );
    const all = await test();
    assert.equal(all.mode, 'enforce');
    assert.equal(all.shouldBlock, true);
    assert.deepEqual(all.blockingErrors.map((error) => error.field).sort(), [...fields].sort());

    configuration.componentDefinitions[1] = {
      ...configuration.componentDefinitions[1],
      model: { class: 'SimpleInputModel', config: { validators: [] } },
    };
    const reduced = await test();
    assert.equal(reduced.shouldBlock, true);
    assert.deepEqual(reduced.blockingErrors.map((error) => error.field).sort(), [fields[0], fields[2]].sort());
  });

  it('rejects explicit none membership while allowing a no-blocking operation', async () => {
    const { editor, physical } = fixture();
    const value = {
      ...draft(),
      componentDefinitions: [required('title', 'none')],
      validationOperations: { saveDraft: { enabledValidationGroups: ['none'] } },
    };
    const { findings } = await editor.validate(brand, formName, value, 'en');
    assert.deepEqual(
      findings.filter((item) => item.code === 'validator-none-membership'),
      [
        {
          severity: 'error',
          code: 'validator-none-membership',
          pointer: '/componentDefinitions/0/model/config/validators/0/groups/include/0',
          message:
            'Remove “none” from this validator’s included groups. The reserved “none” group is for running without blocking validators.',
        },
      ],
    );
    assert(!findings.some((item) => item.pointer.startsWith('/validationOperations')));
    physical.configuration = value;
    const legacy = await editor.get(brand, formName, 'en');
    assert.deepEqual(legacy.findings, findings);
  });

  it('lints misplaced components in the same slots used by the picker', async () => {
    const { editor } = fixture();
    const tabPanel = {
      name: 'panel',
      component: { class: 'TabContentComponent', config: { componentDefinitions: [] } },
    };
    const text = { name: 'text', component: { class: 'SimpleInputComponent' } };
    const value = {
      ...draft(),
      componentDefinitions: [
        tabPanel,
        { name: 'tabs', component: { class: 'TabComponent', config: { tabs: [text, tabPanel] } } },
        { name: 'accordion', component: { class: 'AccordionComponent', config: { panels: [tabPanel] } } },
        { name: 'repeat', component: { class: 'RepeatableComponent', config: { elementTemplate: tabPanel } } },
      ],
    };
    const { findings } = await editor.validate(brand, formName, value, 'en');
    assert.deepEqual(
      findings.filter((item) => item.code === 'invalid-component-slot').map((item) => [item.pointer, item.severity]),
      [
        ['/componentDefinitions/0/component/class', 'error'],
        ['/componentDefinitions/1/component/config/tabs/0/component/class', 'error'],
        ['/componentDefinitions/2/component/config/panels/0/component/class', 'error'],
        ['/componentDefinitions/3/component/config/elementTemplate/component/class', 'error'],
      ],
    );
  });

  it('deduplicates synced translation warnings per field and checks translated properties', async () => {
    const { editor } = fixture();
    const tab = {
      name: 'tabs',
      component: {
        class: 'TabComponent',
        config: {
          tabs: [
            {
              name: 'panel',
              component: { class: 'TabContentComponent', config: { label: '@unknown', componentDefinitions: [] } },
              layout: { class: 'TabContentLayout', config: { label: '@unknown', buttonLabel: '@unknown' } },
            },
          ],
        },
      },
    };
    const dropdown = {
      name: 'choice',
      component: {
        class: 'DropdownInputComponent',
        config: {
          label: '@unknown',
          options: [{ label: '@unknown-option', value: '@stored-value' }],
        },
      },
      layout: { class: 'DefaultLayout', config: { label: '@distinct' } },
      model: {
        class: 'DropdownInputModel',
        config: {
          defaultValue: '@stored-default',
          validators: [{ class: 'required', message: '@unknown-message' }],
        },
      },
    };
    const content = {
      name: 'help',
      component: {
        class: 'ContentComponent',
        config: {
          contentIsTranslationCode: true,
          content: 'unknown-content',
        },
      },
    };
    const value = { ...draft(), componentDefinitions: [tab, dropdown, content] };
    const { findings } = await editor.validate(brand, formName, value, 'en');
    assert.deepEqual(
      findings
        .filter((item) => item.code === 'unknown-translation')
        .map((item) => item.pointer)
        .sort(),
      [
        '/componentDefinitions/0/component/config/tabs/0/layout/config/label',
        '/componentDefinitions/1/component/config/label',
        '/componentDefinitions/1/component/config/options/0/label',
        '/componentDefinitions/1/layout/config/label',
        '/componentDefinitions/1/model/config/validators/0/message',
        '/componentDefinitions/2/component/config/content',
      ],
    );
  });

  it('lints model compatibility, sibling overlap, field names, roles, translations and valid target choices', async () => {
    const { editor } = fixture();
    const simple = { class: 'SimpleInputComponent' };
    const value = {
      ...draft(),
      componentDefinitions: [
        { name: 'same', component: simple, constraints: { allowModes: ['view'] } },
        { name: 'same', component: simple, constraints: { allowModes: ['edit'] } },
        { name: 'same', component: simple },
        { name: 'dc:identifier', component: simple },
        { name: 'bad name', component: simple },
        { name: 'stateless', component: { class: 'ContentComponent' }, model: { class: 'SimpleInputModel' } },
        { name: 'mismatch', component: simple, model: { class: 'TextAreaModel' } },
        {
          name: 'access',
          component: { ...simple, config: { label: '@unregistered-label', tooltip: '@literal-key' } },
          constraints: { authorization: { allowRoles: ['Researcher', 'MissingAllow'], denyRoles: ['MissingDeny'] } },
        },
        { name: 'action', component: { class: 'SaveButtonComponent', config: { targetStep: 'missing' } } },
        {
          name: 'repeated',
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: { name: '', component: simple },
            },
          },
        },
      ],
      validationOperations: { submit: { enabledValidationGroups: ['all'], roles: ['MissingOperation'] } },
    };
    const { findings, translations } = await editor.validate(brand, formName, value, 'en');
    const pointers = (code: string) =>
      findings.filter((finding) => finding.code === code).map((finding) => finding.pointer);
    assert.deepEqual(pointers('duplicate-field-name'), ['/componentDefinitions/2/name']);
    assert.deepEqual(pointers('invalid-field-name'), ['/componentDefinitions/4/name']);
    assert.deepEqual(pointers('stateless-component-model'), ['/componentDefinitions/5/model']);
    assert.deepEqual(pointers('incompatible-model'), ['/componentDefinitions/6/model/class']);
    assert.deepEqual(pointers('unknown-role'), [
      '/componentDefinitions/7/constraints/authorization/allowRoles/1',
      '/componentDefinitions/7/constraints/authorization/denyRoles/0',
      '/validationOperations/submit/roles/0',
    ]);
    assert.deepEqual(pointers('unknown-translation'), ['/componentDefinitions/7/component/config/label']);
    assert.equal(findings.find((finding) => finding.code === 'unknown-translation')?.severity, 'warning');
    assert.equal(translations['@literal-key'], 'literal-key');
    assert.match(findings.find((finding) => finding.code === 'missing-target-step')?.message ?? '', /draft, review/);
  });

  it('lints typed field and nested validator settings and rejects validators on stateless components', async () => {
    const { editor } = fixture();
    const value = {
      ...draft(),
      componentDefinitions: [
        {
          name: 'title',
          component: { class: 'SimpleInputComponent' },
          model: {
            class: 'SimpleInputModel',
            config: {
              validators: [
                { class: 'min' },
                { class: 'maxLength', config: { maxLength: -1 } },
                { class: 'minLength', config: { minLength: 2.5 } },
                { class: 'required', config: { required: 'false', anyOfFields: [1] } },
                { class: 'pattern', config: { pattern: '[' } },
                { class: 'any-of', config: { validators: [{ class: 'max', config: { max: '7' } }, null] } },
              ],
            },
          },
        },
        {
          name: 'display',
          component: { class: 'ContentComponent' },
          model: { class: 'SimpleInputModel', config: { validators: [{ class: 'required' }] } },
        },
      ],
    };
    const { findings } = await editor.validate(brand, formName, value, 'en');
    const at = '/componentDefinitions/0/model/config/validators';
    const pointers = findings
      .filter((issue) => issue.code === 'invalid-validator-parameter')
      .map((issue) => issue.pointer);
    assert.deepEqual(
      pointers,
      [
        '/0/config/min',
        '/1/config/maxLength',
        '/2/config/minLength',
        '/3/config/required',
        '/3/config/anyOfFields',
        '/4/config/pattern',
        '/5/config/validators/1',
        '/5/config/validators/0/config/max',
      ].map((path) => at + path),
    );
    assert(
      findings.some(
        (issue) =>
          issue.code === 'stateless-component-validators' &&
          issue.pointer === '/componentDefinitions/1/model/config/validators',
      ),
    );
  });

  it('lints duplicate fixed values and empty labels, including nested tree options', async () => {
    const { editor } = fixture();
    const value = {
      ...draft(),
      componentDefinitions: [
        {
          name: 'source',
          component: {
            class: 'DropdownInputComponent',
            config: {
              options: [
                { label: '@field-title', value: 'university' },
                { label: ' ', value: ' university ' },
              ],
            },
          },
        },
        {
          name: 'subjects',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              treeData: [
                {
                  id: 'root',
                  value: 'subject',
                  label: 'Root',
                  children: [{ id: 'child', value: 'subject', label: '' }],
                },
              ],
            },
          },
        },
        {
          name: 'vocab',
          component: {
            class: 'RadioInputComponent',
            config: {
              vocabRef: 'choices',
              options: [
                { label: '', value: 'ignored' },
                { label: '', value: 'ignored' },
              ],
            },
          },
        },
      ],
    };
    const { findings, translations } = await editor.validate(brand, formName, value, 'en');
    assert.deepEqual(
      findings.filter((issue) => issue.code === 'empty-option-label').map((issue) => [issue.pointer, issue.severity]),
      [
        ['/componentDefinitions/0/component/config/options/1/label', 'error'],
        ['/componentDefinitions/1/component/config/treeData/0/children/0/label', 'error'],
      ],
    );
    assert.deepEqual(
      findings.filter((issue) => issue.code === 'duplicate-option-value').map((issue) => issue.pointer),
      [
        '/componentDefinitions/0/component/config/options/0/value',
        '/componentDefinitions/0/component/config/options/1/value',
        '/componentDefinitions/1/component/config/treeData/0/value',
        '/componentDefinitions/1/component/config/treeData/0/children/0/value',
      ],
    );
    assert.equal(translations['@field-title'], 'Project title');
  });

  it('identifies foreign default messages, friendly parameter names and nested async or invalid expression rules', async () => {
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      componentDefinitions: [
        {
          name: 'title',
          component: { class: 'SimpleInputComponent' },
          model: {
            class: 'SimpleInputModel',
            config: {
              validators: [
                { class: 'maxLength', message: '@validator-error-required', config: { maxLength: -1 } },
                { class: 'maxLength', message: 'Keep it short.', config: { maxLength: 30 } },
                { class: 'jsonata-expression', config: { expression: '$$$ invalid jsonata (((' } },
                { class: 'jsonata-expression', config: { expression: '$ = 12' } },
                {
                  class: 'any-of',
                  config: {
                    validators: [
                      { class: 'jsonata-expression', config: { expression: '$ = 12' } },
                      {
                        class: 'any-of',
                        config: { validators: [{ class: 'required', message: '@validator-error-min' }] },
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      ],
    };
    const { findings } = await editor.validate(brand, formName, configuration, 'en');
    const at = '/componentDefinitions/0/model/config/validators';
    const result = (code: string) => findings.filter((item) => item.code === code);
    assert.deepEqual(
      result('mismatched-validator-message').map((issue) => [issue.pointer, issue.severity]),
      [
        [at + '/0/message', 'warning'],
        [at + '/4/config/validators/1/config/validators/0/message', 'warning'],
      ],
    );
    assert.match(result('mismatched-validator-message')[0].message, /Required value.*Maximum length/);
    assert.deepEqual(
      result('invalid-nested-validator').map((issue) => issue.pointer),
      [at + '/4/config/validators/0'],
    );
    assert.deepEqual(
      result('invalid-validator-parameter').map((issue) => issue.pointer),
      [at + '/0/config/maxLength', at + '/2/config/expression'],
    );
    assert.match(result('invalid-validator-parameter')[0].message, /Maximum length/);
  });

  it('warns about incomplete fixed choices and incompatible yes/no configurations', async () => {
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      componentDefinitions: [
        {
          name: 'source',
          component: {
            class: 'DropdownInputComponent',
            config: {
              placeholder: 'Select a source',
              options: [{ label: 'University', value: ' ' }],
            },
          },
        },
        {
          name: 'confirmed',
          component: {
            class: 'CheckboxInputComponent',
            config: {
              booleanMode: true,
              options: [
                { label: 'First', value: 'one' },
                { label: 'Second', value: 'two' },
              ],
            },
          },
        },
        {
          name: 'selected',
          component: {
            class: 'CheckboxInputComponent',
            config: {
              booleanMode: true,
              vocabRef: 'choices',
            },
          },
        },
        {
          name: 'approved',
          component: {
            class: 'CheckboxInputComponent',
            config: {
              booleanMode: true,
              options: [{ label: 'Approved', value: 'yes' }],
            },
          },
        },
      ],
    };
    const { findings } = await editor.validate(brand, formName, configuration, 'en');
    assert.deepEqual(
      findings.filter((issue) => issue.code === 'checkbox-boolean-mode-conflict').map((issue) => issue.pointer),
      ['/componentDefinitions/1/component/config/booleanMode', '/componentDefinitions/2/component/config/booleanMode'],
    );
    assert(
      findings.some(
        (issue) =>
          issue.code === 'empty-option-value' &&
          issue.severity === 'warning' &&
          issue.pointer === '/componentDefinitions/0/component/config/options/0/value',
      ),
    );
  });

  it('warns about incompatible field and nested rules while preserving legacy rules for repair', async () => {
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      componentDefinitions: [
        {
          name: 'conditional',
          component: { class: 'SimpleInputComponent', config: { visible: false } },
          model: {
            class: 'SimpleInputModel',
            config: {
              validators: [
                { class: 'required' },
                { class: 'requiredTrue' },
                {
                  class: 'any-of',
                  config: { validators: [{ class: 'aggregateMaxLength', config: { maxLength: 5 } }] },
                },
              ],
            },
          },
        },
        {
          name: 'checked',
          component: {
            class: 'CheckboxInputComponent',
            config: { booleanMode: true, options: [{ label: 'Checked' }] },
          },
          model: { class: 'CheckboxInputModel', config: { validators: [{ class: 'requiredTrue' }] } },
        },
      ],
    };
    const { findings } = await editor.validate(brand, formName, configuration, 'en');
    const at = '/componentDefinitions/0/model/config/validators';
    assert.deepEqual(
      findings
        .filter((issue) => issue.code !== 'browser-state-validator')
        .map((issue) => [issue.code, issue.severity, issue.pointer]),
      [
        ['incompatible-validator', 'warning', at + '/1'],
        ['incompatible-validator', 'warning', at + '/2/config/validators/0'],
      ],
    );
    assert(findings.some((issue) => issue.code === 'browser-state-validator' && issue.pointer === at + '/0'));
  });

  it('keeps unselected dropdowns blank in the simulator and preserves selected answers', async () => {
    const { editor } = fixture();
    const options = [
      { label: 'First', value: 'first', disabled: true },
      { label: 'Second', value: 'second' },
    ];
    const dropdown = { class: 'DropdownInputComponent', config: { options } };
    const configuration = {
      ...draft(),
      componentDefinitions: [
        {
          name: 'source',
          component: dropdown,
          model: {
            class: 'DropdownInputModel',
            config: { validators: [{ class: 'required', groups: { include: ['submit'] } }] },
          },
        },
        {
          name: 'group',
          component: {
            class: 'GroupComponent',
            config: {
              componentDefinitions: [
                { name: 'source', component: dropdown },
                { name: 'prompt', component: { ...dropdown, config: { options, placeholder: 'Choose' } } },
              ],
            },
          },
        },
        {
          name: 'rows',
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: { name: null, component: dropdown },
            },
          },
        },
        {
          name: 'radio',
          component: { class: 'RadioInputComponent', config: { options } },
        },
      ],
    };
    const metadata = { rows: [null, 'retired'] };
    assert.deepEqual(metadata, { rows: [null, 'retired'] });
    const result = await editor.test(
      brand,
      formName,
      {
        configuration,
        metadata,
        operation: 'submit',
        recordType: 'dataset',
        role: 'Researcher',
      },
      'en',
    );
    assert.deepEqual(
      result.blockingErrors.map((error) => error.field),
      ['source'],
    );
    const test = (current: unknown, choice: typeof dropdown) =>
      editor.test(
        brand,
        formName,
        {
          configuration: {
            ...configuration,
            componentDefinitions: [{ ...configuration.componentDefinitions[0], component: choice }],
          },
          metadata: current === undefined ? {} : { source: current },
          operation: 'submit',
          recordType: 'dataset',
          role: 'Researcher',
        },
        'en',
      );
    const noneEnabled = { ...dropdown, config: { options: options.slice(0, 1) } };
    const blank = (await test(undefined, noneEnabled)).blockingErrors[0];
    assert.equal(blank?.class, 'required');
    assert.equal(blank.reason, undefined);
    assert.deepEqual((await test('second', dropdown)).blockingErrors, []);
    const retired = (await test('first', dropdown)).blockingErrors[0];
    assert.equal(retired?.class, 'required');
    assert.equal(retired.message, 'This answer is retired. Choose an available option.');
    assert.equal(retired.reason, 'retired-choice');
    const impossible = {
      ...configuration,
      componentDefinitions: [{ ...configuration.componentDefinitions[0], component: noneEnabled }],
    };
    const check = await editor.validate(brand, formName, impossible, 'en');
    assert(
      check.findings.some(
        (finding) =>
          finding.code === 'required-choice-without-choices' &&
          finding.severity === 'error' &&
          finding.pointer.endsWith('/options'),
      ),
    );
    const dynamicChoices = {
      ...impossible,
      componentDefinitions: [
        {
          ...impossible.componentDefinitions[0],
          component: { ...dropdown, config: { options: [] } },
          expressions: [{ name: 'choices', config: { target: 'component.options', template: '[]' } }],
        },
      ],
    };
    assert(
      !(await editor.validate(brand, formName, dynamicChoices, 'en')).findings.some(
        (finding) => finding.code === 'required-choice-without-choices',
      ),
    );
    const historical = {
      ...configuration,
      componentDefinitions: [
        {
          ...configuration.componentDefinitions[0],
          component: {
            class: 'DropdownInputComponent',
            config: { vocabRef: 'historical', inlineVocab: true, historicalVocabMode: 'disable' },
          },
        },
      ],
    };
    const historicalResult = await editor.test(
      brand,
      formName,
      {
        configuration: historical,
        metadata: { source: 'retired' },
        operation: 'submit',
        recordType: 'dataset',
        role: 'Researcher',
      },
      'en',
    );
    assert.equal(historicalResult.blockingErrors[0]?.class, 'required');
  });

  it('lints checkbox tree codes using notation', async () => {
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      componentDefinitions: [
        {
          name: 'partners',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              treeData: [
                { id: 'one', value: 'one', label: 'First', notation: 'shared' },
                { id: 'two', value: 'two', label: 'Second', notation: 'shared' },
              ],
            },
          },
        },
      ],
    };
    const lint = await editor.validate(brand, formName, configuration, 'en');
    assert.equal(lint.findings.filter((issue) => issue.code === 'duplicate-option-value').length, 2);
  });

  it('warns that browser state does not exempt a field from server validation', async () => {
    const { editor } = fixture();
    const expression = (target: string, template: string) => ({
      name: target,
      config: {
        template,
        target,
        conditionKind: 'jsonpointer',
        condition: '/main/storage/materials::field.value.changed',
        runOnFormReady: true,
      },
    });
    const configuration = {
      ...draft(),
      componentDefinitions: [
        {
          name: 'main',
          component: {
            class: 'TabComponent',
            config: {
              tabs: [
                {
                  name: 'storage',
                  component: {
                    class: 'TabContentComponent',
                    config: {
                      componentDefinitions: [
                        {
                          name: 'materials',
                          component: {
                            class: 'CheckboxInputComponent',
                            config: {
                              options: [{ value: 'other', label: 'Other' }],
                            },
                          },
                        },
                        {
                          ...required('details', 'submit'),
                          component: { class: 'SimpleInputComponent', config: { visible: false, disabled: true } },
                          expressions: [
                            expression('field.visible', '"other" in value'),
                            expression('field.disabled', '$not("other" in value)'),
                          ],
                        },
                      ],
                    },
                  },
                },
              ],
            },
          },
        },
      ],
    };
    const lint = await editor.validate(brand, formName, configuration, 'en');
    assert(lint.findings.some((issue) => issue.code === 'browser-state-validator'));
    const simulate = (metadata: Record<string, unknown>) =>
      editor.test(
        brand,
        formName,
        {
          configuration,
          metadata,
          operation: 'submit',
          recordType: 'dataset',
          role: 'Researcher',
        },
        'en',
      );
    assert.equal((await simulate({})).blockingErrors[0]?.field, 'details');
    assert.deepEqual((await simulate({ materials: ['other'], details: 'Samples' })).blockingErrors, []);
  });

  it('requires two distinct resolvable fields in Different values and validates nested child paths', async () => {
    const { editor } = fixture();
    const validator = { class: 'different-values', config: { controlNames: ['first'] } };
    const configuration = {
      ...draft(),
      componentDefinitions: [
        {
          name: 'group',
          model: { class: 'GroupModel', config: { validators: [validator] } },
          component: {
            class: 'GroupComponent',
            config: {
              componentDefinitions: [
                { name: 'first', component: { class: 'SimpleInputComponent' } },
                {
                  name: 'nested',
                  component: {
                    class: 'GroupComponent',
                    config: {
                      componentDefinitions: [{ name: 'second', component: { class: 'SimpleInputComponent' } }],
                    },
                  },
                },
              ],
            },
          },
        },
      ],
    };
    for (const controlNames of [['first'], ['first', 'first'], ['first', 'missing']]) {
      validator.config.controlNames = controlNames;
      const { findings } = await editor.validate(brand, formName, configuration, 'en');
      assert(findings.some((issue) => issue.severity === 'error' && issue.pointer.endsWith('/config/controlNames')));
    }
    validator.config.controlNames = ['first', 'nested.second'];
    const metadata = { group: { first: 'a', nested: { second: 'a' } } };
    const simulate = () =>
      editor.test(brand, formName, { configuration, metadata, recordType: 'dataset', role: 'Researcher' }, 'en');
    assert.equal((await simulate()).blockingErrors[0]?.class, 'different-values');
    metadata.group.nested.second = 'b';
    assert.deepEqual((await simulate()).blockingErrors, []);
  });

  it('interpolates the item-count message in simulator results', async () => {
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      componentDefinitions: [
        {
          name: 'items',
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: null,
                component: { class: 'SimpleInputComponent' },
              },
            },
          },
          model: {
            class: 'RepeatableModel',
            config: { validators: [{ class: 'maxLength', config: { maxLength: 1 } }] },
          },
        },
      ],
    };
    const test = (items: string[]) =>
      editor.test(
        brand,
        formName,
        {
          configuration,
          metadata: { items },
          recordType: 'dataset',
          role: 'Researcher',
        },
        'en',
      );
    assert.deepEqual((await test(['One very long item'])).blockingErrors, []);
    assert.equal((await test(['A', 'B'])).blockingErrors[0]?.message, 'Maximum item count is 1.');
  });

  it('localizes the failing pattern and combined length without exposing private validator parameters', async () => {
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      componentDefinitions: [
        ...['withDescription', 'withoutDescription'].map((name) => ({
          name,
          component: { class: 'SimpleInputComponent' },
          model: {
            class: 'SimpleInputModel',
            config: {
              validators: [
                {
                  class: 'pattern',
                  config: {
                    pattern: '^[A-Z]+$',
                    ...(name === 'withDescription' ? { description: 'Capital letters only' } : {}),
                  },
                },
              ],
            },
          },
        })),
        {
          name: 'items',
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: null,
                component: { class: 'SimpleInputComponent' },
              },
            },
          },
          model: {
            class: 'RepeatableModel',
            config: {
              validators: [
                {
                  class: 'aggregateMaxLength',
                  config: { maxLength: 2 },
                },
              ],
            },
          },
        },
      ],
    };
    const result = await editor.test(
      brand,
      formName,
      {
        configuration,
        metadata: { withDescription: 'small', withoutDescription: 'small', items: ['long'] },
        recordType: 'dataset',
        role: 'Researcher',
      },
      'en',
    );
    const errors = new Map(result.blockingErrors.map((error) => [error.field, error]));
    assert.equal(errors.get('withDescription')?.message, 'Value does not match the pattern: Capital letters only.');
    assert.equal(errors.get('withoutDescription')?.message, 'Value does not match the pattern: ^[A-Z]+$.');
    assert.equal(errors.get('withoutDescription')?.params, undefined);
    assert.equal(errors.get('items')?.message, 'Combined value must be at most 2 characters long (currently 4).');
    assert.deepEqual(errors.get('items')?.params, { requiredLength: 2, actualLength: 4 });
  });

  it('checks a generated form validator in its blocking operation and returns its authored message and link', async () => {
    const { editor } = fixture();
    const end = {
      name: 'end',
      component: { class: 'DateInputComponent' },
      model: { class: 'DateInputModel', config: { dateOnly: true } },
    };
    const configuration = {
      ...draft(),
      componentDefinitions: [{ ...end, name: 'start' }, end],
      validationGroups: { submit: { initialMembership: 'none' } },
      validationOperations: {
        submit: { enabledValidationGroups: ['submit'] },
        draft: { enabledValidationGroups: ['all'] },
      },
      validators: [
        {
          class: 'jsonata-expression',
          config: { expression: formValidatorTemplateExpression('date-order', [['start'], ['end']]) },
          groups: { include: ['submit'], exclude: ['all'] },
          targetField: { dataModel: ['end'] },
          message: 'Enter a later end date.',
        },
      ],
    };
    const checked = await editor.validate(brand, formName, configuration, 'en');
    assert.deepEqual(
      checked.findings.filter((finding) => finding.severity === 'error'),
      [],
    );
    const simulate = (endDate: string, operation: string) =>
      editor.test(
        brand,
        formName,
        {
          configuration,
          metadata: { start: '2026-04-12', end: endDate },
          recordType: 'dataset',
          role: 'Researcher',
          operation,
        },
        'en',
      );
    const invalid = await simulate('2026-04-12', 'submit');
    assert.equal(invalid.status, 'resolved');
    assert.equal(invalid.blockingErrors[0]?.class, 'jsonata-expression');
    assert.equal(invalid.blockingErrors[0]?.message, 'Enter a later end date.');
    assert.deepEqual(invalid.blockingErrors[0]?.targetField, { dataModel: ['end'] });
    assert.equal(invalid.blockingErrors[0]?.params, undefined);
    assert.deepEqual((await simulate('2026-04-13', 'submit')).blockingErrors, []);
    assert.deepEqual((await simulate('2026-04-12', 'draft')).blockingErrors, []);
  });

  it('requires both grouped answers for new and previously authored presence checks', async () => {
    const { editor } = fixture();
    const paths = [
      ['contact', 'first'],
      ['contact', 'second'],
    ];
    const expression = formValidatorTemplateExpression('presence-all', paths);
    const oldExpression = expression.replace(
      '$sum([$map($paths, function($path) { $present($path) ? 1 : 0 })])',
      '$count($filter($paths, $present))',
    );
    const configuration = {
      ...draft(),
      componentDefinitions: [
        {
          name: 'contact',
          component: {
            class: 'GroupComponent',
            config: {
              componentDefinitions: ['first', 'second'].map((name) => ({
                name,
                component: { class: 'SimpleInputComponent' },
                model: { class: 'SimpleInputModel' },
              })),
            },
          },
          model: { class: 'GroupModel' },
        },
      ],
      validators: [
        {
          class: 'jsonata-expression',
          config: { expression },
          message: 'Enter both contact answers.',
          targetField: { dataModel: paths[1] },
        },
      ],
    };
    for (const source of [expression, oldExpression]) {
      configuration.validators[0].config.expression = source;
      const check = await editor.validate(brand, formName, configuration, 'en');
      assert.deepEqual(
        check.findings.filter((finding) => finding.severity === 'error'),
        [],
      );
      const simulate = (second: string) =>
        editor.test(
          brand,
          formName,
          {
            configuration,
            metadata: { contact: { first: 'First', second } },
            recordType: 'dataset',
            role: 'Researcher',
          },
          'en',
        );
      const partial = await simulate(' \t ');
      assert.deepEqual(
        partial.blockingErrors.map((error) => error.message),
        ['Enter both contact answers.'],
      );
      assert.deepEqual(partial.blockingErrors[0].targetField, { dataModel: paths[1] });
      assert.deepEqual((await simulate('Second')).blockingErrors, []);
    }
  });

  it('builds session-bound snapshots with template keys positioned in the projected draft', async () => {
    const { editor } = fixture();
    const original = await editor.get(brand, formName, 'en');
    const configuration = {
      ...draft(),
      componentDefinitions: [
        {
          name: 'editOnly',
          component: { class: 'SimpleInputComponent' },
          constraints: { allowModes: ['edit'], authorization: { allowRoles: ['Admin'] } },
        },
        { name: 'greeting', component: { class: 'ContentComponent', config: { template: 'Hello {{name}}' } } },
      ],
    };
    const prepare = (mode: 'edit' | 'view', role: string) =>
      editor.prepareDraftPreview(brand, 'rdmp', 'session', formName, configuration, mode, [role], { name: 'Draft' });
    for (const [mode, role, names] of [
      ['edit', 'Admin', ['editOnly', 'greeting']],
      ['edit', 'Researcher', ['greeting']],
      ['view', 'Admin', ['greeting']],
    ] as const) {
      const { token } = await prepare(mode, role);
      const snapshot = editor.getDraftPreview(brand.id, 'rdmp', 'session', token);
      assert.deepEqual(
        snapshot.configuration.componentDefinitions?.map((field) => field.name),
        names,
      );
      assert.deepEqual(snapshot.sample, { name: 'Draft' });
      assert.equal(
        snapshot.configuration.componentDefinitions.at(-1)?.previewDefinition?.pointer,
        '/componentDefinitions/1',
      );
      assert.deepEqual(snapshot.templates[0]?.key, [
        'componentDefinitions',
        String(names.length - 1),
        'component',
        'config',
        'template',
      ]);
      assert.throws(() => editor.getDraftPreview(brand.id, 'rdmp', 'different', token), { status: 404 });
      assert.throws(() => editor.getDraftPreview(brand.id, 'other', 'session', token), { status: 404 });
      assert.throws(() => editor.getDraftPreview(otherBrand.id, 'rdmp', 'session', token), { status: 404 });
    }
    await assert.rejects(prepare('edit', 'Unknown role'), { status: 400 });
    assert.equal((await editor.get(brand, formName, 'en')).revision, original.revision);
  });

  it('expires snapshots and caps the number retained per session', async () => {
    const { editor } = fixture();
    const prepare = () =>
      editor.prepareDraftPreview(brand, 'rdmp', 'session', formName, draft(), 'edit', ['Admin'], {});
    const originalNow = Date.now;
    const start = Date.now();
    Date.now = () => start;
    try {
      const first = await prepare();
      let current = first;
      for (let index = 0; index < 4; index++) current = await prepare();
      assert.throws(() => editor.getDraftPreview(brand.id, 'rdmp', 'session', first.token), { status: 404 });
      Date.now = () => start + 119_999;
      assert(editor.getDraftPreview(brand.id, 'rdmp', 'session', current.token));
      Date.now = () => start + 120_000;
      assert.throws(() => editor.getDraftPreview(brand.id, 'rdmp', 'session', current.token), { status: 404 });
    } finally {
      Date.now = originalNow;
    }
  });

  it('replaces record-backed controls and omits external operations before capturing preview templates', async () => {
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      componentDefinitions: [
        { name: 'locations', component: { class: 'DataLocationComponent' } },
        {
          name: 'sample',
          component: { class: 'ContentComponent', config: { template: 'Hi' } },
          expressions: [{ name: 'lookup', config: { operation: 'fetchMetadata', target: 'field.visible' } }],
        },
      ],
    };
    for (const mode of ['edit', 'view'] as const) {
      const { token, limitations } = await editor.prepareDraftPreview(
        brand,
        'rdmp',
        'session',
        formName,
        configuration,
        mode,
        ['Admin'],
        {},
      );
      const snapshot = editor.getDraftPreview(brand.id, 'rdmp', 'session', token);
      const [placeholder, sample] = snapshot.configuration.componentDefinitions;
      assert.equal(placeholder.component.class, 'ContentComponent');
      assert.equal(placeholder.previewDefinition?.pointer, '/componentDefinitions/0');
      assert(placeholder.previewDefinition?.unavailable);
      assert.deepEqual(limitations?.components, [placeholder.previewDefinition.unavailable]);
      assert.equal(limitations?.operations, 1);
      assert.equal(sample.name, 'sample');
      assert(!sample.expressions?.length);
      assert.deepEqual(
        snapshot.templates.map((entry) => entry.key),
        [0, 1].map((index) => ['componentDefinitions', String(index), 'component', 'config', 'template']),
      );
    }
  });

  it('renders a sample lookup label in View and keeps its underlying answer in the sample', async () => {
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      componentDefinitions: [
        {
          name: 'organisation',
          component: { class: 'TypeaheadInputComponent', config: { sourceType: 'external', provider: 'ror' } },
        },
      ],
    };
    const translationService = {
      t: (key: string) =>
        ({ 'form-preview-option-1': 'Sample result 1', 'form-preview-sample-results': 'Sample results' })[key] ?? key,
    };
    for (const answer of ['preview-option-1', { label: 'Old label', value: 'preview-option-1' }]) {
      const metadata = { organisation: answer };
      const { token } = await editor.prepareDraftPreview(
        brand,
        'rdmp',
        'session',
        formName,
        configuration,
        'view',
        ['Admin'],
        metadata,
      );
      const snapshot = editor.getDraftPreview(brand.id, 'rdmp', 'session', token);
      assert.deepEqual(snapshot.sample, metadata);
      const display = snapshot.configuration.componentDefinitions[0].component.config as { content: unknown };
      const compiled = handlebarsCompile(snapshot.templates[0].value);
      const html = compiled({ content: display.content, translationService });
      assert.match(html, /Sample result 1/);
      assert.match(html, /Sample results/);
      assert.doesNotMatch(html, /preview-option-1|Old label/);
    }
  });

  it('keeps boolean answers in repeatable rows in Edit and View', async () => {
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      componentDefinitions: [
        {
          name: 'rows',
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: null,
                component: {
                  class: 'GroupComponent',
                  config: {
                    componentDefinitions: [
                      {
                        name: 'eligible',
                        component: {
                          class: 'CheckboxInputComponent',
                          config: { booleanMode: true, multipleValues: true },
                        },
                        model: { class: 'CheckboxInputModel', config: { validators: [{ class: 'required' }] } },
                      },
                    ],
                  },
                },
                model: { class: 'GroupModel' },
              },
            },
          },
        },
      ],
    };
    const metadata = { rows: [{ eligible: false }, { eligible: true }, { eligible: null }] };
    for (const mode of ['edit', 'view'] as const) {
      const { token } = await editor.prepareDraftPreview(
        brand,
        'rdmp',
        'session',
        formName,
        configuration,
        mode,
        ['Admin'],
        metadata,
      );
      const snapshot = editor.getDraftPreview(brand.id, 'rdmp', 'session', token);
      assert.deepEqual(snapshot.sample, metadata);
      const row = snapshot.configuration.componentDefinitions[0];
      if (mode === 'edit') assert.deepEqual(row.model?.config?.value, metadata.rows);
      else {
        assert.equal(row.component.class, 'ContentComponent');
        const rendered = snapshot.templates.find(
          (template) => template.key.join('/') === 'componentDefinitions/0/component/config/template',
        );
        assert(rendered);
      }
    }
  });

  it('compiles stored fixed choices and keeps non-inline trees lazy in Edit and View previews', async () => {
    const { editor } = fixture();
    const constraints = { allowModes: ['edit', 'view'] };
    const configuration = {
      ...draft(),
      componentDefinitions: [
        {
          name: 'choices',
          constraints,
          component: {
            class: 'GroupComponent',
            config: {
              componentDefinitions: ['RadioInputComponent', 'CheckboxInputComponent', 'DropdownInputComponent']
                .map((className, index) => ({
                  name: 'choice-' + index,
                  constraints,
                  component: { class: className, config: { vocabRef: 'choices', inlineVocab: index !== 2 } },
                }))
                .concat(
                  {
                    name: 'unavailable',
                    constraints,
                    component: { class: 'DropdownInputComponent', config: { vocabRef: 'missing', inlineVocab: true } },
                  },
                  {
                    name: 'inline-tree',
                    constraints,
                    component: { class: 'CheckboxTreeComponent', config: { vocabRef: 'nested', inlineVocab: true } },
                  },
                  {
                    name: 'lazy-tree',
                    constraints,
                    component: { class: 'CheckboxTreeComponent', config: { vocabRef: 'nested', inlineVocab: false } },
                  },
                  {
                    name: 'rorLookup',
                    constraints,
                    component: { class: 'TypeaheadInputComponent', config: { vocabRef: 'ror', inlineVocab: false } },
                  },
                ),
            },
          },
        },
      ],
    };
    for (const mode of ['edit', 'view'] as const) {
      const { token } = await editor.prepareDraftPreview(
        brand,
        'rdmp',
        'session',
        formName,
        configuration,
        mode,
        ['Researcher'],
        {},
      );
      const { configuration: projected } = editor.getDraftPreview(brand.id, 'rdmp', 'session', token);
      const { componentDefinitions: children } = projected.componentDefinitions[0].component.config as {
        componentDefinitions: Array<{
          component: {
            config: {
              options?: Array<{ label: string; value: string }>;
              treeData?: Array<{ label: string; children?: Array<{ label: string }> }>;
              vocabRef?: string;
            };
          };
        }>;
      };
      const [radio, checkbox, dropdown, missing, inlineTree, lazyTree, typeahead] = children.map(
        (field) => field.component.config,
      );
      for (const choice of [radio, checkbox, dropdown]) {
        assert.deepEqual(
          choice.options?.map(({ label, value }) => ({ label, value })),
          [{ label: 'First choice', value: 'first' }],
        );
      }
      assert.equal(missing.options?.length ?? 0, 0);
      assert.equal(inlineTree.treeData?.[0]?.label, 'Root');
      assert.equal(inlineTree.treeData?.[0]?.children?.[0]?.label, 'Leaf');
      assert.equal(lazyTree.vocabRef, 'nested');
      assert.equal(lazyTree.treeData?.length ?? 0, 0);
      assert.equal(typeahead.options?.length ?? 0, 0);
    }
    const check = await editor.validate(brand, formName, configuration, 'en');
    assert.deepEqual(
      check.findings.filter((item) => item.code === 'unknown-vocabulary').map((item) => item.pointer),
      ['/componentDefinitions/0/component/config/componentDefinitions/3/component/config/vocabRef'],
    );
    assert(
      !Object.hasOwn(
        configuration.componentDefinitions[0].component.config.componentDefinitions[0].component.config,
        'options',
      ),
    );
  });

  it('runs list and child-value validators against the same raw values as the browser', async () => {
    const { editor } = fixture();
    const configuration = {
      ...draft(),
      componentDefinitions: [
        {
          name: 'length',
          component: { class: 'CheckboxInputComponent', config: { options: [{ label: 'Long', value: 'long' }] } },
          model: {
            class: 'CheckboxInputModel',
            config: {
              validators: [
                { class: 'aggregateMaxLength', config: { maxLength: 2 } },
                { class: 'jsonata-expression', config: { expression: '$[0] = "s"' } },
              ],
            },
          },
        },
        {
          name: 'group',
          component: {
            class: 'GroupComponent',
            config: { componentDefinitions: [{ name: 'child', component: { class: 'SimpleInputComponent' } }] },
          },
          model: {
            class: 'GroupModel',
            config: { validators: [{ class: 'required', config: { anyOfFields: ['child'] } }] },
          },
        },
      ],
    };
    const test = (selected: string, child: string) =>
      editor.test(
        brand,
        formName,
        {
          configuration,
          metadata: { length: [selected], group: { child } },
          recordType: 'dataset',
          role: 'Researcher',
        },
        'en',
      );
    const invalid = await test('long', '');
    assert.deepEqual(invalid.blockingErrors.map((issue) => issue.class).sort(), [
      'aggregateMaxLength',
      'jsonata-expression',
      'required',
    ]);
    const valid = await test('s', 'filled');
    assert.deepEqual(valid.blockingErrors, []);
  });

  it('agrees on choice availability, retiring answers, and suggestion-only Required across choice types', async () => {
    const { editor } = fixture();
    const kinds = ['DropdownInput', 'RadioInput', 'CheckboxInput', 'CheckboxTree'];
    const disabled = { id: 'retired', label: 'Retired', value: 'retired', disabled: true };
    const available = { id: 'available', label: 'Available', value: 'available' };
    const configuration = {
      ...draft(),
      componentDefinitions: kinds
        .flatMap((kind, index) => {
          const tree = kind === 'CheckboxTree';
          const component = (config: Record<string, unknown>) => ({ class: kind + 'Component', config });
          const model = (groups?: { include: string[]; exclude: string[] }) => ({
            class: kind + 'Model',
            config: { validators: [{ class: 'required', groups }] },
          });
          return [
            {
              name: 'fixed-' + index,
              component: component(
                tree ? { treeData: [{ ...available, children: [disabled] }] } : { options: [disabled] },
              ),
              model: model(),
            },
            { name: 'vocab-' + index, component: component({ vocabRef: 'empty', inlineVocab: true }), model: model() },
            {
              name: 'suggestion-' + index,
              component: component(tree ? { treeData: [] } : { options: [] }),
              model: model({ include: ['advisory'], exclude: ['all'] }),
            },
            {
              name: 'historic-' + index,
              component: component({
                vocabRef: 'historical',
                inlineVocab: true,
                historicalVocabMode: 'disable',
                placeholder: 'Choose',
              }),
              model: model(),
            },
          ];
        })
        .concat({
          name: 'suggestions',
          component: {
            class: 'SuggestedValidationSummaryComponent',
            config: { enabledValidationGroups: ['advisory'] },
          },
          model: undefined!,
        }),
    };
    const retiredSample = ['retired', 'retired', ['retired'], [{ notation: 'https://example.org/choice/retired' }]];
    const metadata = Object.fromEntries(
      kinds.flatMap((_, index) => ['fixed-', 'historic-'].map((prefix) => [prefix + index, retiredSample[index]])),
    );
    const check = await editor.validate(brand, formName, configuration, 'en');
    assert.equal(check.findings.filter((finding) => finding.code === 'required-choice-without-choices').length, 8);
    const result = await editor.test(
      brand,
      formName,
      {
        configuration,
        metadata,
        recordType: 'dataset',
        role: 'Researcher',
      },
      'en',
    );
    assert.equal(result.advisoryErrors.filter((issue) => issue.field?.startsWith('suggestion-')).length, 4);
    assert.equal(result.blockingErrors.filter((issue) => issue.reason === 'retired-choice').length, 8);
  });

  it('reviews matching Required conditions and locates disagreeing rules and unavailable answers', async () => {
    const { editor } = fixture();
    const predicate = { sourcePath: ['materialSources'], valueKind: 'code-list', operator: 'includes', value: 'other' };
    const expressions = generatedRulePair('show-when', 'show-when-material', [
      { path: ['materialSources'], kind: 'code-list', comparison: 'includes', answer: 'other' },
    ]);
    const target = {
      ...required('title', 'submit'),
      expressions,
      model: {
        class: 'SimpleInputModel',
        config: {
          validators: [{ class: 'required', groups: { include: ['submit'] }, requiredWhen: undefined as unknown }],
        },
      },
    };
    const source = {
      name: 'materialSources',
      component: {
        class: 'CheckboxInputComponent',
        config: {
          label: 'Material sources',
          options: [{ label: 'Other', value: 'other' }],
        },
      },
      model: { class: 'CheckboxInputModel' },
      constraints: {},
    };
    const configuration = { ...draft(), componentDefinitions: [source, target] };
    const check = async () => (await editor.validate(brand, formName, structuredClone(configuration), 'en')).findings;
    delete target.model.config.validators[0].requiredWhen;
    const fix = (await check()).find((item) => item.fix === 'make-required-conditional');
    assert.equal(fix?.pointer, '/componentDefinitions/1/model/config/validators/0');
    assert.deepEqual(fix?.requiredCondition, predicate);
    assert.equal(fix?.related, '/componentDefinitions/1/expressions/0');

    target.model.config.validators[0].requiredWhen = predicate;
    assert.equal(
      (await check()).some((item) => item.code === 'required-field-can-be-hidden'),
      false,
    );
    source.constraints = { authorization: { allowRoles: ['Admin'] } };
    assert.equal(
      (await check()).some((item) => item.code === 'invalid-required-condition'),
      true,
    );
    source.constraints = {};
    source.component.config.options = [];
    const unavailable = (await check()).find((item) => item.code === 'rule-answer-unavailable');
    assert.match(unavailable?.message ?? '', /other.*Material sources/);
    assert.equal(unavailable?.related, '/componentDefinitions/0/component/config/options');
    expressions[1].config.template = 'true';
    const disagreement = (await check()).find((item) => item.code === 'rule-visibility-disagreement');
    assert.equal(disagreement?.related, '/componentDefinitions/1/expressions/1');
  });

  it('tests an unsaved draft with the real blocking and advisory validators and operation policy', async () => {
    const { editor, validation } = fixture();
    const result = await editor.test(
      brand,
      formName,
      {
        configuration: proposed(),
        metadata: {},
        operation: 'submit',
        recordType: 'dataset',
        role: 'Researcher',
        stage: 'draft',
        targetStep: 'review',
      },
      'en',
    );
    assert.equal(result.status, 'resolved');
    assert.equal(result.shouldBlock, true);
    assert.deepEqual(
      result.blockingErrors.map((issue) => issue.field),
      ['title'],
    );
    assert.deepEqual(
      result.advisoryErrors.map((issue) => issue.field),
      ['description'],
    );
    const unauthorized = await editor.test(
      brand,
      formName,
      {
        configuration: proposed(),
        metadata: {},
        operation: 'submit',
        recordType: 'dataset',
        role: 'Admin',
        stage: 'draft',
      },
      'en',
    );
    assert.equal(unauthorized.status, 'unresolved');
    assert(unauthorized.diagnostics.some((item) => item.code.includes('role-unauthorized')));
    const combined = await editor.test(
      brand,
      formName,
      {
        configuration: proposed(),
        metadata: {},
        operation: 'submit',
        recordType: 'dataset',
        role: 'Admin',
        additionalRoles: ['Researcher'],
        stage: 'draft',
      },
      'en',
    );
    assert.equal(combined.status, 'resolved');
    const actual = await validation.resolve({
      writeKind: 'update',
      actor: { authenticated: true, roles: ['Researcher'] },
      candidate: {
        metaMetadata: { type: 'dataset', brandId: brand.id, form: formName },
        metadata: {},
        workflow: { stage: 'draft' },
      },
      validationOperation: 'submit',
    });
    assert.equal(actual.status, 'resolved');
    assert.equal(actual.shouldBlock, false);
  });

  it('lints restricted Save button targets and keeps no-transition saves available', async () => {
    const { editor } = fixture();
    const config = draft();
    const saveConfig: { operation: string; targetStep?: string } = { operation: 'submit', targetStep: 'review' };
    const button = {
      name: 'save',
      component: { class: 'SaveButtonComponent' as const, config: saveConfig },
    };
    config.componentDefinitions.push(button);
    const policy = config.validationOperations!.submit;
    policy.label = '@field-title';
    const conflicts = async () =>
      (await editor.validate(brand, formName, config, 'en')).findings.filter(
        (finding) => finding.code === 'operation-target-conflict',
      );
    assert.deepEqual(await conflicts(), []);
    policy.allowedTargetSteps = ['draft'];
    assert.match(
      (await conflicts())[0].message,
      /“Project title \(submit\)” does not allow a move to “review”\. Allowed stages: Draft stage\./,
    );
    policy.allowedTargetSteps = [];
    assert.deepEqual(await conflicts(), [
      {
        code: 'operation-target-conflict',
        severity: 'warning',
        pointer: '/componentDefinitions/1/component/config/targetStep',
        message:
          '“Project title (submit)” does not allow a move to “review”. This operation allows no stage changes. Choose No stage change or edit the operation’s settings.',
      },
    ]);
    const simulate = (targetStep?: string) =>
      editor.test(
        brand,
        formName,
        {
          configuration: config,
          metadata: {},
          recordType: 'dataset',
          role: 'Researcher',
          operation: 'submit',
          targetStep,
        },
        'en',
      );
    assert((await simulate('review')).diagnostics.some((issue) => issue.code.includes('target-unauthorized')));
    delete button.component.config.targetStep;
    assert.deepEqual(await conflicts(), []);
    assert.equal((await simulate()).status, 'resolved');
    delete policy.allowedTargetSteps;
    button.component.config.targetStep = 'review';
    assert.deepEqual(await conflicts(), []);
    policy.roles = [];
    const roleFindings = (await editor.validate(brand, formName, config, 'en')).findings.filter(
      (finding) => finding.code === 'operation-role-conflict',
    );
    assert.deepEqual(roleFindings, [
      {
        code: 'operation-role-conflict',
        severity: 'warning',
        pointer: '/componentDefinitions/1/component/config/operation',
        message:
          'Nobody can save with this button because “Project title (submit)” allows no roles. Add a role or clear the role restriction in the operation’s settings.',
      },
    ]);
    assert((await simulate()).diagnostics.some((issue) => issue.code.includes('role-unauthorized')));
  });

  it('preserves the stored override across bootstrap and atomically rejects stale edits', async () => {
    const { editor, repository, forms, physical } = fixture();
    const original = await editor.get(brand, formName, 'en');
    const saved = await editor.save(brand, formName, original.revision, proposed(), 'en');
    assert.equal(saved.overridden, true);
    assert.equal(Reflect.get(physical.configuration as object, formEditorOverrideKey), true);
    const row = await repository.forms.findByName(formName, brand.id);
    assert.equal(row?.[formEditorOverride], true);
    assert.equal(row?.id, formId.toString());
    assert(!Object.hasOwn(row?.configuration as object, formEditorOverrideKey));
    await forms.bootstrap({ id: draftId.toString(), config: { form: formName } }, brand.id);
    assert.equal((await editor.get(brand, formName, 'en')).revision, saved.revision);
    await assert.rejects(() => editor.save(brand, formName, original.revision, proposed(), 'en'), { status: 409 });
    assert.equal(
      await repository.forms.replaceConfiguration(
        { id: formId.toString(), branding: brand.id, updatedAt: '2026-10-01T00:00:00.000Z' },
        {},
        true,
      ),
      null,
    );
    const reset = await editor.reset(brand, formName, saved.revision, 'en');
    assert.deepEqual(reset.configuration, original.configuration);
    assert.equal(reset.overridden, false);
    assert.notEqual(reset.revision, original.revision);
    assert(!Object.hasOwn(physical.configuration as object, formEditorOverrideKey));
  });

  it('reports divergent same-value definitions and matches the record form for the allowed roles and modes', async () => {
    const { editor } = fixture();
    const config = draft();
    const view: TextAreaFormComponentDefinitionFrame = {
      name: 'description',
      component: { class: 'TextAreaComponent' as const, config: { label: 'Description display' } },
      model: { class: 'TextAreaModel' as const },
      overrides: { formModeClasses: { view: { component: 'ContentComponent' } } },
      constraints: { allowModes: ['view'], authorization: {} },
    };
    const edit: TextAreaFormComponentDefinitionFrame = {
      name: 'description',
      component: { class: 'TextAreaComponent' as const, config: { label: 'Project description' } },
      model: { class: 'TextAreaModel' as const },
      constraints: { allowModes: ['edit'], authorization: { allowRoles: ['Admin'] } },
    };
    config.componentDefinitions.push(view, edit);
    const metadata = { title: 'Project', description: '<b>Sample</b> description' };
    const findings = async () => (await editor.validate(brand, formName, config, 'en')).findings;
    const conflicts = (await findings()).filter((item) => item.code === 'paired-visibility-conflict');
    assert.deepEqual(
      conflicts.map((item) => item.pointer),
      ['/componentDefinitions/1/constraints', '/componentDefinitions/2/constraints'],
    );
    assert.match(conflicts[1].message, /View-mode version “Description display”/);
    assert.deepEqual(conflicts[1].counterpart, {
      pointer: '/componentDefinitions/1',
      mode: 'view',
      distinguish: false,
    });
    const preview = async (mode: 'edit' | 'view', role: string) => {
      const { token } = await editor.prepareDraftPreview(
        brand,
        'rdmp',
        'session',
        formName,
        config,
        mode,
        [role],
        metadata,
      );
      return editor
        .getDraftPreview(brand.id, 'rdmp', 'session', token)
        .configuration.componentDefinitions.find((field) => field.name === 'description');
    };
    const runtime = async (formMode: 'edit' | 'view', role: string) => {
      const form = await new ConstructFormConfigVisitor(nothingLogger).start({
        data: config,
        formMode,
        record: metadata,
      });
      const client = await new ClientFormConfigVisitor(nothingLogger).start({ form, formMode, userRoles: [role] });
      return client?.componentDefinitions.find((field) => field.name === 'description');
    };
    for (const role of ['Admin', 'Researcher']) {
      const shown = await preview('view', role);
      assert.equal(shown?.component.class, (await runtime('view', role))?.component.class);
      assert.equal(shown?.previewDefinition?.pointer, '/componentDefinitions/1');
    }
    assert.equal((await preview('edit', 'Admin'))?.previewDefinition?.pointer, '/componentDefinitions/2');
    for (const definition of [view, edit]) {
      definition.constraints!.denyModes = ['view'];
      definition.constraints!.authorization = { allowRoles: ['Admin'] };
    }
    const blocked = (await findings()).filter(
      (item) => item.code === 'paired-visibility-conflict' || item.severity === 'error',
    );
    assert.deepEqual(
      blocked.map((item) => [item.code, item.pointer]),
      [['contradictory-field-modes', '/componentDefinitions/1/constraints/denyModes']],
    );
    await assert.rejects(preview('view', 'Admin'), { status: 422 });
    for (const [mode, role, visible] of [
      ['edit', 'Admin', true],
      ['edit', 'Researcher', false],
      ['view', 'Admin', false],
      ['view', 'Researcher', false],
    ] as const) {
      assert.equal(!!(await runtime(mode, role)), visible);
    }
  });

  it('identifies unlabelled record displays in visibility lint for fields with more than two versions', async () => {
    const { editor } = fixture();
    const config = draft();
    config.componentDefinitions.push(
      {
        name: 'description',
        component: { class: 'TextAreaComponent' },
        model: { class: 'TextAreaModel' },
        constraints: { allowModes: ['edit'], authorization: { denyRoles: ['Researcher'] } },
      },
      {
        name: 'description',
        component: { class: 'TextAreaComponent' },
        model: { class: 'TextAreaModel' },
        constraints: { allowModes: ['view'] },
      },
      {
        name: 'descriptionDisplay',
        component: {
          class: 'ContentComponent',
          config: { content: 'description', template: '{{get formData content}}' },
        },
        constraints: { allowModes: ['view'] },
      },
    );
    const { findings } = await editor.validate(brand, formName, config, 'en');
    const conflicts = findings.filter((item) => item.code === 'paired-visibility-conflict');
    assert.equal(conflicts.length, 4);
    const editWarnings = (items: typeof findings) =>
      items
        .filter(
          (item) =>
            item.code === 'paired-visibility-conflict' && item.pointer === '/componentDefinitions/1/constraints',
        )
        .map((item) => item.message);
    const messages = [
      'Visibility rules differ from the View-mode version “description”. Review all versions or apply the same rules across versions.',
      'Visibility rules differ from the View-mode version “description” (view display). Review all versions or apply the same rules across versions.',
    ];
    assert.deepEqual(editWarnings(findings), messages);
    const display = config.componentDefinitions.at(-1)!;
    display.component.config!.label = 'description';
    assert.deepEqual(editWarnings((await editor.validate(brand, formName, config, 'en')).findings), messages);
  });

  it('lints different access to a shared answer across layout-only sections and both record modes', async () => {
    const { editor } = fixture();
    const config = draft();
    const project: TextAreaFormComponentDefinitionFrame = {
      name: 'description',
      component: { class: 'TextAreaComponent', config: { label: 'Project description' } },
      model: { class: 'TextAreaModel' },
    };
    const main = {
      name: 'main',
      component: {
        class: 'TabComponent' as const,
        config: {
          tabs: [
            {
              name: 'project',
              component: { class: 'TabContentComponent' as const, config: { componentDefinitions: [project] } },
            },
          ],
        },
      },
    };
    const other: TextAreaFormComponentDefinitionFrame = {
      ...project,
      name: 'legacy_description',
      overrides: { replaceName: 'description' },
      component: { class: 'TextAreaComponent', config: { label: 'Description' } },
    };
    config.componentDefinitions.push(main, other);
    const findings = async () =>
      (await editor.validate(brand, formName, config, 'en')).findings.filter(
        (item) => item.code === 'shared-visibility-conflict',
      );
    assert.deepEqual(await findings(), []);
    project.constraints = { denyModes: ['view'], authorization: { allowRoles: ['Admin'] } };
    const conflicts = await findings();
    const nested = '/componentDefinitions/1/component/config/tabs/0/component/config/componentDefinitions/0';
    assert.deepEqual(
      conflicts.map((item) => [item.pointer, item.counterpart?.pointer, item.message]),
      [
        [
          nested + '/constraints',
          '/componentDefinitions/2',
          'The same answer is shown by “Description” with different access rules.',
        ],
        [
          '/componentDefinitions/2/constraints',
          nested,
          'The same answer is shown by “Project description” with different access rules.',
        ],
      ],
    );
    assert.equal(conflicts.find((item) => item.pointer === '/componentDefinitions/2/constraints')?.location, nested);

    other.constraints = { allowModes: ['edit'], authorization: { allowRoles: ['Researcher'] } };
    const differentRoles = await findings();
    assert.equal(differentRoles.length, 2);
    assert(differentRoles.every((item) => item.location === undefined));

    other.constraints = { allowModes: ['edit'], authorization: { allowRoles: ['Admin'] } };
    assert.deepEqual(await findings(), []);
  });

  it('points validation-group lint at the specific invalid properties', async () => {
    const { editor } = fixture();
    const config = { ...draft(), validationGroups: { 'custom/group': { initialMembership: 'sometimes' } } };
    const check = await editor.validate(brand, formName, config, 'en');
    assert.deepEqual(
      check.findings.filter((item) => item.pointer.startsWith('/validationGroups/')).map((item) => item.pointer),
      ['/validationGroups/custom~1group/description', '/validationGroups/custom~1group/initialMembership'],
    );
  });
});

describe('Edit and View name continuity', () => {
  it('warns when a previously linked cross-container pair now uses different stored names', () => {
    const plan = (editName: string, viewName: string) => ({
      name: formName,
      componentDefinitions: [
        {
          name: 'group',
          component: {
            class: 'TabComponent',
            config: {
              tabs: [
                {
                  name: 'tab',
                  component: {
                    class: 'TabContentComponent',
                    config: {
                      componentDefinitions: [
                        {
                          ...required(editName, 'submit'),
                          constraints: { allowModes: ['edit'] },
                        },
                      ],
                    },
                  },
                },
              ],
            },
          },
        },
        {
          name: viewName,
          component: { class: 'SimpleInputComponent' },
          model: { class: 'SimpleInputModel' },
          constraints: { allowModes: ['view'] },
        },
      ],
    });
    const original = plan('project', 'project');
    const split = structuredClone(original);
    split.componentDefinitions[1].name = 'new-project';
    const context = { previousConfigurations: [original] };
    const pairWarnings = (candidate: unknown) =>
      lintFormConfig(candidate, formName, new Map(), context).filter((issue) => issue.code === 'broken-edit-view-pair');
    assert.deepEqual(
      pairWarnings(split).map(({ severity, pointer }) => ({ severity, pointer })),
      [
        {
          severity: 'warning',
          pointer: '/componentDefinitions/1/name',
        },
      ],
    );
    assert.equal(pairWarnings(plan('project-new', 'project-new')).length, 0);
  });
});
