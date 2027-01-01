import { setControlValue } from '../form-state/custom-set-value.control';
import { FormConfigFrame } from '@researchdatabox/sails-ng-common';
import { DateInputComponent, parseFreeTextDate } from './date-input.component';
import { GroupFieldComponent } from './group.component';
import { SaveButtonComponent } from './save-button.component';
import { SimpleInputComponent } from './simple-input.component';
import { TabComponent, TabContentComponent } from './tab.component';
import { createFormAndWaitForReady, createTestbedModule } from '../helpers.spec';
import { BsDatepickerModule } from 'ngx-bootstrap/datepicker';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormComponent } from '../form.component';
import { ValidationErrors } from '@angular/forms';
import { By } from '@angular/platform-browser';
import { Settings } from 'luxon';
import { Subject } from 'rxjs';
import { FormComponentEventBus, FormComponentEventType } from '../form-state';
import { firstValueFrom } from 'rxjs';
import { ApplicationRef } from '@angular/core';
import { DateTime } from 'luxon';

describe('parseFreeTextDate', () => {
  it('should parse exact match for configured format', () => {
    const result = parseFreeTextDate('2011/11/24', 'YYYY/MM/DD');
    expect(result instanceof Date).toBeTrue();
    expect(result!.getTime()).toEqual(new Date(Date.UTC(2011, 10, 24)).getTime());
  });

  it('should parse dash-separated date', () => {
    const result = parseFreeTextDate('2011-11-24', 'YYYY/MM/DD');
    expect(result instanceof Date).toBeTrue();
    expect(result!.getTime()).toEqual(new Date(Date.UTC(2011, 10, 24)).getTime());
  });

  it('should parse dot-separated date', () => {
    const result = parseFreeTextDate('2011.11.24', 'YYYY/MM/DD');
    expect(result instanceof Date).toBeTrue();
    expect(result!.getTime()).toEqual(new Date(Date.UTC(2011, 10, 24)).getTime());
  });

  it('should parse day-first date via token-order swap', () => {
    const result = parseFreeTextDate('24/11/2011', 'YYYY/MM/DD');
    expect(result instanceof Date).toBeTrue();
    expect(result!.getTime()).toEqual(new Date(Date.UTC(2011, 10, 24)).getTime());
  });

  it('should correctly parse 20/12/2012 as 2012-12-20 not 2020-12-20', () => {
    const result = parseFreeTextDate('20/12/2012', 'YYYY/MM/DD');
    expect(result instanceof Date).toBeTrue();
    expect(result!.getTime()).toEqual(new Date(Date.UTC(2012, 11, 20)).getTime());
  });

  it('should parse month-first date via disambiguation heuristic', () => {
    const result = parseFreeTextDate('11/24/2011', 'DD/MM/YYYY');
    expect(result instanceof Date).toBeTrue();
    expect(result!.getTime()).toEqual(new Date(Date.UTC(2011, 10, 24)).getTime());
  });

  it('should return undefined for unparseable date', () => {
    const result = parseFreeTextDate('13/13/2011', 'YYYY/MM/DD');
    expect(result).toBeUndefined();
  });

  it('should return null for empty input', () => {
    expect(parseFreeTextDate(null, 'YYYY/MM/DD')).toBeNull();
    expect(parseFreeTextDate('', 'YYYY/MM/DD')).toBeNull();
    expect(parseFreeTextDate('  ', 'YYYY/MM/DD')).toBeNull();
    expect(parseFreeTextDate(undefined, 'YYYY/MM/DD')).toBeNull();
  });
});

describe('DateInputComponent', () => {
  beforeEach(async () => {
    await createTestbedModule({
      declarations: [
        DateInputComponent,
        GroupFieldComponent,
        SaveButtonComponent,
        SimpleInputComponent,
        TabComponent,
        TabContentComponent,
      ],
      imports: [BsDatepickerModule, NoopAnimationsModule],
    });
  });

  function timeDateField() {
    return {
      name: 'date',
      component: { class: 'DateInputComponent' as const, config: { enableTimePicker: true } },
      model: { class: 'DateInputModel' as const, config: { value: new Date(2026, 9, 4, 12) } },
    };
  }

  function setTime(root: HTMLElement, value = '18:45'): void {
    const input = root.querySelector<HTMLInputElement>('input[type="time"]')!;
    input.value = value;
    input.dispatchEvent(new Event('change'));
  }

  function createTabbedTimeForm(displayName: 'date' | 'relatedTitle') {
    return createFormAndWaitForReady(
      {
        name: 'tabbed-date',
        relatedRecords: {
          displayTargets: [{ metadataPointer: `/${displayName}`, relationId: 'activity' }],
          relations: [{ relationId: 'activity', referenceTokens: ['reference'] }],
          sources: [],
        },
        componentDefinitions: [
          {
            name: 'reference',
            component: { class: 'SimpleInputComponent' },
            model: { class: 'SimpleInputModel', config: { value: 'activity-oid' } },
          },
          {
            name: 'relatedTitle',
            component: { class: 'SimpleInputComponent' },
            model: { class: 'SimpleInputModel', config: { value: 'Related title' } },
          },
          {
            name: 'main_tab',
            component: {
              class: 'TabComponent',
              config: {
                tabs: [
                  {
                    name: 'tab2',
                    component: { class: 'TabContentComponent', config: { componentDefinitions: [timeDateField()] } },
                  },
                ],
              },
            },
          },
          { name: 'save', component: { class: 'SaveButtonComponent' } },
        ],
      },
      { editMode: true, oid: 'oid-123' }
    );
  }

  it('should create component', () => {
    const fixture = TestBed.createComponent(DateInputComponent);
    const component = fixture.componentInstance;
    expect(component).toBeDefined();
  });

  it('names the required date, describes its error and offers a focusable calendar button', async () => {
    const { fixture } = await createFormAndWaitForReady({
      name: 'required-date',
      componentDefinitions: [
        {
          name: 'date',
          model: { class: 'DateInputModel', config: { validators: [{ class: 'required' }] } },
          component: { class: 'DateInputComponent' },
          layout: { class: 'DefaultLayout', config: { label: 'Start date' } },
        },
      ],
    });
    const root: HTMLElement = fixture.nativeElement;
    const input = root.querySelector('input[type="text"]')!;
    expect(document.getElementById(input.getAttribute('aria-labelledby')!)?.textContent).toBe('Start date');
    expect(input.getAttribute('aria-required')).toBe('true');
    input.dispatchEvent(new FocusEvent('blur'));
    await fixture.whenStable();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(input.getAttribute('aria-describedby')!)?.textContent?.trim()).toBeTruthy();
    const toggle = root.querySelector<HTMLButtonElement>('button.date-input-addon')!;
    expect(toggle.getAttribute('aria-label')).toBeTruthy();
    expect(toggle.tabIndex).toBe(0);
    toggle.focus();
    expect(document.activeElement).toBe(toggle);
  });

  const mode = (editMode: boolean) => ({
    editMode,
    oid: 'date-input-spec',
    recordType: 'rdmp',
    formName: 'default-1.0-draft',
    downloadAndCreateOnInit: false,
  });

  for (const dateOnly of [true, false]) {
    it('keeps a read-only date accessible and in the save data, dateOnly=' + dateOnly, async () => {
      const value = dateOnly ? '2026-02-25' : '2026-02-25T09:30:00+10:30';
      const { fixture, formComponent } = await createFormAndWaitForReady(
        {
          name: 'readonly-date',
          componentDefinitions: [
            {
              name: 'date',
              model: { class: 'DateInputModel', config: { dateOnly, value } },
              component: { class: 'DateInputComponent', config: { readonly: true, enableTimePicker: !dateOnly } },
              layout: { class: 'DefaultLayout', config: { label: 'Start date' } },
            },
          ],
        },
        mode(true)
      );
      const root = fixture.nativeElement as HTMLElement;
      const field = fixture.debugElement.query(By.directive(DateInputComponent))
        .componentInstance as DateInputComponent;
      const input = root.querySelector<HTMLInputElement>('redbox-date-input input[type=text]')!;
      const toggle = root.querySelector<HTMLButtonElement>('button.date-input-addon')!;
      const expected = dateOnly ? value : DateTime.fromISO(value).toJSDate().toISOString();
      expect(input.readOnly).toBeTrue();
      expect(input.disabled).toBeFalse();
      expect(input.value).toBeTruthy();
      expect(document.getElementById(input.getAttribute('aria-labelledby')!)?.textContent).toBe('Start date');
      expect(toggle.disabled).toBeTrue();
      input.focus();
      input.click();
      toggle.click();
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      input.dispatchEvent(new Event('paste', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      input.dispatchEvent(new FocusEvent('blur'));
      fixture.detectChanges();
      expect(root.querySelector('bs-datepicker-container')).toBeNull();
      expect(field.formControl.enabled).toBeTrue();
      expect(field.formControl.pristine).toBeTrue();
      expect(JSON.parse(JSON.stringify(formComponent.form?.value)).date).toBe(expected);
      const time = root.querySelector<HTMLInputElement>('redbox-date-input input[type=time]');
      if (!dateOnly) {
        expect(time?.readOnly).toBeTrue();
        expect(time?.value).toBe(DateTime.fromISO(value).toFormat('HH:mm'));
        time!.value = '12:34';
        time!.dispatchEvent(new Event('change', { bubbles: true }));
        expect(JSON.parse(JSON.stringify(formComponent.form?.value)).date).toBe(expected);
      }
    });
  }

  for (const editMode of [true, false]) {
    it('displays and refreshes offset date-time answers, editMode=' + editMode, async () => {
      const authored = '2026-02-25T09:30:00+10:30';
      const { fixture } = await createFormAndWaitForReady(
        {
          name: 'time-default',
          componentDefinitions: [
            {
              name: 'date',
              model: { class: 'DateInputModel', config: { value: authored } },
              component: { class: 'DateInputComponent', config: { enableTimePicker: true } },
            },
          ],
        },
        mode(editMode)
      );
      const root = fixture.nativeElement as HTMLElement;
      const field = fixture.debugElement.query(By.directive(DateInputComponent))
        .componentInstance as DateInputComponent;
      const input = root.querySelector<HTMLInputElement>('redbox-date-input input[type=text]')!;
      const time = root.querySelector<HTMLInputElement>('redbox-date-input input[type=time]')!;
      expect(input.value).toBe(DateTime.fromISO(authored).toFormat('yyyy/MM/dd'));
      expect(time.value).toBe(DateTime.fromISO(authored).toFormat('HH:mm'));
      const sample = '2026-03-06T16:45:00+10:30';
      await setControlValue(field.formControl, sample);
      await fixture.whenStable();
      fixture.detectChanges();
      expect(input.value).toBe(DateTime.fromISO(sample).toFormat('yyyy/MM/dd'));
      expect(time.value).toBe(DateTime.fromISO(sample).toFormat('HH:mm'));

      if (editMode) {
        time.value = '14:12';
        time.dispatchEvent(new Event('change', { bubbles: true }));
        expect(field.formControl.value).toEqual(DateTime.fromISO(sample).set({ hour: 14, minute: 12 }).toJSDate());
      }
    });
  }

  it('uses the configured UTC clock for display and keeps the timestamp when selecting a date or changing time', async () => {
    const authored = '2026-02-25T09:30:00+10:30';
    const { fixture, formComponent } = await createFormAndWaitForReady(
      {
        name: 'time-default-utc',
        componentDefinitions: [
          {
            name: 'date',
            model: { class: 'DateInputModel', config: { value: authored } },
            component: {
              class: 'DateInputComponent',
              config: {
                enableTimePicker: true,
                bsFullConfig: { useUtc: true, dateInputFormat: 'YYYY/MM/DD' },
              },
            },
          },
        ],
      },
      mode(true)
    );
    const root = fixture.nativeElement as HTMLElement;
    const field = fixture.debugElement.query(By.directive(DateInputComponent)).componentInstance as DateInputComponent;
    const date = root.querySelector<HTMLInputElement>('redbox-date-input input[type=text]')!;
    const time = root.querySelector<HTMLInputElement>('redbox-date-input input[type=time]')!;
    expect(date.value).toBe('2026/02/24');
    expect(time.value).toBe('23:00');
    expect(field.formControl.value).toEqual(new Date(authored));
    time.value = '08:45';
    time.dispatchEvent(new Event('change', { bubbles: true }));
    expect(JSON.parse(JSON.stringify(formComponent.form?.value)).date).toBe('2026-02-24T08:45:00.000Z');
    await clickCalendarDay(fixture, 26);
    expect(date.value).toBe('2026/02/26');
    expect(time.value).toBe('08:45');
    expect(JSON.parse(JSON.stringify(formComponent.form?.value)).date).toBe('2026-02-26T08:45:00.000Z');
  });

  it('opens the focused date, supports keyboard selection and consumes Escape before the frame', async () => {
    const { fixture } = await createFormAndWaitForReady({
      name: 'calendar-keyboard',
      componentDefinitions: [
        {
          name: 'date',
          model: { class: 'DateInputModel', config: { value: '2026-10-03T00:00:00.000Z' } },
          component: { class: 'DateInputComponent' },
          layout: { class: 'DefaultLayout', config: { label: 'Start date' } },
        },
      ],
    });
    const root: HTMLElement = fixture.nativeElement;
    const component = fixture.debugElement.query(By.directive(DateInputComponent))
      .componentInstance as DateInputComponent;
    const toggle = root.querySelector<HTMLButtonElement>('.date-input-addon')!;
    const calendar = document.getElementById(toggle.getAttribute('aria-controls')!)!;
    const press = (key: string) =>
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    const open = async () => {
      toggle.focus();
      toggle.click();
      fixture.debugElement.injector.get(ApplicationRef).tick();
      await fixture.whenStable();
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(calendar.contains(document.activeElement)).toBeTrue();
    };

    await open();
    expect(document.activeElement?.textContent?.trim()).toBe('3');
    expect(calendar.querySelector('button.previous')?.getAttribute('aria-label')).toBeTruthy();
    expect(calendar.querySelector('th[aria-label="weekday"]')).toBeNull();
    press('ArrowRight');
    expect(document.activeElement?.textContent?.trim()).toBe('4');
    press('Enter');
    await fixture.whenStable();
    expect((component.formControl.value as Date).getUTCDate()).toBe(4);
    expect(calendar.querySelector('bs-datepicker-container')).toBeNull();
    expect(document.activeElement).toBe(toggle);

    await open();
    const frameEscape = spyOn(fixture.componentInstance, 'returnFromPreview');
    press('Escape');
    await fixture.whenStable();
    expect(frameEscape).not.toHaveBeenCalled();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
  });

  function expectFocusedCalendarDay(calendar: HTMLElement): void {
    // In an inactive headless window, :focus can miss the document's active element.
    const days = calendar.querySelectorAll('bs-days-calendar-view td span[role="button"][tabindex="0"]');
    expect(days.length).toBe(1);
    expect(document.activeElement).toBe(days[0]);
  }

  for (const [direction, key] of [
    ['previous', 'PageUp'],
    ['next', 'PageDown'],
  ]) {
    it(`keeps focus in the calendar after ${direction} month and ${key}, then restores the toggle on Escape`, async () => {
      const { fixture } = await createFormAndWaitForReady({
        name: 'calendar-month-navigation',
        componentDefinitions: [
          {
            name: 'date',
            model: { class: 'DateInputModel', config: { value: '2026-10-31T00:00:00.000Z' } },
            component: { class: 'DateInputComponent' },
            layout: { class: 'DefaultLayout', config: { label: 'Start date' } },
          },
        ],
      });
      const toggle = fixture.nativeElement.querySelector('.date-input-addon') as HTMLButtonElement;
      const calendar = document.getElementById(toggle.getAttribute('aria-controls')!)!;
      const frameEscape = spyOn(fixture.componentInstance, 'returnFromPreview');
      const appRef = fixture.debugElement.injector.get(ApplicationRef);
      const render = async () => {
        appRef.tick();
        // Let the calendar's MutationObserver handle the replacement nodes.
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      };
      const press = (key: string) =>
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      const monthLabel = () => calendar.querySelector('button.current')?.textContent;
      const closeWithEscape = async () => {
        press('Escape');
        await render();
        expect(calendar.querySelector('bs-datepicker-container')).toBeNull();
        expect(document.activeElement).toBe(toggle);
        expect(frameEscape).not.toHaveBeenCalled();
      };

      const open = async () => {
        toggle.focus();
        toggle.click();
        await render();
        expectFocusedCalendarDay(calendar);
      };

      await open();
      const initialMonth = monthLabel();
      expect(initialMonth).toBeTruthy();
      const nav = calendar.querySelector<HTMLButtonElement>('button.' + direction)!;
      nav.focus();
      expect(document.activeElement).toBe(nav);
      nav.click();
      await render();
      expect(monthLabel()).not.toBe(initialMonth);
      expect(document.activeElement).toBe(calendar.querySelector('button.' + direction));
      await closeWithEscape();

      await open();
      const reopenedMonth = monthLabel();
      press(key);
      await render();
      expect(monthLabel()).not.toBe(reopenedMonth);
      expectFocusedCalendarDay(calendar);
      await closeWithEscape();
    });
  }

  describe('calendar month and year choosers', () => {
    let fixture: ComponentFixture<FormComponent>;
    let toggle: HTMLButtonElement;
    let calendar: HTMLElement;

    async function renderCalendar(): Promise<void> {
      fixture.debugElement.injector.get(ApplicationRef).tick();
      // Let the calendar's MutationObserver handle the replacement nodes.
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }

    function press(key: string): void {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    }

    async function openChooser(headerIndex: number, view: string, selected: string): Promise<void> {
      const header = calendar.querySelectorAll<HTMLButtonElement>('button.current')[headerIndex];
      header.focus();
      header.click();
      await renderCalendar();
      expect(document.activeElement).toBe(calendar.querySelector(`${view} span.selected`));
      expect(document.activeElement?.textContent?.trim()).toBe(selected);
    }

    beforeEach(async () => {
      ({ fixture } = await createFormAndWaitForReady({
        name: 'calendar-choosers',
        componentDefinitions: [
          {
            name: 'date',
            model: { class: 'DateInputModel', config: { value: '2026-10-31T00:00:00.000Z' } },
            component: { class: 'DateInputComponent' },
            layout: { class: 'DefaultLayout', config: { label: 'Start date' } },
          },
        ],
      }));
      toggle = fixture.nativeElement.querySelector('.date-input-addon');
      calendar = document.getElementById(toggle.getAttribute('aria-controls')!)!;
      toggle.focus();
      toggle.click();
      await renderCalendar();
      expect(document.activeElement?.textContent?.trim()).toBe('31');
    });

    for (const [index, view, selected] of [
      [0, 'bs-month-calendar-view', 'October'],
      [1, 'bs-years-calendar-view', '2026'],
    ] as const) {
      it(`focuses the selected ${selected} choice and returns to the toggle on Escape`, async () => {
        const frameEscape = spyOn(fixture.componentInstance, 'returnFromPreview');
        await openChooser(index, view, selected);
        press('Escape');
        await renderCalendar();
        expect(calendar.querySelector('bs-datepicker-container')).toBeNull();
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(toggle);
        expect(frameEscape).not.toHaveBeenCalled();
      });
    }

    it('focuses the selected month and day when drilling down from the year chooser', async () => {
      await openChooser(1, 'bs-years-calendar-view', '2026');
      press('Enter');
      await renderCalendar();
      expect(document.activeElement).toBe(calendar.querySelector('bs-month-calendar-view span.selected'));
      press('Enter');
      await renderCalendar();
      expect(document.activeElement).toBe(calendar.querySelector('bs-days-calendar-view span.selected'));
      expect(document.activeElement?.textContent?.trim()).toBe('31');
    });

    it('focuses the nearest valid day when the chosen month is shorter', async () => {
      await openChooser(0, 'bs-month-calendar-view', 'October');
      const november = [...calendar.querySelectorAll<HTMLElement>('bs-month-calendar-view td[role="gridcell"]')].find(
        cell => cell.textContent?.trim() === 'November'
      )!;
      november.click();
      await renderCalendar();
      expect(calendar.querySelector('button.current')?.textContent?.trim()).toBe('November');
      expectFocusedCalendarDay(calendar);
      expect(document.activeElement?.textContent?.trim()).toBe('30');
    });
  });

  async function clickCalendarDay(fixture: ComponentFixture<FormComponent>, day: number): Promise<void> {
    const component = fixture.debugElement.query(By.directive(DateInputComponent))
      .componentInstance as DateInputComponent;
    const shown = firstValueFrom(component.datepicker.onShown);
    (fixture.nativeElement.querySelector('.date-input-addon') as HTMLElement).click();
    await shown;
    fixture.detectChanges();
    fixture.debugElement.injector.get(ApplicationRef).tick();
    const target = Array.from(
      document.querySelectorAll<HTMLElement>('bs-datepicker-container td span:not(.is-other-month)')
    ).find(element => element.textContent?.trim() === String(day))!;
    expect(target)
      .withContext(`day ${day}: ${document.querySelector('bs-datepicker-container')?.textContent}`)
      .toBeDefined();
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    target.click();
    fixture.detectChanges();
    await fixture.whenStable();
  }

  for (const month of ['2026-10', '2027-04']) {
    for (const [from, day] of [
      [3, 4],
      [4, 5],
      [5, 3],
    ]) {
      it(`keeps real calendar selection ${month}-0${from} to day ${day} at UTC midnight`, async () => {
        const { fixture, formComponent } = await createFormAndWaitForReady({
          name: 'date-picker-writeback',
          componentDefinitions: [
            {
              name: 'date',
              model: { class: 'DateInputModel', config: { value: `${month}-0${from}T00:00:00.000Z` } },
              component: { class: 'DateInputComponent', config: { dateFormat: 'YYYY-MM-DD' } },
            },
          ],
        });
        const component = fixture.debugElement.query(By.directive(DateInputComponent))
          .componentInstance as DateInputComponent;
        const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
        const control = component.formControl;
        const observed: string[] = [];
        control.valueChanges.subscribe(value =>
          observed.push(value instanceof Date ? value.toISOString() : String(value))
        );
        await clickCalendarDay(fixture, day);
        const expected = `${month}-0${day}`;
        expect(input.value).toBe(expected);
        expect((control.value as Date).toISOString()).toBe(`${expected}T00:00:00.000Z`);
        expect(observed.length).toBeGreaterThan(0);
        expect(observed.every(value => value === `${expected}T00:00:00.000Z`)).toBeTrue();
        expect(control.dirty).toBeTrue();
        expect(control.touched).toBeTrue();
        expect(formComponent.form?.dirty).toBeTrue();
        await setControlValue(control, `${expected}T00:00:00.000Z`, { emitEvent: false });
        fixture.detectChanges();
        await fixture.whenStable();
        expect(input.value).toBe(expected);
        expect(control.valid).toBeTrue();
      }, 15_000);
    }
  }

  for (const config of [
    { enableTimePicker: true },
    { bsFullConfig: { dateInputFormat: 'YYYY-MM-DD', useUtc: false } },
    { bsFullConfig: { dateInputFormat: 'YYYY-MM-DD', useUtc: true } },
    { robustParsing: false },
  ]) {
    it(`preserves timestamp clock time for an explicitly configured picker ${JSON.stringify(config)}`, async () => {
      const initial = new Date('2026-10-03T00:00:00.000Z');
      const { fixture } = await createFormAndWaitForReady({
        name: 'configured-date-picker',
        componentDefinitions: [
          {
            name: 'date',
            model: { class: 'DateInputModel', config: { value: initial } },
            component: { class: 'DateInputComponent', config: { dateFormat: 'YYYY-MM-DD', ...config } },
          },
        ],
      });
      const component = fixture.debugElement.query(By.directive(DateInputComponent))
        .componentInstance as DateInputComponent;
      const utcPicker = 'bsFullConfig' in config && config.bsFullConfig?.useUtc;
      // Explicit useUtc retains ngx's existing UTC-as-local value conversion.
      const displayedInitial = utcPicker
        ? new Date(2026, 9, 3, initial.getUTCHours(), initial.getUTCMinutes())
        : initial;
      expect(component.formControl.value).toEqual(displayedInitial);
      expect(component.formControl.pristine).toBeTrue();
      await clickCalendarDay(fixture, 4);
      const expected = new Date(
        2026,
        9,
        4,
        utcPicker ? initial.getUTCHours() : initial.getHours(),
        utcPicker ? initial.getUTCMinutes() : initial.getMinutes()
      );
      expect(component.formControl.value).toEqual(expected);
      expect(component.enableTimePicker).toBe(!!('enableTimePicker' in config && config.enableTimePicker));
    });
  }

  it('preserves full programmatic timestamps and their local clock time on a calendar edit', async () => {
    const initial = new Date('2026-10-03T10:15:00.000Z');
    const { fixture } = await createFormAndWaitForReady({
      name: 'timestamp-date-picker',
      componentDefinitions: [
        {
          name: 'date',
          model: { class: 'DateInputModel', config: { value: initial } },
          component: { class: 'DateInputComponent', config: { dateFormat: 'YYYY-MM-DD' } },
        },
      ],
    });
    const component = fixture.debugElement.query(By.directive(DateInputComponent))
      .componentInstance as DateInputComponent;
    const written = '2026-10-03T10:15:00.789Z';
    await setControlValue(component.formControl, written, { emitEvent: false });
    fixture.detectChanges();
    await fixture.whenStable();
    expect((component.formControl.value as Date).toISOString()).toBe(written);
    expect(component.formControl.pristine).toBeTrue();
    await clickCalendarDay(fixture, 4);
    expect(component.formControl.value).toEqual(new Date(2026, 9, 4, initial.getHours(), initial.getMinutes()));
  });

  for (const serverDay of [3, 4]) {
    it(`keeps the datepicker valid and displays the saved day ${serverDay} after ISO writeback`, async () => {
      const original = new Date(2026, 9, 3);
      const saved = new Date(2026, 9, serverDay);
      const { fixture, formComponent } = await createFormAndWaitForReady({
        name: 'date-writeback',
        componentDefinitions: [
          {
            name: 'date',
            model: { class: 'DateInputModel', config: { value: original } },
            component: { class: 'DateInputComponent' },
          },
        ],
      });
      const control = formComponent.form!.get('date')!;
      const changes: unknown[] = [];
      control.valueChanges.subscribe(value => changes.push(value));
      await setControlValue(control, saved.toISOString(), { emitEvent: false });
      fixture.detectChanges();
      await fixture.whenStable();
      const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
      expect(changes).toEqual([]);
      expect(control.value).toEqual(saved);
      expect(control.valid).toBeTrue();
      expect(control.pristine).toBeTrue();
      expect(input.value).toBe(`2026/10/0${serverDay}`);
      // bsValue is a write-only input; verify the rendered calendar selection.
      (fixture.nativeElement.querySelector('.date-input-addon') as HTMLElement).click();
      fixture.detectChanges();
      await fixture.whenStable();
      const selectedDay = document.querySelector('bs-datepicker-container .bs-datepicker-body .selected');
      expect(selectedDay?.textContent?.trim()).toBe(String(serverDay));
    });
  }

  it('marks a populated date dirty after time-only edits and keeps the displayed day', async () => {
    const initialDate = new Date(2026, 9, 3, 12);
    const { fixture, formComponent } = await createFormAndWaitForReady(
      {
        name: 'date-time-edit',
        componentDefinitions: [
          {
            name: 'date',
            model: { class: 'DateInputModel', config: { value: initialDate } },
            component: { class: 'DateInputComponent', config: { enableTimePicker: true } },
          },
        ],
      },
      { editMode: true }
    );
    const date = formComponent.form!.get('date')!;
    const root = fixture.nativeElement as HTMLElement;
    const dateInput = root.querySelector<HTMLInputElement>('input[type="text"]')!;
    await setControlValue(date, new Date(2026, 9, 4, 12), { emitEvent: false });
    expect(date.pristine).toBeTrue();
    expect(formComponent.hasChangesToSave()).toBeFalse();
    expect(dateInput.value).toBe('2026/10/04');

    setTime(root);

    expect(date.value).toEqual(new Date(2026, 9, 4, 18, 45));
    expect(dateInput.value).toBe('2026/10/04');
    expect(date.dirty).toBeTrue();
    expect(formComponent.hasChangesToSave()).toBeTrue();
    const unload = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    formComponent.protectUnresolvedConflictNavigation(unload);
    expect(unload.defaultPrevented).toBeTrue();

    setTime(root, '19:00');

    expect(date.value).toEqual(new Date(2026, 9, 4, 19));
    expect(dateInput.value).toBe('2026/10/04');
  });

  for (const datePath of ['date', 'schedule.date']) {
    it(`enables Save after a time-only edit to ${datePath} when a related display control is already dirty`, async () => {
      const displayName = datePath === 'date' ? 'relatedTitle' : 'date';
      const dateField = timeDateField();
      const { fixture, formComponent } = await createFormAndWaitForReady(
        {
          name: 'date-time-with-related-display',
          relatedRecords: {
            displayTargets: [{ metadataPointer: `/${displayName}`, relationId: 'activity' }],
            relations: [{ relationId: 'activity', referenceTokens: ['reference'] }],
            sources: [],
          },
          componentDefinitions: [
            {
              name: 'reference',
              component: { class: 'SimpleInputComponent' },
              model: { class: 'SimpleInputModel', config: { value: 'activity-oid' } },
            },
            {
              name: displayName,
              component: { class: 'SimpleInputComponent' },
              model: { class: 'SimpleInputModel', config: { value: 'Related title' } },
            },
            datePath === 'date'
              ? dateField
              : {
                  name: 'schedule',
                  model: { class: 'GroupModel' },
                  component: { class: 'GroupComponent', config: { componentDefinitions: [dateField] } },
                },
            { name: 'save', component: { class: 'SaveButtonComponent', config: { disableWhenPristine: true } } },
          ],
        },
        { editMode: true, oid: 'oid-123' }
      );
      const form = formComponent.form!;
      const date = form.get(datePath)!;
      const root = fixture.nativeElement as HTMLElement;
      const saveButton = root.querySelector<HTMLButtonElement>('redbox-form-save-button button')!;
      form.get(displayName)!.markAsDirty();
      fixture.detectChanges();

      expect(form.dirty).toBeTrue();
      expect(date.pristine).toBeTrue();
      expect(saveButton.disabled).toBeTrue();

      setTime(root);
      fixture.detectChanges();

      expect(date.dirty).toBeTrue();
      expect(saveButton.disabled).toBeFalse();
    });
  }

  it('keeps the default Save button disabled after a time-only edit to an active related display date in a tab', async () => {
    const { fixture, formComponent } = await createTabbedTimeForm('date');
    const root = fixture.nativeElement as HTMLElement;
    const date = formComponent.form!.get('date')!;
    const originalValue = date.value;
    const saveButton = root.querySelector<HTMLButtonElement>('redbox-form-save-button button')!;
    expect(saveButton.disabled).toBeTrue();

    setTime(root);
    fixture.detectChanges();

    expect(date.value).not.toEqual(originalValue);
    expect(formComponent.hasChangesToSave()).toBeFalse();
    expect(saveButton.disabled).toBeTrue();
    const unload = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    formComponent.protectUnresolvedConflictNavigation(unload);
    expect(unload.defaultPrevented).toBeFalse();
  });

  it('enables Save for a time-only persisted date edit in a tab while a related display control is dirty', async () => {
    const { fixture, formComponent } = await createTabbedTimeForm('relatedTitle');
    const form = formComponent.form!;
    const date = form.get('date')!;
    const originalValue = date.value;
    const root = fixture.nativeElement as HTMLElement;
    const saveButton = root.querySelector<HTMLButtonElement>('redbox-form-save-button button')!;
    form.get('relatedTitle')!.markAsDirty();
    fixture.detectChanges();
    expect(form.dirty).toBeTrue();
    expect(date.pristine).toBeTrue();
    expect(saveButton.disabled).toBeTrue();

    setTime(root);
    fixture.detectChanges();

    expect(date.dirty).toBeTrue();
    expect(saveButton.disabled).toBeFalse();

    date.markAsPristine();
    date.setValue(originalValue);
    fixture.detectChanges();

    expect(form.dirty).toBeTrue();
    expect(saveButton.disabled).toBeTrue();
  });

  it('keeps repeated time edits on the same local day in Adelaide', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady(
      {
        name: 'adelaide-time-edit',
        componentDefinitions: [timeDateField()],
      },
      { editMode: true }
    );
    const root = fixture.nativeElement as HTMLElement;
    const date = formComponent.form!.get('date')!;
    await setControlValue(date, new Date('2026-10-04T12:00:00+10:30'), { emitEvent: false });
    const field = fixture.debugElement.query(By.directive(DateInputComponent)).componentInstance as DateInputComponent;
    const previousZone = Settings.defaultZone;
    Settings.defaultZone = 'Australia/Adelaide';
    try {
      expect(field.timeText).toBe('12:00');
      setTime(root);
      expect(date.value).toEqual(new Date('2026-10-04T18:45:00+10:30'));

      setTime(root, '19:00');
      expect(date.value).toEqual(new Date('2026-10-04T19:00:00+10:30'));
      expect(field.timeText).toBe('19:00');
    } finally {
      Settings.defaultZone = previousZone;
    }
  });

  it('enables Save when async validation succeeds after a time-only edit', async () => {
    const { fixture, formComponent } = await createFormAndWaitForReady(
      {
        name: 'async-time-form',
        componentDefinitions: [timeDateField(), { name: 'save', component: { class: 'SaveButtonComponent' } }],
      },
      { editMode: true, oid: 'async-oid' }
    );
    const form = formComponent.form!;
    const validation = new Subject<ValidationErrors | null>();
    form.get('date')!.setAsyncValidators(() => validation);
    const root = fixture.nativeElement as HTMLElement;
    const saveButton = root.querySelector<HTMLButtonElement>('redbox-form-save-button button')!;

    setTime(root);
    fixture.detectChanges();
    expect(form.pending).toBeTrue();
    expect(saveButton.disabled).toBeTrue();

    validation.next(null);
    validation.complete();
    fixture.detectChanges();

    expect(form.valid).toBeTrue();
    expect(formComponent.hasChangesToSave()).toBeTrue();
    expect(saveButton.disabled).toBeFalse();
  });

  it('should render Date input component from default value', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      debugValue: true,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'date_test',
          model: {
            class: 'DateInputModel',
            config: {
              value: new Date('2025-08-10T10:00:00Z'),
            },
          },
          component: {
            class: 'DateInputComponent',
            config: {},
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const inputElement = compiled.querySelector('input[type="text"]');
    expect((inputElement as HTMLInputElement).value).toEqual('2025/08/10');
  });

  it('should render Date input component from value', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing',
      debugValue: true,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'date_test',
          model: {
            class: 'DateInputModel',
            config: {
              value: new Date('2025-08-10T10:00:00Z'),
            },
          },
          component: {
            class: 'DateInputComponent',
            config: {},
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const inputElement = compiled.querySelector('input[type="text"]');
    expect((inputElement as HTMLInputElement).value).toEqual('2025/08/10');
  });

  it('should render Date input component from ISO8601 string value', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_iso_string',
      debugValue: true,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'date_test',
          model: {
            class: 'DateInputModel',
            config: {
              value: '2025-08-10T10:00:00.000Z' as unknown as Date,
            },
          },
          component: {
            class: 'DateInputComponent',
            config: {},
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const inputElement = compiled.querySelector('input[type="text"]');
    expect((inputElement as HTMLInputElement).value).toEqual('2025/08/10');
  });

  it('should render a date-only ISO string without timezone shifting', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_iso_date_only_string',
      debugValue: true,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'date_test',
          model: {
            class: 'DateInputModel',
            config: {
              value: '2017-02-03' as unknown as Date,
            },
          },
          component: {
            class: 'DateInputComponent',
            config: {},
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const inputElement = compiled.querySelector('input[type="text"]');
    expect((inputElement as HTMLInputElement).value).toEqual('2017/02/03');
  });

  it('should render the default placeholder for empty values', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_empty',
      debugValue: true,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'date_test',
          model: {
            class: 'DateInputModel',
            config: {},
          },
          component: {
            class: 'DateInputComponent',
            config: {},
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const inputElement = compiled.querySelector('input[type="text"]') as HTMLInputElement;

    expect(inputElement.placeholder).toEqual('yyyy/mm/dd');
  });

  it('should parse alternative separator and reformat on blur', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_blur',
      debugValue: true,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'date_test',
          model: {
            class: 'DateInputModel',
            config: {},
          },
          component: {
            class: 'DateInputComponent',
            config: {},
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const inputElement = compiled.querySelector('input[type="text"]') as HTMLInputElement;

    expect(inputElement.value).toEqual('');

    inputElement.value = '2011-11-24';
    inputElement.dispatchEvent(new Event('input'));
    inputElement.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(inputElement.value).toEqual('2011/11/24');
    const dateInputDebug = fixture.debugElement.query(By.directive(DateInputComponent));
    const dateInputComp = dateInputDebug.componentInstance as DateInputComponent;
    expect(dateInputComp.model?.formControl?.value).toEqual(new Date(Date.UTC(2011, 10, 24)));
  });

  it('should revert to last valid value on blur when text cannot be parsed', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_revert',
      debugValue: true,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'date_test',
          model: {
            class: 'DateInputModel',
            config: {
              value: new Date('2025-08-10T10:00:00Z'),
            },
          },
          component: {
            class: 'DateInputComponent',
            config: {},
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const inputElement = compiled.querySelector('input[type="text"]') as HTMLInputElement;

    expect(inputElement.value).toEqual('2025/08/10');

    inputElement.value = 'not a date';
    inputElement.dispatchEvent(new Event('input'));
    inputElement.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    await fixture.whenStable();

    const dateInputDebug = fixture.debugElement.query(By.directive(DateInputComponent));
    const dateInputComp = dateInputDebug.componentInstance as DateInputComponent;

    expect(inputElement.value).toEqual('2025/08/10');
    expect(dateInputComp.model?.formControl?.value).toEqual(new Date('2025-08-10T10:00:00Z'));
  });

  it('should not parse alternative formats when robustParsing is disabled', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_optout',
      debugValue: true,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'date_test',
          model: {
            class: 'DateInputModel',
            config: {},
          },
          component: {
            class: 'DateInputComponent',
            config: {
              robustParsing: false,
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const inputElement = compiled.querySelector('input[type="text"]') as HTMLInputElement;

    inputElement.value = '2011-11-24';
    inputElement.dispatchEvent(new Event('input'));
    inputElement.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(inputElement.value).toEqual('2011-11-24');
    const dateInputDebug = fixture.debugElement.query(By.directive(DateInputComponent));
    const dateInputComp = dateInputDebug.componentInstance as DateInputComponent;
    expect(dateInputComp.model?.formControl?.value as unknown).toEqual('2011-11-24');
  });

  it('should allow clearing the date value without reverting', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_clear',
      debugValue: true,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'date_test',
          model: {
            class: 'DateInputModel',
            config: {
              value: new Date('2025-08-10T10:00:00Z'),
            },
          },
          component: {
            class: 'DateInputComponent',
            config: {},
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const inputElement = compiled.querySelector('input[type="text"]') as HTMLInputElement;

    expect(inputElement.value).toEqual('2025/08/10');

    inputElement.value = '';
    inputElement.dispatchEvent(new Event('input'));
    inputElement.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    await fixture.whenStable();

    const dateInputDebug = fixture.debugElement.query(By.directive(DateInputComponent));
    const dateInputComp = dateInputDebug.componentInstance as DateInputComponent;

    expect(inputElement.value).toEqual('');
    expect(dateInputComp.model?.formControl?.value).toBeNull();
  });

  it('should clear the input on blur when invalid text is entered with no prior value', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_clear_invalid_no_value',
      debugValue: true,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'date_test',
          model: {
            class: 'DateInputModel',
            config: {},
          },
          component: {
            class: 'DateInputComponent',
            config: {},
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const inputElement = compiled.querySelector('input[type="text"]') as HTMLInputElement;

    expect(inputElement.value).toEqual('');

    inputElement.value = 'abcde';
    inputElement.dispatchEvent(new Event('input'));
    inputElement.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(inputElement.value).toEqual('');
    const dateInputDebug = fixture.debugElement.query(By.directive(DateInputComponent));
    const dateInputComp = dateInputDebug.componentInstance as DateInputComponent;
    expect(dateInputComp.model?.formControl?.value).toBeNull();
  });

  it('should revert when bsDatepicker pushes an invalid Date directly to the form control', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_invalid_date_push',
      debugValue: true,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'date_test',
          model: {
            class: 'DateInputModel',
            config: {
              value: new Date('2025-08-10T10:00:00Z'),
            },
          },
          component: {
            class: 'DateInputComponent',
            config: {},
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const compiled = fixture.nativeElement as HTMLElement;
    const inputElement = compiled.querySelector('input[type="text"]') as HTMLInputElement;

    expect(inputElement.value).toEqual('2025/08/10');

    const dateInputDebug = fixture.debugElement.query(By.directive(DateInputComponent));
    const dateInputComp = dateInputDebug.componentInstance as DateInputComponent;

    dateInputComp.model?.formControl?.setValue(new Date('not a date'));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(dateInputComp.model?.formControl?.value).toEqual(new Date('2025-08-10T10:00:00Z'));
    expect(inputElement.value).toEqual('2025/08/10');
  });

  it('should emit a value change when typed text is normalized to a Date', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_emit_normalized_text',
      debugValue: true,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'date_test',
          model: {
            class: 'DateInputModel',
            config: {},
          },
          component: {
            class: 'DateInputComponent',
            config: {},
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const inputElement = fixture.nativeElement.querySelector('input[type="text"]') as HTMLInputElement;
    const dateInputDebug = fixture.debugElement.query(By.directive(DateInputComponent));
    const dateInputComp = dateInputDebug.componentInstance as DateInputComponent;
    const emittedValues: unknown[] = [];
    dateInputComp.model?.formControl?.valueChanges.subscribe(value => emittedValues.push(value));

    inputElement.value = '2026/06/10';
    inputElement.dispatchEvent(new Event('input', { bubbles: true }));
    inputElement.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(emittedValues.some(value => value instanceof Date && value.getUTCFullYear() === 2026)).toBeTrue();
  });

  it('should ignore blur caused by a datepicker click and accept the selected date', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_deferred_blur',
      debugValue: true,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'date_test',
          model: {
            class: 'DateInputModel',
            config: {
              value: new Date('2026-06-09T00:00:00Z'),
            },
          },
          component: {
            class: 'DateInputComponent',
            config: {},
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const inputElement = fixture.nativeElement.querySelector('input[type="text"]') as HTMLInputElement;
    const dateInputDebug = fixture.debugElement.query(By.directive(DateInputComponent));
    const dateInputComp = dateInputDebug.componentInstance as DateInputComponent;

    inputElement.focus();
    spyOnProperty(dateInputComp.datepicker, 'isOpen').and.returnValue(true);
    dateInputComp.onCalendarMouseDown();
    inputElement.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
    dateInputComp.onDatepickerValueChange(new Date(Date.UTC(2026, 5, 10)));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(dateInputComp.model?.formControl?.value).toEqual(new Date(Date.UTC(2026, 5, 10)));
  });

  it('should mark the form dirty when a date is selected from the datepicker', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_datepicker_dirty',
      debugValue: true,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'date_test',
          model: {
            class: 'DateInputModel',
            config: {},
          },
          component: {
            class: 'DateInputComponent',
            config: {},
          },
        },
      ],
    };

    const { fixture, formComponent } = await createFormAndWaitForReady(formConfig);
    const dateInputDebug = fixture.debugElement.query(By.directive(DateInputComponent));
    const dateInputComp = dateInputDebug.componentInstance as DateInputComponent;
    const eventBus = TestBed.inject(FormComponentEventBus) as FormComponentEventBus;
    const emittedEvents: any[] = [];
    const subscription = eventBus
      .select$(FormComponentEventType.FORM_STATUS_DIRTY_REQUEST)
      .subscribe((event: unknown) => {
        emittedEvents.push(event);
      });

    expect(formComponent.form?.dirty).toBeFalse();
    expect(dateInputComp.model?.formControl?.dirty).toBeFalse();

    spyOnProperty(dateInputComp.datepicker, 'isOpen').and.returnValue(true);
    dateInputComp.onCalendarMouseDown();
    dateInputComp.onDatepickerValueChange(new Date(Date.UTC(2026, 5, 10)));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(dateInputComp.model?.formControl?.value).toEqual(new Date(Date.UTC(2026, 5, 10)));
    expect(dateInputComp.model?.formControl?.dirty).toBeTrue();
    expect(formComponent.form?.dirty).toBeTrue();
    const datepickerDirtyEvent = emittedEvents.find(
      event => event.fieldId === 'date_test' && event.reason === 'datepicker.selection'
    );
    expect(datepickerDirtyEvent?.type).toBe(FormComponentEventType.FORM_STATUS_DIRTY_REQUEST);
    subscription.unsubscribe();
  });

  it('should not leave ignoreNextBlur stuck after icon-opened datepicker flow', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_icon_blur',
      debugValue: true,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'date_test',
          model: {
            class: 'DateInputModel',
            config: {
              value: new Date('2026-06-09T00:00:00Z'),
            },
          },
          component: {
            class: 'DateInputComponent',
            config: {},
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const inputElement = fixture.nativeElement.querySelector('input[type="text"]') as HTMLInputElement;
    const dateInputDebug = fixture.debugElement.query(By.directive(DateInputComponent));
    const dateInputComp = dateInputDebug.componentInstance as DateInputComponent;

    spyOnProperty(dateInputComp.datepicker, 'isOpen').and.returnValue(true);

    // Simulate the icon-opened flow: the input blurs before the datepicker opens,
    // so when the user later clicks a date the input is already unfocused.
    dateInputComp.onCalendarMouseDown();

    dateInputComp.onDatepickerValueChange(new Date(Date.UTC(2026, 5, 10)));
    expect(dateInputComp.model?.formControl?.value).toEqual(new Date(Date.UTC(2026, 5, 10)));

    // A subsequent manual blur should still be processed.
    inputElement.value = '2026/06/11';
    inputElement.dispatchEvent(new Event('input', { bubbles: true }));
    inputElement.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(dateInputComp.model?.formControl?.value).toEqual(new Date(Date.UTC(2026, 5, 11)));
  });

  it('should accept datepicker selection when robustParsing is disabled', async () => {
    const formConfig: FormConfigFrame = {
      name: 'testing_datepicker_non_robust',
      debugValue: true,
      defaultComponentConfig: {
        defaultComponentCssClasses: 'row',
      },
      editCssClasses: 'redbox-form form',
      componentDefinitions: [
        {
          name: 'date_test',
          model: {
            class: 'DateInputModel',
            config: {
              value: new Date('2025-08-10T10:00:00Z'),
            },
          },
          component: {
            class: 'DateInputComponent',
            config: {
              robustParsing: false,
            },
          },
        },
      ],
    };

    const { fixture } = await createFormAndWaitForReady(formConfig);
    const dateInputDebug = fixture.debugElement.query(By.directive(DateInputComponent));
    const dateInputComp = dateInputDebug.componentInstance as DateInputComponent;

    dateInputComp.onDatepickerValueChange(new Date(Date.UTC(2026, 5, 10)));
    expect(dateInputComp.model?.formControl?.value).toEqual(new Date(Date.UTC(2026, 5, 10)));
  });
});
