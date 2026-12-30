import { TestBed } from '@angular/core/testing';
import { FormConfigDateSettings } from './form-config-date-settings.component';
import { outline, type Definition } from './form-config-draft';

describe('FormConfigDateSettings', () => {
  it('keeps stored seconds on date changes and clears them on a minute edit', () => {
    const saved = '2026-02-25T09:30:45.123';
    const definition: Definition = {
      name: 'when',
      component: { class: 'DateInputComponent', config: { enableTimePicker: true } },
      model: { class: 'DateInputModel', config: { defaultValue: saved } },
    };
    const fixture = TestBed.createComponent(FormConfigDateSettings);
    fixture.componentRef.setInput('node', outline([definition])[0]);
    fixture.componentRef.setInput('item', { modelClass: 'DateInputModel', settings: { defaultAnswer: 'date' } });
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const time = root.querySelector<HTMLInputElement>('#fc-default-time')!;
    expect(time.value).toBe('09:30');
    expect(time.getAttribute('step')).toBeNull();
    expect(root.querySelector('#fc-stored-time-precision')?.textContent).toContain('45.123 seconds');
    expect(definition.model?.config?.['defaultValue']).toBe(saved);
    const date = root.querySelector<HTMLInputElement>('#fc-default-date')!;
    date.value = '2026-02-26';
    date.dispatchEvent(new Event('change', { bubbles: true }));
    expect(definition.model?.config?.['defaultValue']).toMatch(/^2026-02-26T09:30:45\.123[+-]\d\d:\d\d$/);
    time.value = '10:15';
    time.dispatchEvent(new Event('change', { bubbles: true }));
    expect(definition.model?.config?.['defaultValue']).toMatch(/^2026-02-26T10:15[+-]\d\d:\d\d$/);
    fixture.componentInstance.clear();
    fixture.componentInstance.editDate('2026-02-25', '09:15');
    fixture.detectChanges();
    expect(definition.model?.config?.['defaultValue']).toMatch(/^2026-02-25T09:15:00[+-]\d\d:\d\d$/);
    expect(root.querySelector('#fc-stored-time-precision')).toBeNull();
  });
});
