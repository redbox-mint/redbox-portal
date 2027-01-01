import { TestBed } from '@angular/core/testing';
import { TranslationService } from '@researchdatabox/portal-ng-common';
import { FormConfigTranslationPicker } from './form-config-translation-picker.component';

describe('FormConfigTranslationPicker', () => {
  function setup(value = '', multiline = false) {
    TestBed.configureTestingModule({
      imports: [FormConfigTranslationPicker],
      providers: [
        {
          provide: TranslationService,
          useValue: {
            getCurrentLanguage: () => 'en',
            listLanguages: async () => [
              { code: 'en', displayName: 'English' },
              { code: 'fr', displayName: 'French' },
            ],
            translationResources: () => ({
              scope: 'test',
              languages: ['en'],
              resource: (code: string) =>
                code === 'fr'
                  ? { '@dmpt-project-title': 'Nom du projet', '@second-project': 'Deuxième projet' }
                  : { '@dmpt-project-title': 'Project name', '@second-project': 'Second project' },
            }),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(FormConfigTranslationPicker);
    fixture.componentRef.setInput('controlId', 'test-label');
    fixture.componentRef.setInput('label', multiline ? 'Help text' : 'Label');
    fixture.componentRef.setInput('value', value);
    fixture.componentRef.setInput('multiline', multiline);
    const committed = jasmine.createSpy('committed');
    fixture.componentInstance.committed.subscribe(committed);
    fixture.detectChanges();
    const control = () => fixture.nativeElement.querySelector('#test-label') as HTMLInputElement | HTMLTextAreaElement;
    const type = (text: string) => {
      control().value = text;
      control().dispatchEvent(new Event('input', { bubbles: true }));
      fixture.detectChanges();
    };
    const press = (key: string) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      control().dispatchEvent(event);
      fixture.detectChanges();
      return event;
    };
    const leave = (relatedTarget?: EventTarget) => {
      control().dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget }));
      fixture.detectChanges();
    };
    return { fixture, control, committed, type, press, leave };
  }

  it('commits literal text on blur before an outside action', () => {
    const { type, leave, committed } = setup();
    type('Grant officer');
    leave();
    expect(committed).toHaveBeenCalledOnceWith('Grant officer');
  });

  for (const multiline of [false, true]) {
    it('preserves the buffer when Tab reaches the search button, multiline=' + multiline, () => {
      const { fixture, type, press, leave, control, committed } = setup('@dmpt-project-title', multiline);
      type('Grant officer');
      press('Tab');
      const button = fixture.nativeElement.querySelector('button[aria-label^="Search translations"]');
      leave(button);
      button.click();
      fixture.detectChanges();
      expect(control().value).toBe('Grant officer');
      expect(committed).not.toHaveBeenCalled();
    });
  }

  it('activates and commits an exact, case-insensitive trimmed translation on Enter', async () => {
    const { fixture, type, press, committed } = setup();
    type('  pRoJeCt NaMe  ');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Will use translation @dmpt-project-title');
    expect(fixture.nativeElement.querySelector('[role="option"][aria-selected="true"]').textContent).toContain(
      '@dmpt-project-title'
    );
    press('Enter');
    expect(committed).toHaveBeenCalledOnceWith('@dmpt-project-title');
  });

  it('refreshes an open Other languages disclosure as the active result changes', async () => {
    const { fixture, type, press } = setup('@dmpt-project-title');
    type('project');
    await fixture.whenStable();
    fixture.detectChanges();
    press('ArrowDown');
    const details: HTMLDetailsElement = fixture.nativeElement.querySelector('details');
    details.open = true;
    await fixture.componentInstance.otherLanguages(true);
    fixture.detectChanges();
    const first = details.textContent;
    expect(first).toMatch(/Nom du projet|Deuxième projet/);
    press('ArrowDown');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(details.open).toBeTrue();
    expect(details.textContent).toMatch(/Nom du projet|Deuxième projet/);
    expect(details.textContent).not.toBe(first);
  });

  it('commits an exact existing key typed without the marker', () => {
    const { type, leave, committed } = setup();
    type('dmpt-project-title');
    leave();
    expect(committed).toHaveBeenCalledOnceWith('@dmpt-project-title');
  });

  it('commits typed text after an explicit key selection', async () => {
    const { fixture, type, press, leave, committed } = setup();
    type('Project name');
    await fixture.whenStable();
    fixture.detectChanges();
    press('Enter');
    expect(committed).toHaveBeenCalledOnceWith('@dmpt-project-title');
    fixture.componentRef.setInput('value', '@dmpt-project-title');
    fixture.detectChanges();
    type('Project number');
    leave();
    expect(committed.calls.allArgs()).toEqual([['@dmpt-project-title'], ['Project number']]);
  });

  it('commits exact text on blur even before the search index finishes', () => {
    const { type, leave, committed } = setup('', true);
    type('Project name');
    leave();
    expect(committed).toHaveBeenCalledOnceWith('@dmpt-project-title');
  });

  it('keeps literal text as an explicit option for an exact match', async () => {
    const { fixture, type, press, committed } = setup();
    type('Project name');
    await fixture.whenStable();
    fixture.detectChanges();
    press('ArrowDown');
    press('Enter');
    expect(committed).toHaveBeenCalledOnceWith('Project name');
  });

  it('announces the key actually replaced on blur, keeps the commit on Escape, and offers Undo', () => {
    const { fixture, type, press, leave, control, committed } = setup('@original-key');
    fixture.componentRef.setInput('value', '@dmpt-project-title');
    fixture.detectChanges();
    type('New answer');
    leave();
    fixture.componentRef.setInput('value', 'New answer');
    fixture.detectChanges();
    expect(
      [...fixture.nativeElement.querySelectorAll('[role="status"]')].some(status =>
        status.textContent.includes('Replaced the translation @dmpt-project-title with text.')
      )
    ).toBeTrue();
    press('Escape');
    expect(control().value).toBe('New answer');
    expect(committed).toHaveBeenCalledTimes(1);
    const undo = [...fixture.nativeElement.querySelectorAll('button')].find(button =>
      button.textContent.includes('Undo')
    );
    undo.click();
    fixture.detectChanges();
    fixture.componentRef.setInput('value', '@dmpt-project-title');
    fixture.detectChanges();
    expect(committed.calls.allArgs()).toEqual([['New answer'], ['@dmpt-project-title']]);
    expect(control().value).toBe('@dmpt-project-title');
    expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toContain(
      'Restored the translation @dmpt-project-title.'
    );
  });

  it('announces a translation cleared on blur and restores it with Undo', () => {
    const { fixture, type, leave, control, committed } = setup('@dmpt-project-title');
    type('');
    leave();
    fixture.componentRef.setInput('value', '');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toContain(
      'Removed the translation @dmpt-project-title.'
    );
    const undo = [...fixture.nativeElement.querySelectorAll('button')].find(button =>
      button.textContent.includes('Undo')
    );
    expect(undo.textContent).toContain('label translation removal');
    undo.click();
    fixture.detectChanges();
    expect(committed.calls.allArgs()).toEqual([[''], ['@dmpt-project-title']]);
    expect(control().value).toBe('@dmpt-project-title');
  });

  it('lets a dialog handle Escape after the pending search has been dismissed', () => {
    const { fixture, type, press, control, committed } = setup('@dmpt-project-title');
    const parent = jasmine.createSpy('dialog keydown');
    fixture.nativeElement.addEventListener('keydown', parent);
    type('Discard this');
    expect(press('Escape').defaultPrevented).toBeTrue();
    expect(control().value).toBe('Discard this');
    expect(press('Escape').defaultPrevented).toBeTrue();
    expect(control().value).toBe('@dmpt-project-title');
    expect(parent).not.toHaveBeenCalled();
    expect(press('Escape').defaultPrevented).toBeFalse();
    expect(parent).toHaveBeenCalledTimes(1);
    expect(committed).not.toHaveBeenCalled();
  });

  it('closes suggestions on Escape and preserves typed text for commit on blur', () => {
    const { type, press, leave, control, committed } = setup('@dmpt-project-title');
    type('Project number');
    press('Escape');
    leave();
    expect(control().value).toBe('Project number');
    expect(committed).toHaveBeenCalledOnceWith('Project number');
  });

  it('commits multiline help on blur and restores the previous answer on Escape', () => {
    const { type, press, leave, control, committed } = setup('Original help', true);
    type('Discard this');
    press('Escape');
    expect(control().value).toBe('Original help');
    type('First line');
    expect(press('Enter').defaultPrevented).toBeFalse();
    expect(committed).not.toHaveBeenCalled();
    type('First line\nSecond line');
    leave();
    expect(committed).toHaveBeenCalledOnceWith('First line\nSecond line');
  });

  it('selects a multiline translation only when a suggestion is active', async () => {
    const { fixture, type, press, committed } = setup('', true);
    type('Project');
    fixture.nativeElement.querySelector('button[aria-label^="Search translations"]').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(press('Enter').defaultPrevented).toBeFalse();
    expect(committed).not.toHaveBeenCalled();
    press('ArrowDown');
    expect(press('Enter').defaultPrevented).toBeTrue();
    expect(committed).toHaveBeenCalledOnceWith('@dmpt-project-title');
  });
});
