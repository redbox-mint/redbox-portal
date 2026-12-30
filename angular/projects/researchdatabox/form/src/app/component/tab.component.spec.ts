import { PreviewSample } from '../preview-sample';
import {
  FormConfigFrame,
  KeyValueStringNested,
  KeyValueStringProperty,
  TabFieldComponentConfigFrame,
  TabFieldLayoutConfigFrame,
} from '@researchdatabox/sails-ng-common';
import { SimpleInputComponent } from './simple-input.component';
import { ContentComponent } from './content.component';
import { TabNavButtonComponent } from './tab-nav-button.component';
import { createFormAndWaitForReady, createTestbedModule } from '../helpers.spec';
import { TestBed } from '@angular/core/testing';
import { TabComponent, TabContentComponent, TabSelectionErrorType } from './tab.component';
import { FormService } from '../form.service';

let formConfig: FormConfigFrame;
let formConfigNoSelectedTab: FormConfigFrame;
let formConfigWithMinimalLayout: FormConfigFrame;

describe('TabComponent', () => {
  beforeEach(async () => {
    await createTestbedModule({
      declarations: {
        'SimpleInputComponent,': SimpleInputComponent,
        TabComponent,
        ContentComponent,
        TabNavButtonComponent,
      },
    });

    formConfig = {
      name: 'testing',
      debugValue: false,
      domElementType: 'form',
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'main_tab',
          layout: {
            class: 'TabLayout',
            config: {
              // layout-specific config goes here
              hostCssClasses: 'd-flex align-items-start',
              buttonSectionCssClass: 'nav flex-column nav-pills me-5',
              tabPaneCssClass: 'tab-pane fade',
              tabPaneActiveCssClass: 'active show',
            },
          },
          component: {
            class: 'TabComponent',
            config: {
              hostCssClasses: 'tab-content',
              tabs: [
                {
                  name: 'tab1',
                  layout: {
                    class: 'TabContentLayout',
                    config: {
                      buttonLabel: 'Tab 1',
                    },
                  },
                  component: {
                    class: 'TabContentComponent',
                    config: {
                      componentDefinitions: [
                        {
                          name: 'textfield_1',
                          model: {
                            class: 'SimpleInputModel',
                            config: {
                              value: 'Hello from Tab 1!',
                            },
                          },
                          component: {
                            class: 'SimpleInputComponent',
                          },
                        },
                      ],
                    },
                  },
                },
                {
                  name: 'tab2',
                  layout: {
                    class: 'TabContentLayout',
                    config: {
                      buttonLabel: 'Tab 2',
                    },
                  },
                  component: {
                    class: 'TabContentComponent',
                    config: {
                      selected: true,
                      componentDefinitions: [
                        {
                          name: 'textfield_2',
                          model: {
                            class: 'SimpleInputModel',
                            config: {
                              value: 'Hello from Tab 2!',
                            },
                          },
                          component: {
                            class: 'SimpleInputComponent',
                          },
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
    formConfigNoSelectedTab = {
      name: 'testing',
      debugValue: false,
      domElementType: 'form',
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'main_tab',
          layout: {
            class: 'TabLayout',
            config: {
              // layout-specific config goes here
              hostCssClasses: 'd-flex align-items-start',
              buttonSectionCssClass: 'nav flex-column nav-pills me-5',
              tabPaneCssClass: 'tab-pane fade',
              tabPaneActiveCssClass: 'active show',
            },
          },
          component: {
            class: 'TabComponent',
            config: {
              hostCssClasses: 'tab-content',
              tabs: [
                {
                  name: 'tab1',
                  layout: {
                    class: 'TabContentLayout',
                    config: {
                      buttonLabel: 'Tab 1',
                    },
                  },
                  component: {
                    class: 'TabContentComponent',
                    config: {
                      componentDefinitions: [
                        {
                          name: 'textfield_1',
                          model: {
                            class: 'SimpleInputModel',
                            config: {
                              value: 'Hello from Tab 1!',
                            },
                          },
                          component: {
                            class: 'SimpleInputComponent',
                          },
                        },
                      ],
                    },
                  },
                },
                {
                  name: 'tab2',
                  layout: {
                    class: 'TabContentLayout',
                    config: {
                      buttonLabel: 'Tab 2',
                    },
                  },
                  component: {
                    class: 'TabContentComponent',
                    config: {
                      componentDefinitions: [
                        {
                          name: 'textfield_2',
                          model: {
                            class: 'SimpleInputModel',
                            config: {
                              value: 'Hello from Tab 2!',
                            },
                          },
                          component: {
                            class: 'SimpleInputComponent',
                          },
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

    formConfigWithMinimalLayout = {
      name: 'testing-minimal-layout',
      componentDefinitions: [
        {
          name: 'main_tab',
          layout: {
            class: 'TabLayout',
          },
          component: {
            class: 'TabComponent',
            config: {
              tabs: [
                {
                  name: 'tab1',
                  layout: {
                    class: 'TabContentLayout',
                    config: {
                      buttonLabel: 'Tab 1',
                    },
                  },
                  component: {
                    class: 'TabContentComponent',
                    config: {
                      selected: true,
                      componentDefinitions: [],
                    },
                  },
                },
              ],
            },
          },
        },
      ],
    };
  });

  afterEach(() => {
    const url = new URL(window.location.href);
    url.search = '';
    window.history.replaceState({}, '', url.toString());
  });

  it('includes text entered inside the tab in the Preview sample', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady(structuredClone(formConfig));
    formComponent['previewAnswers'] = new PreviewSample({ untouched: 'Hidden for this role' });
    const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
      '[data-form-field="textfield_2"] input'
    )!;
    input.value = 'Answer from the tab';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();

    expect(formComponent['readPreviewSample']()).toEqual(
      jasmine.objectContaining({
        untouched: 'Hidden for this role',
        textfield_2: 'Answer from the tab',
      })
    );
  });

  it('retains an answer when a conditional tab field is enabled and then disabled again', async () => {
    const config = structuredClone(formConfig);
    const tab = (config.componentDefinitions![0].component!.config as TabFieldComponentConfigFrame).tabs![1];
    const [field] = tab.component!.config!.componentDefinitions!;
    field.model!.config!.disabled = true;
    const { fixture, formComponent } = await createFormAndWaitForReady(config);
    formComponent['previewAnswers'] = new PreviewSample({ textfield_2: 'Existing answer' });
    const control = formComponent.form!.controls['textfield_2'];
    control.disable();
    expect(formComponent['readPreviewSample']()['textfield_2']).toBe('Existing answer');

    control.enable();
    const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
      '[data-form-field="textfield_2"] input'
    )!;
    input.value = 'Entered while enabled';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    control.disable();
    await fixture.whenStable();

    expect(formComponent['readPreviewSample']()['textfield_2']).toBe('Entered while enabled');
  });

  it('should create component', () => {
    let fixture = TestBed.createComponent(TabComponent);
    let component = fixture.componentInstance;
    expect(component).toBeDefined();
  });

  it('initializes without a selected tab when tabs are omitted', async () => {
    const config: FormConfigFrame = {
      name: 'empty',
      componentDefinitions: [{ name: 'main_tab', component: { class: 'TabComponent', config: {} } }],
    };
    const { formComponent } = await createFormAndWaitForReady(config);
    const tab = formComponent.componentDefArr[0].component;
    if (!(tab instanceof TabComponent)) throw new Error('Expected a tab component');
    expect(tab.tabs).toEqual([]);
    expect(tab.selectedTabId).toBeNull();
    expect(tab.formFieldCompMapEntries).toEqual([]);
  });

  it('retains the original index of an unnamed tab after authorization pruning', async () => {
    const component = formConfig.componentDefinitions?.[0].component;
    if (component?.class !== 'TabComponent' || !component.config?.tabs) throw new Error('Expected configured tabs');
    const [pruned, retained] = component.config.tabs;
    // Authorization leaves an empty placeholder at the original position.
    Reflect.deleteProperty(pruned, 'component');
    retained.name = '';
    const { formComponent } = await createFormAndWaitForReady(formConfig);
    const tab = formComponent.componentDefArr[0].component;
    if (!(tab instanceof TabComponent)) throw new Error('Expected a tab component');
    expect(tab.tabs.length).toBe(1);
    expect(tab.selectedTabId).toBe('1');
    expect(tab.formFieldCompMapEntries[0].lineagePaths?.formConfig).toEqual([
      'componentDefinitions',
      0,
      'component',
      'config',
      'tabs',
      1,
    ]);
  });

  it('should render the tab with a text field component', async () => {
    // act
    const { fixture } = await createFormAndWaitForReady(formConfig);
    // assert text field component is rendered with name 'textfield_1'
    const compiled = fixture.nativeElement as HTMLElement;
    let inputElements = compiled.querySelectorAll('input[type="text"]');
    expect(inputElements).toHaveSize(2);

    // Check a sample lineage path
    const tab = fixture.componentInstance.componentDefArr[0].component as TabComponent;
    expect(tab.formFieldCompMapEntries.length).toBe(2);

    // tab1 content
    const tabContent1 = tab.formFieldCompMapEntries[0].component as TabContentComponent;
    expect(tabContent1.formFieldCompMapEntries.length).toBe(1);

    // tab2 content textfield_2
    const tabContent2 = tab.formFieldCompMapEntries[1].component as TabContentComponent;
    expect(tabContent2.formFieldCompMapEntries.length).toBe(1);
    expect(tabContent2?.formFieldCompMapEntries[0]?.lineagePaths).toEqual({
      angularComponents: ['main_tab', 'tab2', 'textfield_2'],
      angularComponentsJsonPointer: '/main_tab/tab2/textfield_2',
      layout: ['main_tab-layout', 'tab2-layout', 'textfield_2-layout'],
      layoutJsonPointer: '/main_tab-layout/tab2-layout/textfield_2-layout',
      dataModel: ['textfield_2'],
      formConfig: [
        'componentDefinitions',
        0,
        'component',
        'config',
        'tabs',
        1,
        'component',
        'config',
        'componentDefinitions',
        0,
      ],
    });
  });

  it('gives preview tab content a heading under the preview document title', async () => {
    spyOnProperty(TestBed.inject(FormService), 'isDraftPreview').and.returnValue(true);
    const { fixture } = await createFormAndWaitForReady(formConfig);
    const root: HTMLElement = fixture.nativeElement;

    expect(root.querySelector('#tab2-tab-content h2.visually-hidden')?.textContent).toBe('Tab 2');
  });

  // check if the tab component's css classes are applied correctly
  it('should apply the correct CSS classes to the tab component', async () => {
    const { fixture, componentDefinitions } = await createFormAndWaitForReady(formConfig);

    if (!componentDefinitions?.component) {
      throw new Error('Component definition is not defined');
    }

    const compiled = fixture.nativeElement as HTMLElement;

    const tabConfig = componentDefinitions?.component?.config as TabFieldComponentConfigFrame;
    const tabLayoutConfig = componentDefinitions?.layout?.config as TabFieldLayoutConfigFrame;
    expect(tabConfig).toBeDefined();

    // Get the element with the tab's id equal to the `formConfig.componentDefinitions[0].name`
    const mainTabElement = compiled.querySelector(`#${componentDefinitions.name}`);
    expect(mainTabElement).toBeTruthy();
    expect(tabLayoutConfig.hostCssClasses).toBeDefined();

    // check styles exists with the caveat that Angular treats the space delimited classes as sets and therefore the order of class names are not guaranteed.
    // Convert the class list to an array using space as a delimiter, then check if the elements match the expected classes.
    let classList = splitClasses(mainTabElement?.className);
    let expectedClasses = splitClasses(tabLayoutConfig.hostCssClasses);
    // check if all expected classes are present in the class list
    expectedClasses.forEach((expectedClass: string) => {
      expect(classList).toContain(expectedClass);
    });
    // query with 'role="tablist"' to find the button section
    const buttonContainerElement = compiled.querySelector('[role="tablist"]');
    expect(buttonContainerElement).toBeTruthy();
    classList = splitClasses(buttonContainerElement?.className);
    expectedClasses = splitClasses(tabLayoutConfig.buttonSectionCssClass);
    // check if all expected classes are present in the class list
    expectedClasses.forEach((expectedClass: string) => {
      expect(classList).toContain(expectedClass);
    });
    const tabContentContainerElement = compiled.querySelector(`#${componentDefinitions.name}_tab-content`);
    expect(tabContentContainerElement).toBeTruthy();
    classList = splitClasses(tabContentContainerElement?.className);
    expectedClasses = splitClasses(tabConfig.hostCssClasses);
    // check if all expected classes are present in the class list
    expectedClasses.forEach((expectedClass: string) => {
      expect(classList).toContain(expectedClass);
    });
  });

  it('should apply tab layout convention defaults when config is minimal', async () => {
    const { fixture } = await createFormAndWaitForReady(formConfigWithMinimalLayout);
    const compiled = fixture.nativeElement as HTMLElement;
    const tabShell = compiled.querySelector('.rb-form-tab-shell');
    const navWrapper = compiled.querySelector('.rb-form-tab-nav-wrapper');
    const panelWrapper = compiled.querySelector('.rb-form-tab-panel-wrapper');
    const nav = compiled.querySelector('[role=\"tablist\"]');
    expect(tabShell).toBeTruthy();
    expect(navWrapper).toBeTruthy();
    expect(panelWrapper).toBeTruthy();
    expect(nav).toBeTruthy();
    expect(nav?.getAttribute('aria-orientation')).toBe('vertical');
  });

  it('should select the last tab with an "selected" equal to true on init and do the same on the new tab selected', async () => {
    const { fixture, formComponent, componentDefinitions } = await createFormAndWaitForReady(formConfig);
    if (!componentDefinitions?.component) {
      throw new Error('Component definition is not defined');
    }

    const compiled = fixture.nativeElement as HTMLElement;

    const tabConfig = componentDefinitions?.component?.config as TabFieldComponentConfigFrame;
    expect(tabConfig).toBeDefined();

    const tabSelected = tabConfig.tabs?.find(tab => tab.component.config?.selected);
    expect(tabSelected).toBeDefined();
    expect(tabSelected?.name).toBe('tab2');

    // check if the second tab is selected
    const secondTabButton = compiled.querySelector(`#tab2-tab-button`);
    expect(secondTabButton).toBeTruthy();
    let classList = secondTabButton?.className.split(' ') || [];
    expect(classList).toContain('active');

    // check if aria-selected is set to true
    expect(secondTabButton?.getAttribute('aria-selected')).toBe('true');
  });

  it('should have selectedTabId correctly set on initial load', async () => {
    const { formComponent, componentDefinitions } = await createFormAndWaitForReady(formConfig);
    if (!componentDefinitions?.component) {
      throw new Error('Component definition is not defined');
    }

    const mainTabDef = formComponent.getComponentDefByName('main_tab');
    expect(mainTabDef).toBeDefined();
    if (mainTabDef === undefined) {
      throw new Error('Main tab component is not defined');
    }

    const mainTab = mainTabDef.component as TabComponent;

    // Verify that selectedTabId is set correctly after initialization
    expect(mainTab.selectedTabId).toBe('tab2');
    expect(mainTab.activeTabId).toBe('tab2');
  });

  it('should select the tab named by the focusTabId request parameter', async () => {
    const url = new URL(window.location.href);
    url.search = '?focusTabId=tab1';
    window.history.replaceState({}, '', url.toString());

    const { fixture, formComponent, componentDefinitions } = await createFormAndWaitForReady(formConfig);
    if (!componentDefinitions?.component) {
      throw new Error('Component definition is not defined');
    }

    const mainTabDef = formComponent.getComponentDefByName('main_tab');
    expect(mainTabDef).toBeDefined();
    if (mainTabDef === undefined) {
      throw new Error('Main tab component is not defined');
    }

    const mainTab = mainTabDef.component as TabComponent;
    expect(mainTab.selectedTabId).toBe('tab1');
    expect(mainTab.activeTabId).toBe('tab1');

    const compiled = fixture.nativeElement as HTMLElement;
    const tab1Button = compiled.querySelector('#tab1-tab-button');
    const tab2Button = compiled.querySelector('#tab2-tab-button');
    expect(tab1Button?.classList).toContain('active');
    expect(tab1Button?.getAttribute('aria-selected')).toBe('true');
    expect(tab2Button?.classList).not.toContain('active');
    expect(tab2Button?.getAttribute('aria-selected')).toBe('false');
  });

  it('should fall back to configured selected tab when focusTabId is invalid', async () => {
    const url = new URL(window.location.href);
    url.search = '?focusTabId=unknown-tab';
    window.history.replaceState({}, '', url.toString());

    const { formComponent, componentDefinitions } = await createFormAndWaitForReady(formConfig);
    if (!componentDefinitions?.component) {
      throw new Error('Component definition is not defined');
    }

    const mainTabDef = formComponent.getComponentDefByName('main_tab');
    expect(mainTabDef).toBeDefined();
    if (mainTabDef === undefined) {
      throw new Error('Main tab component is not defined');
    }

    const mainTab = mainTabDef.component as TabComponent;
    expect(mainTab.selectedTabId).toBe('tab2');
    expect(mainTab.activeTabId).toBe('tab2');
  });

  it('should mark non-selected tabs as inactive on initial load', async () => {
    const { fixture, componentDefinitions } = await createFormAndWaitForReady(formConfig);
    if (!componentDefinitions?.component) {
      throw new Error('Component definition is not defined');
    }

    const compiled = fixture.nativeElement as HTMLElement;

    // Check that the first tab button does NOT have the 'active' class
    const firstTabButton = compiled.querySelector(`#tab1-tab-button`);
    expect(firstTabButton).toBeTruthy();
    const classList = firstTabButton?.className.split(' ') || [];
    expect(classList).not.toContain('active');

    // Check that aria-selected is set to false for non-selected tab
    expect(firstTabButton?.getAttribute('aria-selected')).toBe('false');

    // Check that the second tab IS active
    const secondTabButton = compiled.querySelector(`#tab2-tab-button`);
    expect(secondTabButton).toBeTruthy();
    const secondClassList = secondTabButton?.className.split(' ') || [];
    expect(secondClassList).toContain('active');
    expect(secondTabButton?.getAttribute('aria-selected')).toBe('true');
  });

  it('should have all tab buttons rendered on initial load', async () => {
    const { fixture, componentDefinitions } = await createFormAndWaitForReady(formConfig);
    if (!componentDefinitions?.component) {
      throw new Error('Component definition is not defined');
    }

    const compiled = fixture.nativeElement as HTMLElement;
    const tabConfig = componentDefinitions?.component?.config as TabFieldComponentConfigFrame;

    // Verify all tab buttons are rendered
    const tabButtons = compiled.querySelectorAll('[role="tab"]');
    expect(tabButtons.length).toBe(tabConfig.tabs?.length || 0);

    // Verify each button has correct attributes
    tabConfig.tabs?.forEach(tab => {
      const button = compiled.querySelector(`#${tab.name}-tab-button`);
      expect(button).toBeTruthy();
      expect(button?.getAttribute('role')).toBe('tab');
      expect(button?.getAttribute('aria-controls')).toBe(`${tab.name}-tab-content`);
    });
  });

  it('should have exactly one tab selected despite no "selected" property on initial load', async () => {
    const { fixture, componentDefinitions } = await createFormAndWaitForReady(formConfigNoSelectedTab);
    if (!componentDefinitions?.component) {
      throw new Error('Component definition is not defined');
    }

    const compiled = fixture.nativeElement as HTMLElement;

    // Count active tab buttons
    const activeTabButtons = compiled.querySelectorAll('[role="tab"].active');
    expect(activeTabButtons.length).toBe(1);

    // Count tabs with aria-selected="true"
    const selectedTabs = compiled.querySelectorAll('[role="tab"][aria-selected="true"]');
    expect(selectedTabs.length).toBe(1);

    // Verify it's the correct tab
    expect(activeTabButtons[0].getAttribute('id')).toBe('tab1-tab-button');
  });

  it('should have exactly one tab selected on initial load', async () => {
    const { fixture, componentDefinitions } = await createFormAndWaitForReady(formConfig);
    if (!componentDefinitions?.component) {
      throw new Error('Component definition is not defined');
    }

    const compiled = fixture.nativeElement as HTMLElement;

    // Count active tab buttons
    const activeTabButtons = compiled.querySelectorAll('[role="tab"].active');
    expect(activeTabButtons.length).toBe(1);

    // Count tabs with aria-selected="true"
    const selectedTabs = compiled.querySelectorAll('[role="tab"][aria-selected="true"]');
    expect(selectedTabs.length).toBe(1);

    // Verify it's the correct tab
    expect(activeTabButtons[0].getAttribute('id')).toBe('tab2-tab-button');
  });

  for (const orientation of ['vertical', 'horizontal'] as const) {
    it(`moves focus in the ${orientation} tab list without selecting until activation`, async () => {
      const config = structuredClone(formConfig);
      const layout = config.componentDefinitions![0].layout!.config as TabFieldLayoutConfigFrame;
      layout.buttonSectionAriaOrientation = orientation;
      const { fixture } = await createFormAndWaitForReady(config);
      const root: HTMLElement = fixture.nativeElement;
      const list = root.querySelector('[role="tablist"]')!;
      const [first, second] = list.querySelectorAll<HTMLButtonElement>('[role="tab"]');
      const press = (key: string) =>
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

      expect(list.getAttribute('aria-orientation')).toBe(orientation);
      expect([first.tabIndex, second.tabIndex]).toEqual([-1, 0]);
      second.focus();
      expect(press(orientation === 'vertical' ? 'ArrowRight' : 'ArrowDown')).toBeTrue();
      expect(document.activeElement).toBe(second);
      expect(press(orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight')).toBeFalse();
      expect(document.activeElement).toBe(first);
      expect(press(orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft')).toBeFalse();
      expect(document.activeElement).toBe(second);
      press('Home');
      expect(document.activeElement).toBe(first);
      press('End');
      expect(document.activeElement).toBe(second);
      press('Home');
      expect([first.tabIndex, second.tabIndex]).toEqual([-1, 0]);
      expect(second.getAttribute('aria-selected')).toBe('true');
      expect(press('Tab')).toBeTrue();
      expect(document.activeElement).toBe(second);

      // A native button activates via click for Enter and Space as well as pointer input.
      first.click();
      fixture.detectChanges();
      expect([first.tabIndex, second.tabIndex]).toEqual([0, -1]);
      expect(first.getAttribute('aria-selected')).toBe('true');
      expect(root.querySelector('#tab1-tab-content[role="tabpanel"]')?.getAttribute('aria-labelledby')).toBe(first.id);
    });
  }

  for (const previousAvailable of [false, true]) {
    it(`adds a Tab stop only to the selected content-only panel (Previous available: ${previousAvailable})`, async () => {
      const config = structuredClone(formConfig);
      const tabs = (config.componentDefinitions![0].component.config as TabFieldComponentConfigFrame).tabs!;
      const contentOnly = tabs[previousAvailable ? 1 : 0];
      tabs.forEach(tab => {
        tab.component.config!.selected = tab === contentOnly;
      });
      contentOnly.component.config!.componentDefinitions = [
        {
          name: 'instructions',
          component: { class: 'ContentComponent', config: { content: 'Instructions for researchers' } },
        },
      ];
      config.componentDefinitions!.push({
        name: 'stepper',
        component: {
          class: 'TabNavButtonComponent',
          config: {
            targetTabContainerId: 'main_tab',
            endDisplayMode: 'hidden',
            prevLabel: 'Previous',
          },
        },
      });
      const { fixture } = await createFormAndWaitForReady(config, {
        oid: 'tab-focus-test',
        recordType: 'rdmp',
        editMode: true,
        formName: config.name,
        downloadAndCreateOnInit: false,
      });
      const root: HTMLElement = fixture.nativeElement;
      const panel = root.querySelector(`#${contentOnly.name}-tab-content`)!;
      const interactive = root.querySelector(`#tab${previousAvailable ? 1 : 2}-tab-content`)!;
      const navigation = root.querySelector('.rb-form-tab-nav-buttons');
      expect(navigation).not.toBeNull();
      expect(navigation?.textContent?.includes('Previous')).toBe(previousAvailable);
      expect(panel.getAttribute('tabindex')).toBe('0');
      expect(interactive.hasAttribute('tabindex')).toBeFalse();
      const dynamicControl = panel.appendChild(document.createElement('button'));
      dynamicControl.textContent = 'Read more';
      await new Promise(resolve => setTimeout(resolve));
      expect(panel.hasAttribute('tabindex')).toBeFalse();
      dynamicControl.disabled = true;
      await new Promise(resolve => setTimeout(resolve));
      expect(panel.getAttribute('tabindex')).toBe('0');
      root.querySelector<HTMLButtonElement>(`#tab${previousAvailable ? 1 : 2}-tab-button`)!.click();
      fixture.detectChanges();
      expect(interactive.hasAttribute('tabindex')).toBeFalse();
      expect(panel.hasAttribute('tabindex')).toBeFalse();
    });
  }

  it('preserves tab and panel associations when separate tab sets share local tab names', async () => {
    const config = structuredClone(formConfig);
    const another = structuredClone(config.componentDefinitions![0]);
    another.name = 'another_tab';
    const tabs = (another.component.config as TabFieldComponentConfigFrame).tabs!;
    tabs.forEach(tab => {
      tab.component.config!.componentDefinitions![0].name += '_other';
    });
    config.componentDefinitions!.push(another);
    const { fixture } = await createFormAndWaitForReady(config);
    const root: HTMLElement = fixture.nativeElement;
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(buttons.length).toBe(4);
    expect(new Set(buttons.map(button => button.id)).size).toBe(buttons.length);
    for (const button of buttons) {
      const panel = document.getElementById(button.getAttribute('aria-controls')!);
      expect(panel?.getAttribute('aria-labelledby')).toBe(button.id);
    }
  });

  it('should allow tab switching', async () => {
    const { fixture, formComponent, componentDefinitions } = await createFormAndWaitForReady(formConfig);
    if (!componentDefinitions?.component) {
      throw new Error('Component definition is not defined');
    }

    const compiled = fixture.nativeElement as HTMLElement;

    const tabConfig = componentDefinitions?.component?.config as TabFieldComponentConfigFrame;
    expect(tabConfig).toBeDefined();

    const mainTabDef = formComponent.getComponentDefByName('main_tab');
    expect(mainTabDef).toBeDefined();
    if (mainTabDef === undefined) {
      throw new Error('Main tab component is not defined');
    }
    const mainTab = mainTabDef.component as TabComponent;
    const selectionResult = mainTab?.selectTab('tab1');
    expect(selectionResult).toBeDefined();
    expect(selectionResult?.changed).toBe(true);
    expect(selectionResult?.errorType).toBe(TabSelectionErrorType.NONE);
    expect(selectionResult?.selectedWrapper).toBeDefined();

    const tabSelected = mainTab?.tabs?.find(tab => tab.component?.config?.selected);
    expect(tabSelected).toBeDefined();
    expect(tabSelected?.name).toBe('tab1');
    // Trigger change detection
    fixture.detectChanges();
    await fixture.whenStable();
    // check if the first tab is selected
    const firstTabButton = compiled.querySelector(`#tab1-tab-button`);
    expect(firstTabButton).toBeTruthy();
    // check if the first tab button has the 'active' class
    let classList = firstTabButton?.className.split(' ') || [];
    expect(classList).toContain('active');

    // check if aria-selected is set to true
    expect(firstTabButton?.getAttribute('aria-selected')).toBe('true');

    // Check response if reselection is attempted
    const reselectionResult = mainTab?.selectTab('tab1');
    expect(reselectionResult).toBeDefined();
    expect(reselectionResult?.changed).toBe(false);
    expect(reselectionResult?.errorType).toBe(TabSelectionErrorType.ALREADY_SELECTED);
    expect(reselectionResult?.selectedWrapper).toBeDefined();
  });

  it('should not allow tab switching with invalid tab IDs', async () => {
    const { fixture, formComponent, componentDefinitions } = await createFormAndWaitForReady(formConfig);
    if (!componentDefinitions?.component) {
      throw new Error('Component definition is not defined');
    }
    const compiled = fixture.nativeElement as HTMLElement;
    const tabConfig = componentDefinitions?.component?.config as TabFieldComponentConfigFrame;
    expect(tabConfig).toBeDefined();

    const mainTabDef = formComponent.getComponentDefByName('main_tab');
    expect(mainTabDef).toBeDefined();
    if (mainTabDef === undefined) {
      throw new Error('Main tab component is not defined');
    }

    const mainTab = mainTabDef.component as TabComponent;
    const selectionResult = mainTab?.selectTab('tab-invalid-id');
    expect(selectionResult).toBeDefined();
    expect(selectionResult?.changed).toBe(false);
    expect(selectionResult?.errorType).toBe(TabSelectionErrorType.INVALID_TAB);
    expect(selectionResult?.selectedWrapper).toBeNull();
  });
});

function splitClasses(classes: KeyValueStringNested | KeyValueStringProperty): string[] {
  // check if classes is of type string
  if (typeof classes === 'string') {
    return classes.split(' ');
  }
  // If classes is an  Record<string,  KeyValueStringProperty>, which may contain KeyValueStringProperty, iterate
  if (typeof classes === 'object' && classes !== null) {
    return Object.values(classes).flatMap((value: KeyValueStringProperty) => {
      if (typeof value === 'string') {
        return value.split(' ');
      } else if (typeof value === 'object') {
        return splitClasses(value as KeyValueStringProperty);
      }
      return [];
    });
  }
  return [];
}
