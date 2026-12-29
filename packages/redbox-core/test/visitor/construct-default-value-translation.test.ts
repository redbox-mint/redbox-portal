import { nothingLogger, type FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { of } from 'rxjs';
import { Forms, type FormsInput } from '../../src/forms/Forms';
import { deliverForm, type FormDeliveryInput, type FormDeliveryRequest } from '../../src/forms/FormDelivery';
import { Services } from '../../src/translations/Translation';
import { ConstructFormConfigVisitor } from '../../src/visitor/construct.visitor';
import { DataValueFormConfigVisitor } from '../../src/visitor/data-value.visitor';

let expect: Chai.ExpectStatic;
import('chai').then((mod) => (expect = mod.expect));

describe('Form delivery answer values', () => {
  const label = '@dmpt-project-title';
  const publisher = '@dataPublication-citation-publisher-default';
  const access = '@dataPublication-dc:accessRights-open-val';
  const missing = '@no-such-default-key';
  const legacy = '@legacy.rights:default';
  const invalid = '@literal answer';
  const translations = {
    [label]: 'Project name',
    [publisher]: 'ReDBox Research Data',
    [access]: 'Open access',
    [legacy.slice(1)]: 'Legacy translation',
    [invalid]: 'This key does not match the form translation grammar',
  };
  const defaults = {
    start: '2026-02-25T00:00:00+10:30',
    reference: 'dmpt:funding-body',
    choice: 'dmpt:grant',
    publisher,
    access,
    missing,
    legacy,
    invalid,
  };
  const configuration: FormConfigFrame = {
    name: 'dataset',
    componentDefinitions: [
      {
        name: 'start',
        component: { class: 'DateInputComponent', config: { label } },
        model: { class: 'DateInputModel', config: { defaultValue: defaults.start } },
      },
      {
        name: 'reference',
        component: { class: 'SimpleInputComponent' },
        model: { class: 'SimpleInputModel', config: { defaultValue: defaults.reference } },
      },
      {
        name: 'choice',
        component: { class: 'DropdownInputComponent', config: { options: [{ label, value: defaults.choice }] } },
        model: { class: 'DropdownInputModel', config: { defaultValue: defaults.choice } },
      },
      ...Object.entries({ publisher, access, missing, legacy, invalid }).map(
        ([name, defaultValue]) =>
          ({
            name,
            component: { class: 'SimpleInputComponent' },
            model: { class: 'SimpleInputModel', config: { defaultValue } },
          }) as const,
      ),
    ],
  };

  const brand = { id: 'default', name: 'default' } as FormDeliveryRequest['brand'];
  let translation: Services.Translation;

  before(async () => {
    const bundle = {
      id: 'bundle',
      uid: 'default:en:translation',
      branding: brand.id,
      locale: 'en',
      namespace: 'translation',
      data: translations,
    };
    const writeBundle = async () => {
      throw new Error('Translation lookup must not write to a bundle');
    };
    translation = new Services.Translation({
      log: nothingLogger,
      config: { i18n: { next: { init: { supportedLngs: ['en'] } } } },
      getBrand: () => brand,
      availableBrands: () => [brand.name],
      repository: {
        bundles: {
          listForBrand: async () => [bundle],
          findForLocale: async () => bundle,
          findByUid: async () => null,
          findById: async () => null,
          setDisplayName: writeBundle,
          createBundle: writeBundle,
          reviseBundle: writeBundle,
          setEnabled: writeBundle,
        },
      },
    });
    await translation.bootstrap();
  });

  after(async () => translation.close());

  function formsFixture() {
    const form = { name: 'dataset', configuration };
    const translationCalls: string[] = [];
    const forms = new Forms({
      config: {},
      log: nothingLogger,
      defaultBrand: () => brand,
      vocabulary: {},
      translate: (key: string, brandName: string) => {
        translationCalls.push(key);
        return translation.formDefault(key, brandName);
      },
    } as unknown as FormsInput);
    return { forms, form, translationCalls };
  }

  async function delivery(existing?: Record<string, unknown>) {
    const { forms, form, translationCalls } = formsFixture();
    const input = {
      forms: {
        buildClientFormConfig: forms.buildClientFormConfig.bind(forms),
        getFormByStartingWorkflowStep: () => of(form),
        getForm: async () => form,
        discoverValidationOperations: async () => [],
      },
      recordTypes: { get: () => of({ name: 'dataset' }) },
      workflowSteps: { getFirst: () => of({ name: 'draft' }) },
      prehydrate: { build: () => ({}) },
      loadRecord: async () => ({
        redboxOid: 'sample',
        metaMetadata: { brandId: brand.id, type: 'dataset', form: form.name },
        metadata: existing,
      }),
      canEdit: async () => true,
      fingerprint: async () => 'fingerprint',
    } as unknown as FormDeliveryInput;
    const { data } = await deliverForm(input, {
      brand,
      edit: true,
      recordType: 'dataset',
      oid: existing ? 'sample' : undefined,
      contextVariables: () => ({}),
    });
    return {
      data,
      values: await new DataValueFormConfigVisitor(nothingLogger).start({ form: data }),
      translationCalls,
    };
  }

  const resolved = {
    ...defaults,
    publisher: translations[publisher],
    access: translations[access],
    legacy: translations[legacy.slice(1)],
  };

  it('resolves only marked defaults and preserves literal date-time, text and choice defaults on new records', async () => {
    const { data, values, translationCalls } = await delivery();
    expect(values).to.deep.equal(resolved);
    expect(translationCalls).to.have.members([publisher, access, missing, legacy]);
    expect(data.componentDefinitions[0].component.config?.label).to.equal(label);
  });

  it('delivers stored record answers exactly as received in Edit', async () => {
    const existing = {
      start: '2026-03-04T09:30:00+10:30',
      reference: 'dmpt:stored-answer',
      choice: 'dmpt:historical',
      publisher: label,
      access,
    };
    const { values, translationCalls } = await delivery(existing);
    expect(values).to.deep.equal(existing);
    expect(translationCalls).to.deep.equal([]);
  });

  it('seeds a fresh Preview with resolved defaults and preserves retained sample answers', async () => {
    const { forms } = formsFixture();
    const buildPreview = (sample?: Record<string, unknown>) =>
      forms.buildClientFormConfig(
        configuration,
        'edit',
        [],
        sample,
        undefined,
        brand.name,
        undefined,
        undefined,
        false,
        true,
        { preview: true },
      );
    const sample = { ...resolved, publisher: label };
    const getValues = async (form: Awaited<ReturnType<typeof buildPreview>>) =>
      new DataValueFormConfigVisitor(nothingLogger).start({ form });
    expect(await getValues(await buildPreview())).to.deep.equal(resolved);
    expect(await getValues(await buildPreview(sample))).to.deep.equal(sample);
  });

  it('resolves keys nested in object and array defaults, including repeatable new-entry defaults', async () => {
    const authored = { reference: defaults.reference, nested: [publisher, { access }, missing] };
    const resolved = {
      reference: defaults.reference,
      nested: [translations[publisher], { access: translations[access] }, missing],
    };
    const form = {
      name: 'dataset',
      componentDefinitions: [
        {
          name: 'grouped',
          component: { class: 'GroupComponent', config: { componentDefinitions: [] } },
          model: { class: 'GroupModel', config: { defaultValue: authored } },
        },
        {
          name: 'entries',
          component: {
            class: 'RepeatableComponent',
            config: {
              elementTemplate: {
                name: '',
                component: { class: 'GroupComponent', config: { componentDefinitions: [] } },
                model: { class: 'GroupModel', config: { newEntryValue: authored } },
                layout: { class: 'RepeatableElementLayout' },
              },
            },
          },
          model: { class: 'RepeatableModel' },
        },
      ],
    } satisfies FormConfigFrame;
    const result = await new ConstructFormConfigVisitor(nothingLogger).start({
      data: form,
      formMode: 'edit',
      translate: (key) => translation.formDefault(key, brand.name),
    });
    const [group, repeatable] = result.componentDefinitions;
    expect((group.model?.config as { value: unknown }).value).to.deep.equal(resolved);
    expect(
      (repeatable.component.config as { elementTemplate: { model: { config: { newEntryValue: unknown } } } })
        .elementTemplate.model.config.newEntryValue,
    ).to.deep.equal(resolved);
    expect(form.componentDefinitions[0].model.config?.defaultValue).to.equal(authored);
  });
});
