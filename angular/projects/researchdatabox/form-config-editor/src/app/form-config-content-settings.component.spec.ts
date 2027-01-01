import { TestBed } from '@angular/core/testing';
import { TranslationService } from '@researchdatabox/portal-ng-common';
import { FormConfigContentSettings } from './form-config-content-settings.component';
import { outline, type Definition } from './form-config-draft';

describe('FormConfigContentSettings', () => {
  function setup() {
    TestBed.configureTestingModule({
      imports: [FormConfigContentSettings],
      providers: [{ provide: TranslationService, useValue: {} }],
    });
    const fixture = TestBed.createComponent(FormConfigContentSettings);
    const definition: Definition = { name: 'instructions', component: { class: 'ContentComponent' } };
    fixture.componentRef.setInput('node', outline([definition])[0]);
    fixture.componentRef.setInput('item', { componentClass: 'ContentComponent' });
    fixture.detectChanges();
    return { panel: fixture.componentInstance, definition, fixture };
  }

  it('commits a valid HTML fragment without reporting a body removal', () => {
    const { panel, definition } = setup();
    const html = '<p><strong>Check institution details.</strong></p>';
    panel.changeMode('html');
    panel.editSource(html);
    expect(panel.removals).toEqual([]);
    expect(panel.preview).toBe(html);
    expect(definition.component.config?.['content']).toBe(html);
  });

  it('reviews actual removals and commits the cleaned fragment when accepted', () => {
    const { panel, definition, fixture } = setup();
    const validation = jasmine.createSpy('validation');
    panel.validation.subscribe(validation);
    const root = fixture.nativeElement as HTMLElement;
    const format = root.querySelector<HTMLSelectElement>('#fc-content-format')!;
    format.value = 'html';
    format.dispatchEvent(new Event('change', { bubbles: true }));
    fixture.detectChanges();
    expect(panel.format).toBe('html');
    const source = root.querySelector<HTMLTextAreaElement>('#fc-content-source')!;
    source.value = '<p onclick="doSomething()">Check details.</p><iframe></iframe>';
    source.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    expect(panel.removals).toEqual(['onclick on <p>', '<iframe>']);
    expect(definition.component.config?.['content']).toBeUndefined();
    const apply = [...root.querySelectorAll<HTMLButtonElement>('button')].find(
      button => button.textContent?.trim() === 'Use cleaned HTML'
    )!;
    apply.focus();
    apply.click();
    fixture.detectChanges();
    expect(document.activeElement).toBe(root.querySelector('#fc-content-source'));
    expect(root.querySelector('[role="status"]')?.textContent).toContain('Cleaned HTML applied.');
    expect(panel.removals).toEqual([]);
    expect(validation).toHaveBeenCalledWith({ key: 'content', message: '' });
    expect(panel.preview).toBe('<p>Check details.</p>');
    expect(definition.component.config?.['content']).toBe(panel.preview);
  });

  it('escapes plain text and preserves newlines', () => {
    const { panel, definition } = setup();
    panel.editSource('First < second\nThird & fourth');
    expect(panel.removals).toEqual([]);
    expect(definition.component.config?.['content']).toBe('First &lt; second<br>Third &amp; fourth');
  });
});
