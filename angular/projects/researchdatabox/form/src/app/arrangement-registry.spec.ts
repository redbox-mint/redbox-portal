import {
  componentCreation,
  createFormDefinition,
  FieldLayoutDefinitionKind,
  FieldModelDefinitionKind,
  FormComponentDefinitionKind,
  KindNameDefaultsMap,
  type FormConfigFrame,
} from '@researchdatabox/sails-ng-common';
import { BsDatepickerModule } from 'ngx-bootstrap/datepicker';
import { createFormAndWaitForReady, createTestbedModule } from './helpers.spec';
import {
  getStaticComponentClassMap,
  getStaticLayoutClassMap,
  getStaticModelClassMap,
} from './static-comp-field.dictionary';

describe('Form Configuration creation palette', () => {
  const defaults = KindNameDefaultsMap.get(FormComponentDefinitionKind);
  const catalog = Object.entries(componentCreation).flatMap(([componentClass, palette]) =>
    palette
      ? [
          {
            componentClass,
            palette,
            modelClass: defaults?.get(componentClass)?.get(FieldModelDefinitionKind),
            layoutClass: defaults?.get(componentClass)?.get(FieldLayoutDefinitionKind),
          },
        ]
      : []
  );

  it('registers all offered components, models and structural layouts in the record renderer', () => {
    const components = getStaticComponentClassMap();
    const models = getStaticModelClassMap();
    const layouts = getStaticLayoutClassMap();
    for (const item of catalog) {
      const specimen = createFormDefinition(catalog, item, 'specimen', 'Example');
      expect(Reflect.get(components, specimen.component.class)).withContext(item.componentClass).toBeDefined();
      expect(Object.hasOwn(layouts, specimen.layout.class)).withContext(item.componentClass).toBeTrue();
      if (specimen.model)
        expect(Reflect.get(models, specimen.model.class)).withContext(item.componentClass).toBeDefined();
    }
  });

  for (const mode of ['edit', 'view']) {
    it(`renders recipe labels and starter names without translation tokens in ${mode} Preview`, async () => {
      const components = getStaticComponentClassMap();
      const declarations = Object.fromEntries(
        catalog.map(({ componentClass }) => [componentClass, Reflect.get(components, componentClass)])
      );
      declarations['TabComponentLayout'] = Reflect.get(getStaticLayoutClassMap(), 'TabLayout');
      const { translationService } = await createTestbedModule({ declarations, imports: { BsDatepickerModule } });
      Object.assign(translationService.translationMap, {
        '@new-tab-label': 'Translated tab',
        '@rich-text-editor-toolbar-heading': 'H2',
        '@rich-text-editor-toolbar-bold': 'Bold',
        '@rich-text-editor-toolbar-italic': 'Italic',
        '@rich-text-editor-toolbar-link': 'Link',
        '@rich-text-editor-toolbar-bullet-list': 'Bullets',
        '@rich-text-editor-toolbar-ordered-list': 'Numbers',
        '@rich-text-editor-toolbar-blockquote': 'Quote',
        '@rich-text-editor-toolbar-table': 'Table',
        '@rich-text-editor-toolbar-undo': 'Undo',
        '@rich-text-editor-toolbar-redo': 'Redo',
      });
      const entries = catalog.filter(item => mode === 'edit' || !item.palette.editOnly);
      const specimens = entries.map((item, index) => {
        const name = 'specimen_' + index;
        const label = item.componentClass === 'TabComponent' ? '@new-tab-label' : 'Example ' + item.palette.name;
        const specimen = createFormDefinition(catalog, item, name, label, 'Read these instructions.');
        const parent = catalog.find(entry => entry.palette.child === item.componentClass);
        if (!parent) return specimen;
        const wrapper = createFormDefinition(catalog, parent, name + '_wrapper', 'Example wrapper');
        wrapper.component.config[item.palette.slots[0]] = [specimen];
        return wrapper;
      });
      const { fixture } = await createFormAndWaitForReady(
        {
          name: 'palette-preview',
          componentDefinitions: specimens as FormConfigFrame['componentDefinitions'],
        },
        {
          oid: 'oid-generated-palette',
          recordType: 'rdmp',
          editMode: mode === 'edit',
          formName: 'default-1.0-draft',
          downloadAndCreateOnInit: false,
        }
      );
      const root: HTMLElement = fixture.nativeElement;
      for (const [index, item] of entries.entries()) {
        const fields = root.querySelectorAll(`[data-form-field="specimen_${index}"]`);
        expect(fields.length).withContext(item.componentClass).toBeGreaterThan(0);
        for (const field of fields) {
          for (const element of field.querySelectorAll(
            'button, [role=tab], h2, h3, legend, label, [aria-label], [title]'
          )) {
            const names = [element.textContent, element.getAttribute('aria-label'), element.getAttribute('title')];
            for (const name of names)
              expect(name?.trim() ?? '')
                .withContext(item.componentClass)
                .not.toMatch(/^@/);
          }
        }
      }
      const buttonNames = Array.from(root.querySelectorAll('button'), button => button.textContent?.trim());
      const starterSections = Array.from(root.querySelectorAll('button')).filter(button =>
        button.textContent?.trim().endsWith('Section 1')
      );
      expect(starterSections.length).toBe(2);
      for (const button of starterSections) expect(button.getClientRects().length).toBeGreaterThan(0);
      expect(buttonNames.some(name => name?.includes('@new-tab-label'))).toBeFalse();
    });
  }
});
