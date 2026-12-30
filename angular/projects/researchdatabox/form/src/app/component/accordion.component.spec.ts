import { PreviewSample } from '../preview-sample';
import { TestBed } from '@angular/core/testing';
import { TranslationService } from '@researchdatabox/portal-ng-common';
import { FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { createFormAndWaitForReady, createTestbedModule } from '../helpers.spec';
import { AccordionComponent, AccordionPanelComponent } from './accordion.component';
import { SimpleInputComponent } from './simple-input.component';

function buildAccordionForm(startingOpenMode?: 'all-open' | 'first-open' | 'last-open'): FormConfigFrame {
  return {
    name: 'accordion-testing',
    domElementType: 'form',
    componentDefinitions: [
      {
        name: 'main_accordion',
        component: {
          class: 'AccordionComponent',
          config: {
            ...(startingOpenMode ? { startingOpenMode } : {}),
            panels: [
              {
                name: 'panel1',
                layout: {
                  class: 'AccordionPanelLayout',
                  config: { buttonLabel: 'Panel 1' },
                },
                component: {
                  class: 'AccordionPanelComponent',
                  config: {
                    componentDefinitions: [
                      {
                        name: 'textfield_1',
                        model: { class: 'SimpleInputModel', config: { value: 'hello 1' } },
                        component: { class: 'SimpleInputComponent' },
                      },
                    ],
                  },
                },
              },
              {
                name: 'panel2',
                layout: {
                  class: 'AccordionPanelLayout',
                  config: { buttonLabel: 'Panel 2' },
                },
                component: {
                  class: 'AccordionPanelComponent',
                  config: {
                    componentDefinitions: [
                      {
                        name: 'textfield_2',
                        model: { class: 'SimpleInputModel', config: { value: 'hello 2' } },
                        component: { class: 'SimpleInputComponent' },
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
}

describe('AccordionComponent', () => {
  beforeEach(async () => {
    await createTestbedModule({
      declarations: {
        AccordionComponent,
        AccordionPanelComponent,
        SimpleInputComponent,
      },
    });
  });

  it('includes text entered inside the accordion in the Preview sample', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady(buildAccordionForm('first-open'));
    formComponent['previewAnswers'] = new PreviewSample({ untouched: 'Hidden for this role' });
    const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(
      '[data-form-field="textfield_1"] input'
    )!;
    input.value = 'Answer from the accordion';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();

    expect(formComponent['readPreviewSample']()).toEqual(
      jasmine.objectContaining({
        untouched: 'Hidden for this role',
        textfield_1: 'Answer from the accordion',
      })
    );
  });

  it('renders expected number of panels', async () => {
    const { fixture } = await createFormAndWaitForReady(buildAccordionForm('all-open'));
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelectorAll('.panel.panel-default').length).toBe(2);
  });

  it('preserves the visible value and dirty state when a panel closes and reopens', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady(buildAccordionForm('first-open'));
    const nativeEl: HTMLElement = fixture.nativeElement;
    const input = nativeEl.querySelector<HTMLInputElement>('.panel-collapse.show input')!;
    const header = nativeEl.querySelector<HTMLButtonElement>('.panel-heading button')!;
    const control = formComponent.form?.get('textfield_1');
    input.value = 'Edited before collapsing';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    await fixture.whenStable();
    for (let cycle = 0; cycle < 3; cycle++) {
      header.click();
      fixture.detectChanges();
      await fixture.whenStable();
      expect(header.getAttribute('aria-expanded')).toBe('false');
      header.click();
      fixture.detectChanges();
      await fixture.whenStable();
      expect(nativeEl.querySelector<HTMLInputElement>('.panel-collapse.show input')).toBe(input);
      expect(input.value).toBe('Edited before collapsing');
      expect(formComponent.form?.get('textfield_1')).toBe(control);
      expect(control?.value).toBe('Edited before collapsing');
      expect(control?.dirty).toBeTrue();
    }
  });

  it('includes edits from an initially closed panel in the form even while both panels are collapsed', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady(buildAccordionForm('first-open'));
    const root: HTMLElement = fixture.nativeElement;
    const headers = root.querySelectorAll<HTMLButtonElement>('.panel-heading button');
    headers[1].click();
    fixture.detectChanges();
    await fixture.whenStable();
    const second = root.querySelectorAll<HTMLInputElement>('.panel-collapse.show input')[1];
    second.value = 'Second edited';
    second.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(formComponent.form?.dirty).toBeTrue();
    expect(formComponent.form?.getRawValue()).toEqual({ textfield_1: 'hello 1', textfield_2: 'Second edited' });
    headers[0].click();
    headers[1].click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(root.querySelectorAll('.panel-collapse.show input').length).toBe(0);
    expect(formComponent.form?.getRawValue()).toEqual({ textfield_1: 'hello 1', textfield_2: 'Second edited' });
    expect(formComponent.form?.dirty).toBeTrue();
    headers[1].click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(root.querySelector<HTMLInputElement>('.panel-collapse.show input')?.value).toBe('Second edited');
  });

  it('supports all-open, first-open and last-open starting modes', async () => {
    const allOpen = await createFormAndWaitForReady(buildAccordionForm('all-open'));
    expect(
      (allOpen.fixture.nativeElement as HTMLElement).querySelectorAll('.panel-collapse.show input[type="text"]').length
    ).toBe(2);

    const firstOpen = await createFormAndWaitForReady(buildAccordionForm('first-open'));
    expect(
      (firstOpen.fixture.nativeElement as HTMLElement).querySelectorAll('.panel-collapse.show input[type="text"]')
        .length
    ).toBe(1);

    const lastOpen = await createFormAndWaitForReady(buildAccordionForm('last-open'));
    expect(
      (lastOpen.fixture.nativeElement as HTMLElement).querySelectorAll('.panel-collapse.show input[type="text"]').length
    ).toBe(1);
  });

  it('defaults to all-open when startingOpenMode is omitted', async () => {
    const { fixture } = await createFormAndWaitForReady(buildAccordionForm());
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelectorAll('.panel-collapse.show input[type="text"]').length).toBe(2);
  });

  it('supports multiple panels open simultaneously after toggling', async () => {
    const { fixture } = await createFormAndWaitForReady(buildAccordionForm('first-open'));
    const compiled = fixture.nativeElement as HTMLElement;

    const buttons = Array.from(compiled.querySelectorAll('.panel-heading button')) as HTMLButtonElement[];
    expect(buttons.length).toBe(2);

    buttons[1].click();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.panel-collapse.show input[type="text"]').length
    ).toBe(2);
  });

  it('toggles panel open state', async () => {
    const { fixture } = await createFormAndWaitForReady(buildAccordionForm('first-open'));
    const compiled = fixture.nativeElement as HTMLElement;

    const firstButton = compiled.querySelector('.panel-heading button') as HTMLButtonElement;
    expect(firstButton).toBeTruthy();

    expect(compiled.querySelectorAll('.panel-collapse.show input[type="text"]').length).toBe(1);
    firstButton.click();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.panel-collapse.show input[type="text"]').length
    ).toBe(0);
  });

  it('expands and collapses all panels from controls', async () => {
    const { fixture } = await createFormAndWaitForReady(buildAccordionForm('first-open'));
    const compiled = fixture.nativeElement as HTMLElement;

    expect(compiled.querySelectorAll('.panel-collapse.show input[type="text"]').length).toBe(1);

    const expandAllButton = Array.from(compiled.querySelectorAll('.accordion-controls button')).find(button =>
      button.textContent?.includes('Expand all')
    );
    expect(expandAllButton).toBeTruthy();

    (expandAllButton as HTMLButtonElement).click();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.panel-collapse.show input[type="text"]').length
    ).toBe(2);

    const collapseAllButton = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.accordion-controls button')
    ).find(button => button.textContent?.includes('Collapse all'));
    expect(collapseAllButton).toBeTruthy();

    (collapseAllButton as HTMLButtonElement).click();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.panel-collapse.show input[type="text"]').length
    ).toBe(0);
  });

  it('wires aria relationships for panel header and region', async () => {
    const { fixture } = await createFormAndWaitForReady(buildAccordionForm('all-open'));
    const compiled = fixture.nativeElement as HTMLElement;

    const firstHeaderButton = compiled.querySelector('.panel-heading button') as HTMLButtonElement;
    const firstRegion = compiled.querySelector('.panel-collapse') as HTMLElement;

    expect(firstHeaderButton).toBeTruthy();
    expect(firstRegion).toBeTruthy();

    const headerId = firstHeaderButton.getAttribute('id');
    const controlsId = firstHeaderButton.getAttribute('aria-controls');
    expect(headerId).toBeTruthy();
    expect(controlsId).toBeTruthy();
    expect(firstRegion.getAttribute('id')).toBe(controlsId);
    expect(firstRegion.getAttribute('role')).toBe('region');
    expect(firstRegion.getAttribute('aria-labelledby')).toBe(headerId);
  });

  it('names and links panels from separate accordions with the same local names', async () => {
    const config = buildAccordionForm('all-open');
    const first = config.componentDefinitions![0];
    Object.assign(first.component.config!, { label: 'Funding sections' });
    const copied = structuredClone(first);
    copied.name = 'another-accordion';
    Object.assign(copied.component.config!, { label: 'Partner sections' });
    config.componentDefinitions!.push(copied);
    const { fixture } = await createFormAndWaitForReady(config);
    const root: HTMLElement = fixture.nativeElement;
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('.panel-heading button')];
    expect(buttons.length).toBe(4);
    expect(new Set(buttons.map(button => button.id)).size).toBe(4);
    for (const [index, button] of buttons.entries()) {
      const region = document.getElementById(button.getAttribute('aria-controls')!);
      const [group, header] = region?.getAttribute('aria-labelledby')?.split(' ') ?? [];
      expect(header).toBe(button.id);
      expect(document.getElementById(group)?.textContent).toBe(index < 2 ? 'Funding sections' : 'Partner sections');
    }
  });

  it('supports arrow key navigation across accordion headers', async () => {
    const { fixture } = await createFormAndWaitForReady(buildAccordionForm('all-open'));
    const compiled = fixture.nativeElement as HTMLElement;
    const buttons = Array.from(compiled.querySelectorAll('.panel-heading button')) as HTMLButtonElement[];

    expect(buttons.length).toBe(2);
    buttons[0].focus();
    expect(document.activeElement).toBe(buttons[0]);

    buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(buttons[1]);

    buttons[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(buttons[0]);
  });

  it('moves focus to header when collapsing a panel that contains focus', async () => {
    const { fixture } = await createFormAndWaitForReady(buildAccordionForm('first-open'));
    const compiled = fixture.nativeElement as HTMLElement;

    const panelButtons = Array.from(compiled.querySelectorAll('.panel-heading button')) as HTMLButtonElement[];
    panelButtons[1].click();
    fixture.detectChanges();
    await fixture.whenStable();

    const inputs = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.panel-collapse.show input[type="text"]')
    ) as HTMLInputElement[];
    expect(inputs.length).toBe(2);
    const panelTwoInput = inputs.find(input => input.value === 'hello 2') as HTMLInputElement;
    expect(panelTwoInput).toBeTruthy();
    panelTwoInput.focus();
    expect(document.activeElement).toBe(panelTwoInput);

    const collapseAllButton = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('.accordion-controls button')
    ).find(button => button.textContent?.includes('Collapse all')) as HTMLButtonElement;
    collapseAllButton.click();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(document.activeElement).toBe(panelButtons[1]);
  });

  it('announces panel expanded and collapsed state changes in live region', async () => {
    const { fixture } = await createFormAndWaitForReady(buildAccordionForm('first-open'));
    const compiled = fixture.nativeElement as HTMLElement;
    const firstHeaderButton = compiled.querySelector('.panel-heading button') as HTMLButtonElement;

    firstHeaderButton.click();
    fixture.detectChanges();
    await fixture.whenStable();

    const firstLiveRegion = (fixture.nativeElement as HTMLElement).querySelector(
      '.sr-only[aria-live="polite"]'
    ) as HTMLElement;
    expect(firstLiveRegion.textContent ?? '').toContain('collapsed');

    firstHeaderButton.click();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(firstLiveRegion.textContent ?? '').toContain('expanded');
  });

  it('translates panel labels from translation keys', async () => {
    const translationService = TestBed.inject(TranslationService) as any;
    translationService.translationMap['@dmpt-project-tab'] = '<a href="/project">Project &amp; partners</a>';

    const formConfig = buildAccordionForm('all-open');
    const panelConfig = (formConfig.componentDefinitions?.[0]?.component as any)?.config?.panels?.[0] as any;
    panelConfig.layout = panelConfig.layout ?? {};
    panelConfig.layout.config = panelConfig.layout.config ?? {};
    panelConfig.layout.config.buttonLabel = '@dmpt-project-tab';

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const firstPanelButton = compiled.querySelector('.panel-heading button') as HTMLButtonElement;

    expect(firstPanelButton.textContent).toContain('Project & partners');
    expect(firstPanelButton.textContent).not.toContain('<a');
    expect(firstPanelButton.querySelector('a')).toBeNull();
    expect(firstPanelButton.textContent).not.toContain('@dmpt-project-tab');
  });
});
