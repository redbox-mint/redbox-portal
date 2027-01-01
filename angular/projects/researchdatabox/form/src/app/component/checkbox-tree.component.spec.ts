import { TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { By } from '@angular/platform-browser';
import { FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { createFormAndWaitForReady, createTestbedModule, DynamicAssetOptions } from '../helpers.spec';
import { CheckboxTreeComponent } from './checkbox-tree.component';
import { VocabTreeService } from '../service/vocab-tree.service';

function renderTree(config: FormConfigFrame, editMode = true, assets?: DynamicAssetOptions) {
  return createFormAndWaitForReady(
    config,
    {
      oid: `oid-generated-${Date.now()}`,
      recordType: 'rdmp',
      editMode,
      formName: 'default-1.0-draft',
      downloadAndCreateOnInit: false,
    },
    undefined,
    assets
  );
}

describe('CheckboxTreeComponent', () => {
  let translations: Record<string, string>;
  const createDeferred = <T>() => {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };

  beforeEach(async () => {
    const { translationService } = await createTestbedModule({
      declarations: {
        CheckboxTreeComponent: CheckboxTreeComponent,
      },
    });
    translations = translationService.translationMap;
  });

  it('should create component', () => {
    const fixture = TestBed.createComponent(CheckboxTreeComponent);
    const component = fixture.componentInstance;
    expect(component).toBeDefined();
  });

  it('renders inline tree and supports leaf-only checkboxes', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'anzsrc',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              label: '<a href="/help">Research &amp; partners</a>',
              inlineVocab: true,
              leafOnly: true,
              treeData: [
                {
                  id: 'root',
                  label: 'Root',
                  value: '01',
                  notation: '01',
                  hasChildren: true,
                  children: [{ id: 'leaf', label: 'Leaf', value: '0101', notation: '0101', hasChildren: false }],
                },
              ],
            },
          },
          model: {
            class: 'CheckboxTreeModel',
            config: {
              value: [],
            },
          },
        },
      ],
    };

    const { fixture } = await renderTree(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('[role="tree"]')?.getAttribute('aria-label')).toBe('Research & partners');
    compiled.querySelector<HTMLElement>('.rb-expander')!.click();
    await fixture.whenStable();

    const checkboxes = compiled.querySelectorAll('input[type="checkbox"]');
    expect(checkboxes.length).toBe(1);
    expect((compiled.textContent ?? '').includes('Leaf')).toBeTrue();
  });

  it('expands fixed choices locally and translates their labels and checkbox names', async () => {
    translations['@fixed-tree-leaf'] = 'Translated tree choice';
    const getChildren = spyOn(TestBed.inject(VocabTreeService), 'getChildren');
    const { fixture } = await renderTree({
      name: 'testing',
      componentDefinitions: [
        {
          name: 'subjects',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              treeData: [
                {
                  id: 'root',
                  label: 'Root',
                  value: 'root',
                  children: [{ id: 'leaf', label: '@fixed-tree-leaf', value: 'leaf' }],
                },
              ],
            },
          },
          model: { class: 'CheckboxTreeModel', config: { value: [] } },
        },
      ],
    });
    const root: HTMLElement = fixture.nativeElement;
    root.querySelector<HTMLElement>('.rb-expander')!.click();
    await fixture.whenStable();
    expect(getChildren).not.toHaveBeenCalled();
    expect(root.querySelector('.rb-tree-label:last-of-type')?.textContent).toContain('Root');
    const checkbox = root.querySelector<HTMLInputElement>('.rb-tree-checkbox')!;
    const leaf = checkbox.closest('[role="treeitem"]')!;
    const labelId = leaf.getAttribute('aria-labelledby');
    expect(checkbox.getAttribute('aria-labelledby')).toBe(labelId);
    expect(checkbox.getAttribute('aria-label')).toBeNull();
    expect(document.getElementById(labelId!)?.textContent?.trim()).toBe('Translated tree choice');
    expect(checkbox.tabIndex).toBe(-1);
    expect(root.querySelector('.rb-expander')?.getAttribute('aria-hidden')).toBe('true');
    expect(root.textContent).toContain('Translated tree choice');
  });

  it('expands parent nodes when their label is clicked instead of toggling the parent checkbox', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'anzsrc',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              inlineVocab: true,
              leafOnly: false,
              treeData: [
                {
                  id: 'root',
                  label: 'Root',
                  value: '01',
                  notation: '01',
                  hasChildren: true,
                  children: [{ id: 'leaf', label: 'Leaf', value: '0101', notation: '0101', hasChildren: false }],
                },
              ],
            },
          },
          model: {
            class: 'CheckboxTreeModel',
            config: {
              value: [],
            },
          },
        },
      ],
    };

    const { fixture } = await renderTree(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const parentLabel = compiled.querySelector('.rb-tree-label') as HTMLLabelElement;
    const parentCheckbox = compiled.querySelector('input[type="checkbox"]') as HTMLInputElement;

    expect(compiled.querySelectorAll('[role="treeitem"]').length).toBe(1);

    parentLabel.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(compiled.querySelectorAll('[role="treeitem"]').length).toBe(2);
    expect(compiled.querySelector('[role="tree"] > [role="treeitem"][aria-level="2"]')?.textContent).toContain('Leaf');
    expect((compiled.textContent ?? '').includes('Leaf')).toBeTrue();
    expect(parentCheckbox.checked).toBeFalse();
  });

  it('renders templated visible labels and updates selected item label value', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'anzsrc',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              inlineVocab: true,
              leafOnly: false,
              labelTemplate: "{{default (split notation '/' -1) notation}} - {{label}}",
              treeData: [
                {
                  id: 'root',
                  label: 'Agricultural biotechnology diagnostics (incl. biosensors)',
                  value: 'https://linked.data.gov.au/def/anzsrc-for/2020/300101',
                  notation: 'https://linked.data.gov.au/def/anzsrc-for/2020/300101',
                  hasChildren: false,
                },
              ],
            },
          },
          model: { class: 'CheckboxTreeModel', config: { value: [] } },
        },
      ],
    };
    const dynamicAssetOptions: DynamicAssetOptions = {
      entries: [
        {
          urlKeyStart: 'http://localhost/default/rdmp/dynamicAsset/formCompiledItems/rdmp/oid-generated-',
          callable: function (keyStr: string, key: (string | number)[], context: any, extra?: any) {
            switch (keyStr) {
              case 'componentDefinitions__0__component__config__labelTemplate':
                return `${String(context?.notation ?? '')
                  .split('/')
                  .at(-1)} - ${context?.label ?? ''}`;
              default:
                throw new Error(`Unknown key: ${keyStr}`);
            }
          },
        },
      ],
    };
    const { fixture, formComponent } = await renderTree(formConfig, true, dynamicAssetOptions);
    const compiled = fixture.nativeElement as HTMLElement;
    expect(
      (compiled.textContent ?? '').includes('300101 - Agricultural biotechnology diagnostics (incl. biosensors)')
    ).toBeTrue();

    const checkbox = compiled.querySelector('input[type="checkbox"]') as HTMLInputElement;
    checkbox.click();
    checkbox.dispatchEvent(new Event('change'));
    await fixture.whenStable();

    const formValue = (formComponent as any).form.value?.anzsrc ?? [];
    expect(formValue.length).toBe(1);
    expect(formValue[0]?.label).toBe('300101 - Agricultural biotechnology diagnostics (incl. biosensors)');
    expect(formValue[0]?.name).toBe(
      'https://linked.data.gov.au/def/anzsrc-for/2020/300101 - 300101 - Agricultural biotechnology diagnostics (incl. biosensors)'
    );
  });

  it('tracks the latest selected checkbox item for form event bindings', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'anzsrc',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              inlineVocab: true,
              leafOnly: false,
              labelTemplate: "{{default (split notation '/' -1) notation}} - {{label}}",
              treeData: [
                {
                  id: 'root',
                  label: 'Agricultural biotechnology diagnostics (incl. biosensors)',
                  value: 'https://linked.data.gov.au/def/anzsrc-for/2020/300101',
                  notation: 'https://linked.data.gov.au/def/anzsrc-for/2020/300101',
                  hasChildren: false,
                },
              ],
            },
          },
          model: { class: 'CheckboxTreeModel', config: { value: [] } },
        },
      ],
    };
    const dynamicAssetOptions: DynamicAssetOptions = {
      entries: [
        {
          urlKeyStart: 'http://localhost/default/rdmp/dynamicAsset/formCompiledItems/rdmp/oid-generated-',
          callable: function (keyStr: string, key: (string | number)[], context: any, extra?: any) {
            switch (keyStr) {
              case 'componentDefinitions__0__component__config__labelTemplate':
                return `${String(context?.notation ?? '')
                  .split('/')
                  .at(-1)} - ${context?.label ?? ''}`;
              default:
                throw new Error(`Unknown key: ${keyStr}`);
            }
          },
        },
      ],
    };
    const { fixture } = await renderTree(formConfig, true, dynamicAssetOptions);
    const compiled = fixture.nativeElement as HTMLElement;
    const component = fixture.debugElement.query(By.directive(CheckboxTreeComponent))
      .componentInstance as CheckboxTreeComponent;

    const checkbox = compiled.querySelector('input[type="checkbox"]') as HTMLInputElement;
    checkbox.click();
    checkbox.dispatchEvent(new Event('change'));
    await fixture.whenStable();

    expect(component.selectedItem()).toEqual(
      jasmine.objectContaining({
        notation: 'https://linked.data.gov.au/def/anzsrc-for/2020/300101',
        label: '300101 - Agricultural biotechnology diagnostics (incl. biosensors)',
      })
    );
  });

  it('does not cascade selection and sets parent indeterminate for selected descendants', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'anzsrc',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              inlineVocab: true,
              leafOnly: false,
              treeData: [
                {
                  id: 'root',
                  label: 'Root',
                  value: '01',
                  notation: '01',
                  hasChildren: true,
                  children: [
                    { id: 'leaf-1', label: 'Leaf 1', value: '0101', notation: '0101', hasChildren: false },
                    { id: 'leaf-2', label: 'Leaf 2', value: '0102', notation: '0102', hasChildren: false },
                  ],
                },
              ],
            },
          },
          model: {
            class: 'CheckboxTreeModel',
            config: {
              value: [],
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await renderTree(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    compiled.querySelector<HTMLElement>('.rb-expander')!.click();
    await fixture.whenStable();

    const checkboxes = compiled.querySelectorAll('input[type="checkbox"]') as NodeListOf<HTMLInputElement>;
    checkboxes[1].click();
    checkboxes[1].dispatchEvent(new Event('change'));
    await fixture.whenStable();

    expect(checkboxes[0].checked).toBeFalse();
    expect(checkboxes[0].indeterminate).toBeTrue();
    const formValue = (formComponent as any).form.value?.anzsrc ?? [];
    expect(formValue.length).toBe(1);
    expect(formValue[0]?.notation).toBe('0101');
  });

  it('applies tree accessibility roles and aria attributes', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'anzsrc',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              inlineVocab: true,
              leafOnly: false,
              treeData: [{ id: 'root', label: 'Root', value: '01', notation: '01', hasChildren: false }],
            },
          },
          model: { class: 'CheckboxTreeModel', config: { value: [] } },
        },
      ],
    };

    const { fixture } = await renderTree(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const tree = compiled.querySelector('[role="tree"]');
    const treeItem = compiled.querySelector('[role="treeitem"]');
    expect(tree).toBeTruthy();
    expect(treeItem?.getAttribute('aria-level')).toBe('1');
    expect(treeItem?.getAttribute('aria-checked')).toBe('false');
  });

  it('supports keyboard navigation and selection', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'anzsrc',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              inlineVocab: true,
              leafOnly: false,
              treeData: [
                { id: 'root-1', label: 'Root 1', value: '01', notation: '01', hasChildren: false },
                { id: 'root-2', label: 'Root 2', value: '02', notation: '02', hasChildren: false },
              ],
            },
          },
          model: { class: 'CheckboxTreeModel', config: { value: [] } },
        },
      ],
    };

    const { fixture } = await renderTree(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const tree = compiled.querySelector('[role="tree"]') as HTMLElement;
    tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
    fixture.detectChanges();
    await fixture.whenStable();

    let activeItem = compiled.querySelector('[role="treeitem"][tabindex="0"]') as HTMLElement;
    expect(activeItem.textContent ?? '').toContain('Root 2');
    expect(document.activeElement).toBe(activeItem);

    tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    fixture.detectChanges();
    await fixture.whenStable();

    const selectedCheckbox = activeItem.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(selectedCheckbox.checked).toBeTrue();
  });

  it('lets View browse the tree while retaining its read-only selection', async () => {
    const selected = [{ notation: 'alpha', label: 'Alpha', name: 'Alpha' }];
    const { fixture, formComponent } = await renderTree(
      {
        name: 'view-tree',
        componentDefinitions: [
          {
            name: 'subjects',
            component: {
              class: 'CheckboxTreeComponent',
              config: {
                leafOnly: false,
                treeData: [
                  {
                    id: 'root',
                    label: 'Root',
                    value: 'root',
                    hasChildren: true,
                    children: [{ id: 'alpha', label: 'Alpha', value: 'alpha' }],
                  },
                ],
              },
            },
            model: { class: 'CheckboxTreeModel', config: { value: selected } },
          },
        ],
      },
      false
    );
    const root = fixture.nativeElement as HTMLElement;
    const branch = root.querySelector<HTMLElement>('[role="treeitem"]')!;
    const press = (item: HTMLElement, key: string) =>
      item.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    press(branch, 'ArrowLeft');
    await fixture.whenStable();
    expect(branch.getAttribute('aria-expanded')).toBe('false');
    press(branch, 'ArrowRight');
    await fixture.whenStable();
    expect(branch.getAttribute('aria-expanded')).toBe('true');

    const leaf = root.querySelector<HTMLElement>('[aria-level="2"]')!;
    const checkbox = leaf.querySelector<HTMLInputElement>('input')!;
    expect(leaf.getAttribute('aria-checked')).toBe('true');
    expect(leaf.getAttribute('aria-posinset')).toBe('1');
    expect(leaf.getAttribute('aria-setsize')).toBe('1');
    expect(checkbox.disabled).toBeTrue();
    checkbox.click();
    leaf.focus();
    press(leaf, ' ');
    press(leaf, 'Enter');
    await fixture.whenStable();
    expect(checkbox.checked).toBeTrue();
    expect(formComponent.form!.controls['subjects'].value).toEqual(selected);
  });

  it('keeps disabled selected nodes checked and prevents keyboard toggling', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'anzsrc',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              inlineVocab: true,
              leafOnly: false,
              treeData: [
                { id: 'legacy', label: 'Legacy', value: '0101', notation: '0101', hasChildren: false, disabled: true },
              ],
            },
          },
          model: {
            class: 'CheckboxTreeModel',
            config: {
              value: [{ notation: '0101', label: 'Legacy', name: '0101 - Legacy' }],
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await renderTree(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const checkbox = compiled.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(checkbox.disabled).toBeTrue();
    expect(checkbox.checked).toBeTrue();

    const tree = compiled.querySelector('[role="tree"]') as HTMLElement;
    tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    fixture.detectChanges();
    await fixture.whenStable();

    const formValue = (formComponent as any).form.value?.anzsrc ?? [];
    expect(formValue.length).toBe(1);
    expect(formValue[0]?.notation).toBe('0101');
  });

  it('does not allow toggling when the field is disabled', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'anzsrc',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              inlineVocab: true,
              leafOnly: false,
              treeData: [{ id: 'active', label: 'Active', value: '0102', notation: '0102', hasChildren: false }],
            },
          },
          model: {
            class: 'CheckboxTreeModel',
            config: {
              value: [],
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await renderTree(formConfig);
    const component = fixture.debugElement.query(By.directive(CheckboxTreeComponent))
      .componentInstance as CheckboxTreeComponent;
    const compiled = fixture.nativeElement as HTMLElement;
    const checkbox = compiled.querySelector('input[type="checkbox"]') as HTMLInputElement;
    const tree = compiled.querySelector('[role="tree"]') as HTMLElement;

    component.setDisabled(true, { emitEvent: false, onlySelf: true });
    fixture.detectChanges();
    await fixture.whenStable();

    expect(component.isDisabled).toBeTrue();
    expect((formComponent as any).form.get('anzsrc')?.disabled).toBeTrue();
    expect(checkbox.disabled).toBeTrue();

    component.onNodeChecked(component.rootNodes[0], true);
    tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    fixture.detectChanges();
    await fixture.whenStable();

    expect((formComponent as any).form.get('anzsrc')?.value).toEqual([]);
  });

  it('shows loading indicator while lazy child nodes are loading', async () => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    const vocabTreeService = TestBed.inject(VocabTreeService);
    const deferred = createDeferred<{ data: Array<Record<string, unknown>>; meta: Record<string, unknown> }>();
    spyOn(vocabTreeService, 'getChildren').and.callFake((_vocabRef: string, parentId?: string) => {
      if (!parentId) {
        return Promise.resolve({
          data: [{ id: 'root', label: 'Root', value: '01', notation: '01', parent: null, hasChildren: true }],
          meta: { vocabularyId: 'v1', parentId: null, total: 1 },
        } as any);
      }
      return deferred.promise as Promise<any>;
    });

    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'anzsrc',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              vocabRef: 'anzsrc-2020-for',
              inlineVocab: false,
              leafOnly: true,
              treeData: [{ id: 'root', label: 'Root', value: '01', notation: '01', hasChildren: true }],
            },
          },
          model: { class: 'CheckboxTreeModel', config: { value: [] } },
        },
      ],
    };

    const { fixture } = await renderTree(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const component = fixture.debugElement.query(By.directive(CheckboxTreeComponent)).componentInstance;
    const expand = spyOn(component, 'toggleExpand').and.callThrough();
    compiled.querySelector<HTMLElement>('.rb-expander')!.click();
    await fixture.whenStable();
    expect((compiled.textContent ?? '').includes('Loading...')).toBeTrue();

    deferred.resolve({
      data: [{ id: 'leaf', label: 'Loaded leaf', value: '0101', notation: '0101', hasChildren: false }],
      meta: { vocabularyId: 'v1', parentId: 'root', total: 1 },
    });
    await expand.calls.mostRecent().returnValue;
    await fixture.whenStable();

    expect((compiled.textContent ?? '').includes('Loading...')).toBeFalse();
    const checkbox = compiled.querySelector<HTMLInputElement>('.rb-tree-checkbox')!;
    expect(document.getElementById(checkbox.getAttribute('aria-labelledby')!)?.textContent?.trim()).toBe('Loaded leaf');
  });

  it('queues overlapping display sync while lazy child nodes are loading', async () => {
    const vocabTreeService = TestBed.inject(VocabTreeService);
    const deferred = createDeferred<{ data: Array<Record<string, unknown>>; meta: Record<string, unknown> }>();
    spyOn(vocabTreeService, 'getChildren').and.callFake((_vocabRef: string, parentId?: string) => {
      if (!parentId) {
        return Promise.resolve({
          data: [{ id: 'root', label: 'Root', value: '01', notation: '01', parent: null, hasChildren: true }],
          meta: { vocabularyId: 'v1', parentId: null, total: 1 },
        } as any);
      }
      return deferred.promise as Promise<any>;
    });

    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'anzsrc',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              vocabRef: 'anzsrc-2020-for',
              inlineVocab: false,
              leafOnly: true,
            },
          },
          model: {
            class: 'CheckboxTreeModel',
            config: {
              value: [],
            },
          },
        },
      ],
    };

    const { fixture, formComponent } = await renderTree(formConfig);
    const component = fixture.debugElement.query(By.directive(CheckboxTreeComponent))
      .componentInstance as CheckboxTreeComponent;
    const control = (formComponent as any).form.get('anzsrc');

    control.setValue([{ notation: '0101', label: 'Leaf 1', name: '0101 - Leaf 1', genealogy: ['01'] }], {
      emitEvent: false,
    });
    const firstSync = component.syncDisplayFromModel();
    await Promise.resolve();
    control.setValue([{ notation: '0102', label: 'Leaf 2', name: '0102 - Leaf 2', genealogy: ['01'] }], {
      emitEvent: false,
    });
    const secondSync = component.syncDisplayFromModel();

    deferred.resolve({
      data: [
        { id: 'leaf-1', label: 'Leaf 1', value: '0101', notation: '0101', parent: 'root', hasChildren: false },
        { id: 'leaf-2', label: 'Leaf 2', value: '0102', notation: '0102', parent: 'root', hasChildren: false },
      ],
      meta: { vocabularyId: 'v1', parentId: 'root', total: 2 },
    });
    await firstSync;
    await secondSync;
    fixture.detectChanges();
    await fixture.whenStable();

    const checkboxes = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('input[type="checkbox"]')
    ) as HTMLInputElement[];
    expect(checkboxes.length).toBe(2);
    expect(checkboxes[0].checked).toBeFalse();
    expect(checkboxes[1].checked).toBeTrue();
  });

  it('handles empty vocabulary response without errors', async () => {
    const vocabTreeService = TestBed.inject(VocabTreeService);
    spyOn(vocabTreeService, 'getChildren').and.resolveTo({
      data: [],
      meta: { vocabularyId: 'v1', parentId: null, total: 0 },
    });

    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'anzsrc',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              vocabRef: 'anzsrc-2020-for',
              inlineVocab: false,
              leafOnly: true,
            },
          },
          model: { class: 'CheckboxTreeModel', config: { value: [] } },
        },
      ],
    };

    const { fixture } = await renderTree(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelectorAll('[role="treeitem"]').length).toBe(0);
    expect((compiled.textContent ?? '').includes('Unable to load vocabulary tree.')).toBeFalse();
  });

  it('hydrates selected vocab paths from loaded children without expandPath when genealogy is available', async () => {
    const vocabTreeService = TestBed.inject(VocabTreeService);
    const getChildren = spyOn(vocabTreeService, 'getChildren').and.callFake((_vocabRef: string, parentId?: string) => {
      if (!parentId) {
        return Promise.resolve({
          data: [
            {
              id: 'root',
              label: 'Root',
              value: '08',
              notation: 'https://linked.data.gov.au/def/anzsrc-for/2020/08',
              parent: null,
              hasChildren: true,
            },
          ],
          meta: { vocabularyId: 'v1', parentId: null, total: 1 },
        } as any);
      }
      if (parentId === 'root') {
        return Promise.resolve({
          data: [
            {
              id: 'leaf',
              label: 'Leaf',
              value: '0801',
              notation: 'https://linked.data.gov.au/def/anzsrc-for/2020/0801',
              parent: 'root',
              hasChildren: false,
            },
            {
              id: 'sibling',
              label: 'Sibling',
              value: '0802',
              notation: 'https://linked.data.gov.au/def/anzsrc-for/2020/0802',
              parent: 'root',
              hasChildren: false,
            },
          ],
          meta: { vocabularyId: 'v1', parentId: 'root', total: 2 },
        } as any);
      }
      return Promise.resolve({ data: [], meta: { vocabularyId: 'v1', parentId: parentId ?? null, total: 0 } } as any);
    });
    const expandPath = spyOn(vocabTreeService, 'expandPath').and.rejectWith(
      new Error('expandPath should not be called')
    );

    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'anzsrc',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              vocabRef: 'anzsrc-2020-for',
              inlineVocab: false,
              leafOnly: true,
            },
          },
          model: {
            class: 'CheckboxTreeModel',
            config: {
              value: [
                {
                  notation: '0801',
                  label: 'Leaf',
                  name: '0801 - Leaf',
                  genealogy: ['https://linked.data.gov.au/def/anzsrc-for/2020/08'],
                },
              ],
            },
          },
        },
      ],
    };

    const { fixture } = await renderTree(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    expect(expandPath).not.toHaveBeenCalled();
    expect(getChildren).toHaveBeenCalledWith('anzsrc-2020-for');
    expect(getChildren).toHaveBeenCalledWith('anzsrc-2020-for', 'root');
    expect(compiled.querySelectorAll('[role="treeitem"]').length).toBe(3);
    expect((compiled.textContent ?? '').includes('Leaf')).toBeTrue();
    expect((compiled.textContent ?? '').includes('Sibling')).toBeTrue();
  });

  it('matches selected shorthand notations against loaded URI nodes without rescanning selections', async () => {
    const vocabTreeService = TestBed.inject(VocabTreeService);
    spyOn(vocabTreeService, 'getChildren').and.callFake((_vocabRef: string, parentId?: string) => {
      if (!parentId) {
        return Promise.resolve({
          data: [
            {
              id: 'root',
              label: 'Root',
              value: '08',
              notation: 'https://linked.data.gov.au/def/anzsrc-for/2020/08',
              parent: null,
              hasChildren: true,
            },
          ],
          meta: { vocabularyId: 'v1', parentId: null, total: 1 },
        } as any);
      }
      if (parentId === 'root') {
        return Promise.resolve({
          data: [
            {
              id: 'leaf',
              label: 'Leaf',
              value: '0801',
              notation: 'https://linked.data.gov.au/def/anzsrc-for/2020/0801',
              parent: 'root',
              hasChildren: false,
            },
          ],
          meta: { vocabularyId: 'v1', parentId: 'root', total: 1 },
        } as any);
      }
      return Promise.resolve({ data: [], meta: { vocabularyId: 'v1', parentId: parentId ?? null, total: 0 } } as any);
    });
    spyOn(vocabTreeService, 'expandPath').and.resolveTo({
      data: {
        '0801': [
          {
            id: 'root',
            label: 'Root',
            value: '08',
            notation: 'https://linked.data.gov.au/def/anzsrc-for/2020/08',
            parent: null,
            hasChildren: true,
            children: [
              {
                id: 'leaf',
                label: 'Leaf',
                value: '0801',
                notation: 'https://linked.data.gov.au/def/anzsrc-for/2020/0801',
                parent: 'root',
                hasChildren: false,
              },
            ],
          },
          {
            id: 'leaf',
            label: 'Leaf',
            value: '0801',
            notation: 'https://linked.data.gov.au/def/anzsrc-for/2020/0801',
            parent: 'root',
            hasChildren: false,
          },
        ],
      },
      meta: { vocabularyId: 'v1', notations: ['0801'] },
    } as any);

    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'anzsrc',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              vocabRef: 'anzsrc-2020-for',
              inlineVocab: false,
              leafOnly: true,
            },
          },
          model: {
            class: 'CheckboxTreeModel',
            config: {
              value: [
                {
                  notation: '0801',
                  label: 'Leaf',
                  name: '0801 - Leaf',
                },
              ],
            },
          },
        },
      ],
    };

    const { fixture } = await renderTree(formConfig);
    const component = fixture.debugElement.query(By.directive(CheckboxTreeComponent))
      .componentInstance as CheckboxTreeComponent;

    const rootNode = component.rootNodes[0];
    expect(rootNode).toBeDefined();
    expect(component.isSelected(rootNode)).toBeFalse();

    await component.toggleExpand(rootNode, 1);
    fixture.detectChanges();
    await fixture.whenStable();

    const leafNode = component.rootNodes[0]?.children?.[0];
    expect(leafNode).toBeDefined();
    expect(component.isSelected(leafNode!)).toBeTrue();
  });

  it('uses expandPath when selected values do not include genealogy', async () => {
    const vocabTreeService = TestBed.inject(VocabTreeService);
    const getChildren = spyOn(vocabTreeService, 'getChildren').and.resolveTo({
      data: [{ id: 'root', label: 'Root', value: '08', notation: '08', parent: null, hasChildren: true }],
      meta: { vocabularyId: 'v1', parentId: null, total: 1 },
    } as any);
    const expandPath = spyOn(vocabTreeService, 'expandPath').and.resolveTo({
      data: {
        '0801': [
          {
            id: 'root',
            label: 'Root',
            value: '08',
            notation: '08',
            parent: null,
            hasChildren: true,
            children: [
              { id: 'leaf', label: 'Leaf', value: '0801', notation: '0801', parent: 'root', hasChildren: false },
            ],
          },
          { id: 'leaf', label: 'Leaf', value: '0801', notation: '0801', parent: 'root', hasChildren: false },
        ],
      },
      meta: { vocabularyId: 'v1', notations: ['0801'] },
    });

    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'anzsrc',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              vocabRef: 'anzsrc-2020-for',
              inlineVocab: false,
              leafOnly: true,
            },
          },
          model: {
            class: 'CheckboxTreeModel',
            config: {
              value: [
                {
                  notation: '0801',
                  label: 'Leaf',
                  name: '0801 - Leaf',
                },
              ],
            },
          },
        },
      ],
    };

    const { fixture } = await renderTree(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    expect(expandPath).toHaveBeenCalledOnceWith('anzsrc-2020-for', ['0801']);
    expect(getChildren).toHaveBeenCalledWith('anzsrc-2020-for');
    expect(compiled.querySelectorAll('[role="treeitem"]').length).toBe(2);
    expect((compiled.textContent ?? '').includes('Leaf')).toBeTrue();
  });

  it('deduplicates duplicate node ids in inline tree data', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'anzsrc',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              inlineVocab: true,
              leafOnly: false,
              treeData: [
                { id: 'dup', label: 'First', value: '01', notation: '01', hasChildren: false },
                { id: 'dup', label: 'Second', value: '02', notation: '02', hasChildren: false },
              ],
            },
          },
          model: { class: 'CheckboxTreeModel', config: { value: [] } },
        },
      ],
    };

    const { fixture } = await renderTree(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const treeItems = compiled.querySelectorAll('[role="treeitem"]');
    expect(treeItems.length).toBe(1);
    expect(treeItems[0].textContent ?? '').toContain('First');
  });

  it('renders very large sibling lists', async () => {
    const treeData = Array.from({ length: 250 }).map((_, index) => ({
      id: `node-${index}`,
      label: `Node ${index}`,
      value: `${index}`,
      notation: `${index}`,
      hasChildren: false,
    }));
    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'anzsrc',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              inlineVocab: true,
              leafOnly: false,
              treeData,
            },
          },
          model: { class: 'CheckboxTreeModel', config: { value: [] } },
        },
      ],
    };

    const { fixture } = await renderTree(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelectorAll('[role="treeitem"]').length).toBe(250);
  });

  it('shows error state when lazy loading root nodes fails', async () => {
    const vocabTreeService = TestBed.inject(VocabTreeService);
    spyOn(vocabTreeService, 'getChildren').and.rejectWith(new Error('Failed to load children'));

    const formConfig: FormConfigFrame = {
      name: 'testing',
      componentDefinitions: [
        {
          name: 'anzsrc',
          component: {
            class: 'CheckboxTreeComponent',
            config: {
              vocabRef: 'anzsrc-2020-for',
              inlineVocab: false,
              leafOnly: true,
            },
          },
          model: { class: 'CheckboxTreeModel', config: { value: [] } },
        },
      ],
    };

    const { fixture } = await renderTree(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    expect((compiled.textContent ?? '').includes('Failed to load children')).toBeTrue();
  });
});
