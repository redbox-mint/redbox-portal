import { FormControl, ValidatorFn } from '@angular/forms';
import type { CustomSetValueControl } from '../form-state/custom-set-value.control';
import {
  Component,
  DestroyRef,
  ElementRef,
  HostListener,
  Input,
  ViewChild,
  ViewEncapsulation,
  inject,
  ChangeDetectionStrategy,
} from '@angular/core';
import {
  FormFieldBaseComponent,
  FormFieldCompMapEntry,
  FormFieldModel,
  ModifyOptions,
  TranslationService,
} from '@researchdatabox/portal-ng-common';
import { DateInputFieldComponentConfig } from '@researchdatabox/sails-ng-common';
import {
  DateInputComponentName,
  DateInputModelName,
  type DateInputFieldComponentConfigFrame,
  type DateInputFieldModelConfigFrame,
  type DateInputModelValueType,
} from '@researchdatabox/sails-ng-common';
import { mapMomentToLuxonFormat } from '@researchdatabox/sails-ng-common';
import { DateTime } from 'luxon';
import { BsDatepickerConfig, BsDatepickerDirective, BsLocaleService } from 'ngx-bootstrap/datepicker';
import { formatDate, getLocale } from 'ngx-bootstrap/chronos';
import { isUndefined as _isUndefined, isEmpty as _isEmpty, isNull as _isNull } from 'lodash-es';
import { createFormStatusDirtyRequestEvent, FormComponentEventBus } from '../form-state';

function normalizeDateInputValue(value: unknown, parseDateOnlyIso: boolean = false): Date | null | undefined {
  if (_isUndefined(value) || _isNull(value)) {
    return value as null | undefined;
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }

  if (typeof value === 'string') {
    const trimmedValue = value.trim();
    if (trimmedValue === '') {
      return null;
    }

    const isDateOnlyIso = /^\d{4}-\d{2}-\d{2}$/.test(trimmedValue);
    if (isDateOnlyIso && !parseDateOnlyIso) {
      return undefined;
    }

    const isoDate = DateTime.fromISO(trimmedValue, { zone: 'utc' });
    if (isoDate.isValid) {
      return isoDate.toJSDate();
    }

    const jsDate = new Date(trimmedValue);
    if (!Number.isNaN(jsDate.getTime())) {
      return jsDate;
    }
  }

  return undefined;
}

function areDateInputValuesEqual(left: unknown, right: unknown): boolean {
  const normalizedLeft = normalizeDateInputValue(left, true);
  const normalizedRight = normalizeDateInputValue(right, true);

  if (normalizedLeft === undefined || normalizedRight === undefined) {
    return left === right;
  }

  if (normalizedLeft === null || normalizedRight === null) {
    return normalizedLeft === normalizedRight;
  }

  return normalizedLeft.getTime() === normalizedRight.getTime();
}

function isInvalidDateValue(value: unknown): boolean {
  if (value instanceof Date) return Number.isNaN(value.getTime());
  if (typeof value === 'string') return value.trim().toLowerCase() === 'invalid date';
  return false;
}

function detectSeparator(text: string): string | undefined {
  const match = text.match(/[\/\-\.\s]/);
  return match ? match[0] : undefined;
}

export function parseFreeTextDate(rawText: string | null | undefined, dateFormat: string): Date | null | undefined {
  if (!rawText || rawText.trim() === '') {
    return null;
  }

  const text = rawText.trim();
  const sep = detectSeparator(dateFormat) || '/';
  const luxonFmt = mapMomentToLuxonFormat(dateFormat);

  function tryParse(val: string, fmt: string): Date | undefined {
    const dt = DateTime.fromFormat(val, fmt, { zone: 'utc' });
    if (dt.isValid) {
      return dt.toJSDate();
    }
    return undefined;
  }

  let result = tryParse(text, luxonFmt);
  if (result !== undefined) return result;

  const textSep = detectSeparator(text);
  if (textSep && textSep !== sep) {
    const normalizedText = text.split(textSep).join(sep);
    result = tryParse(normalizedText, luxonFmt);
    if (result !== undefined) return result;
  }

  const textParts = text.split(textSep || sep);
  if (textParts.length === 3) {
    const formatParts = dateFormat.split(sep);
    if (formatParts.length === 3) {
      const fmtYearPos = formatParts.findIndex(p => /Y/.test(p));
      const fmtMonthPos = formatParts.findIndex(p => p === 'MM');
      const fmtDayPos = formatParts.findIndex(p => /^D/.test(p));

      if (fmtYearPos !== -1 && fmtMonthPos !== -1 && fmtDayPos !== -1) {
        const interpretations: [number, number, number][] = [
          [0, 1, 2],
          [2, 1, 0],
          [2, 0, 1],
        ];

        const defaultInterp: [number, number, number] = [fmtYearPos, fmtMonthPos, fmtDayPos];
        const candidates: Array<{ date: Date; interpretation: [number, number, number] }> = [];

        for (const interpretation of interpretations) {
          if (
            interpretation[0] === defaultInterp[0] &&
            interpretation[1] === defaultInterp[1] &&
            interpretation[2] === defaultInterp[2]
          ) {
            continue;
          }

          const yearVal = textParts[interpretation[0]];
          const monthVal = textParts[interpretation[1]];
          const dayVal = textParts[interpretation[2]];

          if (!yearVal || !monthVal || !dayVal) continue;

          const monthNumber = Number(monthVal);
          const dayNumber = Number(dayVal);

          if (!Number.isInteger(monthNumber) || monthNumber < 1 || monthNumber > 12) {
            continue;
          }

          if (!Number.isInteger(dayNumber) || dayNumber < 1 || dayNumber > 31) {
            continue;
          }

          const reconstructed = new Array<string>(3);
          reconstructed[fmtYearPos] = yearVal;
          reconstructed[fmtMonthPos] = monthVal;
          reconstructed[fmtDayPos] = dayVal;
          const reassembled = reconstructed.join(sep);

          const dt = tryParse(reassembled, luxonFmt);
          if (dt !== undefined) {
            candidates.push({ date: dt, interpretation });
          }
        }

        if (candidates.length === 1) {
          return candidates[0].date;
        }

        if (candidates.length > 1) {
          candidates.sort((left, right) => {
            for (let index = 0; index < left.interpretation.length; index += 1) {
              const delta = left.interpretation[index] - right.interpretation[index];
              if (delta !== 0) {
                return delta;
              }
            }

            return 0;
          });

          return candidates[0].date;
        }
      }
    }
  }

  const isoDate = DateTime.fromISO(text);
  if (isoDate.isValid) {
    return isoDate.toJSDate();
  }

  return undefined;
}

class DateInputFormControl extends FormControl<DateInputModelValueType> implements CustomSetValueControl {
  utcPickerControl?: FormControl<DateInputModelValueType>;
  private readonly pickerValidator: ValidatorFn = () => this.utcPickerControl?.errors ?? null;

  enableUtcPicker(): void {
    if (this.utcPickerControl) return;
    // ngx-bootstrap shows UTC clock fields using local Date objects. Keep
    // those display values out of the control that supplies the save payload.
    const picker = (this.utcPickerControl = new FormControl(this.value));
    picker.valueChanges.subscribe(value => {
      const date = value instanceof Date ? DateTime.fromJSDate(value) : undefined;
      this.setValue(date?.isValid ? date.setZone('utc', { keepLocalTime: true }).toJSDate() : (value ?? null), {
        emitModelToViewChange: false,
      });
      if (picker.dirty) this.markAsDirty();
      if (picker.touched) this.markAsTouched();
    });
    picker.statusChanges.subscribe(() => this.updateValueAndValidity({ emitEvent: false }));
    this.registerOnDisabledChange(disabled => {
      if (disabled) picker.disable({ emitEvent: false });
      else picker.enable({ emitEvent: false });
    });
    if (this.disabled) picker.disable({ emitEvent: false });
    this.addValidators(this.pickerValidator);
  }

  override setValue(value: DateInputModelValueType, options?: Parameters<FormControl['setValue']>[1]): void {
    if (this.utcPickerControl && options?.emitModelToViewChange !== false) {
      this.utcPickerControl.setValue(value, { emitEvent: false });
    }
    super.setValue(value, options);
  }

  public setCustomValue(value: unknown, options?: ModifyOptions): void {
    const normalized = normalizeDateInputValue(value, true);
    if (normalized === undefined) throw new TypeError('A date control requires a valid date, ISO date string or null.');
    this.setValue(normalized, options);
  }
}

/** Calendar dates are strings in the record; only the picker uses local Date objects. */
function normalizeCalendarDate(value: unknown): string | null | undefined {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return DateTime.fromJSDate(value).toISODate() ?? undefined;
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(text)) return undefined;
  return DateTime.fromISO(text, { setZone: true }).toISODate() ?? undefined;
}

class CalendarDateFormControl extends FormControl<DateInputModelValueType> implements CustomSetValueControl {
  readonly pickerControl: FormControl<Date | null>;
  private readonly pickerValidator: ValidatorFn = () => this.pickerControl.errors;
  private minimumDay: string | null = null;
  private maximumDay: string | null = null;
  private readonly boundsValidator: ValidatorFn = control => {
    const day = normalizeCalendarDate(control.value);
    if (!day) return null;
    if (this.minimumDay && day < this.minimumDay) {
      return {
        dateMin: {
          class: 'min',
          message: '@validator-error-min',
          params: { requiredThreshold: this.minimumDay, actual: day },
        },
      };
    }
    if (this.maximumDay && day > this.maximumDay) {
      return {
        dateMax: {
          class: 'max',
          message: '@validator-error-max',
          params: { requiredThreshold: this.maximumDay, actual: day },
        },
      };
    }
    return null;
  };

  constructor(value: string | null) {
    super(value);
    this.pickerControl = new FormControl(this.toPickerDate(value));
    this.setValidators(null);
    this.pickerControl.valueChanges.subscribe(picked => {
      // Invalid typed text is handled by the component's blur parser.
      if (normalizeCalendarDate(picked) === undefined) return;
      this.setValue(picked);
      this.markAsDirty();
      this.markAsTouched();
    });
    this.pickerControl.statusChanges.subscribe(() => this.updateValueAndValidity({ emitEvent: false }));
    this.registerOnDisabledChange(disabled => {
      if (disabled) this.pickerControl.disable({ emitEvent: false });
      else this.pickerControl.enable({ emitEvent: false });
    });
  }

  private toPickerDate(value: string | null): Date | null {
    return value === null ? null : DateTime.fromISO(value).toJSDate();
  }

  override setValue(value: DateInputModelValueType, options?: Parameters<FormControl['setValue']>[1]): void {
    const day = normalizeCalendarDate(value);
    if (day === undefined) throw new TypeError('A calendar date requires a valid date, ISO date string or null.');
    const display = this.toPickerDate(day);
    if (this.pickerControl.value?.getTime() !== display?.getTime()) {
      this.pickerControl.setValue(display, { emitEvent: false });
    }
    super.setValue(day, options);
  }

  setCustomValue(value: DateInputModelValueType, options?: ModifyOptions): void {
    this.setValue(value, options);
  }

  setDateBounds(minimum?: Date, maximum?: Date): void {
    const minimumDay = normalizeCalendarDate(minimum) ?? null;
    const maximumDay = normalizeCalendarDate(maximum) ?? null;
    if (minimumDay === this.minimumDay && maximumDay === this.maximumDay) return;
    this.minimumDay = minimumDay;
    this.maximumDay = maximumDay;
    // Notify control and ancestor subscribers, including async validation completion.
    // The value-event producer suppresses unchanged answers; equivalent bounds above
    // must also avoid restarting validation when picker options are refreshed.
    this.updateValueAndValidity();
  }

  override setValidators(validators: ValidatorFn | ValidatorFn[] | null): void {
    super.setValidators([
      ...(Array.isArray(validators) ? validators : validators ? [validators] : []),
      this.pickerValidator,
      this.boundsValidator,
    ]);
  }
}

export class DateInputModel extends FormFieldModel<DateInputModelValueType> {
  public override logName = DateInputModelName;
  public enableTimePicker: boolean = false;
  public dateFormat: string = '';

  get dateOnly(): boolean {
    return (this.fieldConfig.config as DateInputFieldModelConfigFrame | undefined)?.dateOnly === true;
  }

  protected override postCreateGetFormControl(): FormControl<DateInputModelValueType> {
    return this.dateOnly
      ? new CalendarDateFormControl(normalizeCalendarDate(this.initValue) ?? null)
      : new DateInputFormControl(this.initValue ?? null);
  }

  protected override postCreateGetInitValue(): DateInputModelValueType | undefined {
    if (this.dateOnly) return normalizeCalendarDate(this.fieldConfig.config?.value) ?? null;
    return normalizeDateInputValue(this.fieldConfig.config?.value, true) ?? null;
  }

  public override setValue(value: DateInputModelValueType, opts?: ModifyOptions): void {
    const normalizedValue = this.dateOnly ? normalizeCalendarDate(value) : normalizeDateInputValue(value);
    super.setValue((normalizedValue ?? value) as DateInputModelValueType, opts);
  }

  public override patchValue(value: DateInputModelValueType, opts?: ModifyOptions): void {
    const normalizedValue = this.dateOnly ? normalizeCalendarDate(value) : normalizeDateInputValue(value);
    super.patchValue((normalizedValue ?? value) as DateInputModelValueType, opts);
  }

  public setTimeValue(timeValue: string): void {
    const control = this.formControl;
    if (!this.enableTimePicker || !(control instanceof DateInputFormControl) || !(control.value instanceof Date))
      return;

    const day = DateTime.fromJSDate(control.value).toISODate();
    const date = DateTime.fromISO(`${day}T${timeValue}:00.000`);
    if (!date.isValid || date.toISODate() !== day || date.toMillis() === control.value.getTime()) return;

    control.markAsDirty();
    // The datepicker already displays this local day. Emit the change for validation and Save.
    control.setValue(date.toJSDate(), { emitModelToViewChange: false });
  }
}

let nextCalendarId = 0;

@Component({
  selector: 'redbox-date-input',
  template: `
    @if (isVisible) {
      <ng-container *ngTemplateOutlet="getTemplateRef('before')" />
      <div [class.date-time-inputs]="enableTimePicker">
        <div class="input-group flex-nowrap">
          @if (model?.dateOnly || hasReadonlyLock) {
            <input
              type="text"
              class="form-control date-input-width"
              bsDatepicker
              triggers="manual"
              [readonly]="isReadonly"
              [isDisabled]="isReadonly || isDisabled"
              (click)="toggleDatepicker()"
              #dateInputEl
              [bsConfig]="bsConfig"
              [minDate]="bsConfig.minDate"
              [maxDate]="bsConfig.maxDate"
              [container]="'#' + calendarId"
              [outsideEsc]="false"
              (onShown)="onCalendarShown()"
              (onHidden)="onCalendarHidden()"
              [bsValue]="calendarPickerValue"
              [disabled]="formControl.disabled"
              [attr.aria-labelledby]="layoutLabelId"
              [attr.aria-label]="layoutLabelId ? null : (accessibleFieldLabel | i18next)"
              [attr.required]="isRequired ? '' : null"
              [attr.aria-required]="isRequired ? 'true' : null"
              [attr.aria-invalid]="showInvalidState ? 'true' : null"
              [attr.aria-describedby]="layoutErrorDescription"
              [class.is-valid]="showValidState"
              [class.is-invalid]="showInvalidState"
              [title]="tooltip | i18next"
              [placeholder]="placeholder | i18next"
              (input)="model?.dateOnly && !isReadonly && formControl.markAsDirty()"
              (blur)="onInputBlur($event)"
              (bsValueChange)="onDatepickerValueChange($event)"
            />
          } @else {
            <input
              type="text"
              class="form-control date-input-width"
              bsDatepicker
              triggers="manual"
              [readonly]="isReadonly"
              [isDisabled]="isReadonly || isDisabled"
              (click)="toggleDatepicker()"
              #dateInputEl
              [bsConfig]="bsConfig"
              [minDate]="bsConfig.minDate"
              [maxDate]="bsConfig.maxDate"
              [container]="'#' + calendarId"
              [outsideEsc]="false"
              (onShown)="onCalendarShown()"
              (onHidden)="onCalendarHidden()"
              [formControl]="inputControl"
              [attr.aria-labelledby]="layoutLabelId"
              [attr.aria-label]="layoutLabelId ? null : (accessibleFieldLabel | i18next)"
              [attr.required]="isRequired ? '' : null"
              [attr.aria-required]="isRequired ? 'true' : null"
              [attr.aria-invalid]="showInvalidState ? 'true' : null"
              [attr.aria-describedby]="layoutErrorDescription"
              [class.is-valid]="showValidState"
              [class.is-invalid]="showInvalidState"
              [title]="tooltip | i18next"
              [placeholder]="placeholder | i18next"
              (input)="model?.dateOnly && !isReadonly && formControl.markAsDirty()"
              (blur)="onInputBlur($event)"
              (bsValueChange)="onDatepickerValueChange($event)"
            />
          }
          <div class="input-group-append">
            <button
              #calendarToggle
              type="button"
              class="btn btn-outline-secondary date-input-addon"
              [disabled]="isReadonly || isDisabled"
              [attr.aria-label]="'form-open-date-calendar' | i18next: { field: (accessibleFieldLabel | i18next) }"
              [attr.aria-controls]="calendarId"
              [attr.aria-expanded]="datepicker?.isOpen ?? false"
              (click)="toggleDatepicker()"
            >
              <i class="fa fa-calendar" aria-hidden="true"></i>
            </button>
          </div>
        </div>
        @if (enableTimePicker) {
          <input
            type="time"
            class="form-control"
            [value]="timeText"
            [readonly]="isReadonly"
            [disabled]="formControl.disabled || isDisabled"
            [attr.aria-label]="'form-date-time-label' | i18next: { field: (accessibleFieldLabel | i18next) }"
            [attr.aria-describedby]="layoutErrorDescription"
            (change)="onTimeChange($event)"
          />
        }
      </div>
      <div
        #calendar
        [id]="calendarId"
        class="rb-date-calendar"
        (keydown)="onCalendarKeydown($event)"
        (mousedown)="onCalendarMouseDown()"
      ></div>
      <ng-container *ngTemplateOutlet="getTemplateRef('after')" />
    }
  `,
  styleUrl: './date-input.component.scss',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class DateInputComponent extends FormFieldBaseComponent<DateInputModelValueType> {
  protected override logName = DateInputComponentName;
  public tooltip: string = '';
  public placeholder: string | undefined = 'yyyy/mm/dd';
  private dateFormatDefault: string = 'YYYY/MM/DD';
  private showWeekNumbers: boolean = false;
  private robustParsing: boolean = true;
  private containerClass: string = 'theme-dark-blue';
  public bsConfig: Partial<BsDatepickerConfig> = {};
  public enableTimePickerDefault: boolean = false;
  private lastValidValue: Date | null = null;
  private ignoreNextBlur: boolean = false;
  private datepickerSelectionInProgress: boolean = false;
  private preservePickerUtcDate: boolean = false;
  private readonly eventBus = inject(FormComponentEventBus);
  private readonly calendarI18n = inject(TranslationService);
  private readonly calendarLocale = inject(BsLocaleService);

  @ViewChild(BsDatepickerDirective) datepicker!: BsDatepickerDirective;
  @ViewChild('dateInputEl') dateInputEl?: ElementRef<HTMLInputElement>;
  @ViewChild('calendar') private calendar?: ElementRef<HTMLDivElement>;
  @ViewChild('calendarToggle') private calendarToggle?: ElementRef<HTMLButtonElement>;

  readonly calendarId = 'rb-date-calendar-' + ++nextCalendarId;
  private calendarObserver?: MutationObserver;
  private calendarFocusOnRender?: 'opening' | 'choice' | 'day' | 'previous' | 'next';
  private restoreCalendarFocus = false;

  constructor() {
    super();
    inject(DestroyRef).onDestroy(() => this.calendarObserver?.disconnect());
  }

  get inputControl(): FormControl<DateInputModelValueType> {
    const control = this.formControl;
    if (control instanceof CalendarDateFormControl) return control.pickerControl;
    return (control instanceof DateInputFormControl && control.utcPickerControl) || control;
  }

  get calendarPickerValue(): Date | undefined {
    const value = this.inputControl.value;
    return value instanceof Date ? value : undefined;
  }

  override ngAfterViewInit() {
    // Model-to-view callbacks also run for silent writes and disabled changes.
    this.formControl.registerOnChange(() => this.requestRender());
    this.formControl.registerOnDisabledChange(() => this.requestRender());
    this.syncDateValue(this.formControl?.value);
    this.formControl.valueChanges.subscribe((value: DateInputModelValueType | string) => {
      this.syncDateValue(value);
    });

    super.ngAfterViewInit();
  }

  protected override setPropertiesFromComponentMapEntry(formFieldCompMapEntry: FormFieldCompMapEntry): void {
    super.setPropertiesFromComponentMapEntry(formFieldCompMapEntry);
    this.tooltip = this.getStringProperty('tooltip');
    let dateConfig = this.componentDefinition?.config as DateInputFieldComponentConfigFrame;
    let defaultConfig = new DateInputFieldComponentConfig();
    let cfg = _isUndefined(dateConfig) || _isEmpty(dateConfig) ? defaultConfig : dateConfig;
    this.showWeekNumbers = cfg.showWeekNumbers ?? defaultConfig.showWeekNumbers ?? this.showWeekNumbers;
    this.robustParsing = cfg.robustParsing ?? defaultConfig.robustParsing ?? this.robustParsing;
    this.containerClass = cfg.containerClass ?? defaultConfig.containerClass ?? this.containerClass;
    if (!_isUndefined(this.model)) {
      this.model.dateFormat = cfg.dateFormat ?? defaultConfig.dateFormat ?? this.dateFormatDefault;
      this.model.enableTimePicker =
        cfg.enableTimePicker ?? defaultConfig.enableTimePicker ?? this.enableTimePickerDefault;
    }
    this.updatePickerConfig();
  }

  public override setProperty(name: string, value: unknown): void {
    super.setProperty(name, value);
    if (name === 'bsFullConfig' || name.startsWith('bsFullConfig.')) this.updatePickerConfig();
  }

  private updatePickerConfig(): void {
    const config = (this.componentDefinition?.config as DateInputFieldComponentConfigFrame | undefined)?.bsFullConfig;
    const bsFullConfig: any = { ...(config ?? {}) };
    for (const name of ['minDate', 'maxDate']) {
      const raw = bsFullConfig[name];
      if (raw == null || raw === '') {
        delete bsFullConfig[name];
        continue;
      }
      // Do not let the JS Date fallback roll an invalid ISO bound into another month.
      if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw.trim()) && !DateTime.fromISO(raw.trim()).isValid) {
        delete bsFullConfig[name];
        continue;
      }
      const day = this.model?.dateOnly ? normalizeCalendarDate(raw) : null;
      bsFullConfig[name] = this.model?.dateOnly
        ? day
          ? DateTime.fromISO(day).toJSDate()
          : undefined
        : (normalizeDateInputValue(raw, true) ?? undefined);
    }
    // A fresh config on every render makes the datepicker rewrite the input
    // while the user is typing, before our blur handler can parse that text.
    const defaultPickerConfig = {
      dateInputFormat: this.dateFormat,
      showWeekNumbers: this.showWeekNumbers,
      containerClass: this.containerClass,
    };
    this.bsConfig = this.model?.dateOnly
      ? { ...defaultPickerConfig, ...bsFullConfig, useUtc: false }
      : !_isEmpty(bsFullConfig)
        ? bsFullConfig!
        : defaultPickerConfig;
    const placeholder = (this.componentDefinition?.config as DateInputFieldComponentConfigFrame | undefined)
      ?.placeholder;
    const format = this.bsConfig.dateInputFormat ?? this.dateFormat;
    this.placeholder =
      placeholder == null || /^(?:yyyy|mm|dd)(?:[./-](?:yyyy|mm|dd)){2}$/i.test(placeholder)
        ? format.toLowerCase()
        : placeholder;
    this.bsConfig = {
      ...this.bsConfig,
      customTodayClass: ['rb-date-today', this.bsConfig.customTodayClass].filter(Boolean).join(' '),
    };
    if (this.enableTimePicker && this.bsConfig.useUtc && this.formControl instanceof DateInputFormControl) {
      this.formControl.enableUtcPicker();
    }
    this.preservePickerUtcDate =
      !this.model?.dateOnly &&
      this.robustParsing &&
      !this.enableTimePicker &&
      !bsFullConfig?.withTimepicker &&
      !bsFullConfig?.initCurrentTime &&
      bsFullConfig?.useUtc === undefined;
    if (this.formControl instanceof CalendarDateFormControl) {
      this.formControl.setDateBounds(bsFullConfig.minDate, bsFullConfig.maxDate);
    }
  }

  onDateChange(dateValue: DateInputModelValueType) {
    const currentValue = this.model?.getValue();
    // Protect against infinite loops, as `onDateChange` is called in `ngAfterViewInit`.
    // `ngAfterViewInit` is run as part of change detection, such as when the model value is changed.
    if (!areDateInputValuesEqual(currentValue, dateValue)) {
      this.model?.setValue(dateValue);
    }
  }

  onDatepickerValueChange(dateValue: DateInputModelValueType): void {
    if (this.isReadonly) return;
    if (this.model?.dateOnly) {
      const day = normalizeCalendarDate(dateValue);
      if (day !== undefined && day !== this.formControl.value) {
        this.inputControl.setValue(dateValue);
      }
      if (this.datepickerSelectionInProgress) this.requestFormDirty('datepicker.selection');
      this.datepickerSelectionInProgress = false;
      return;
    }
    if (this.formControl instanceof DateInputFormControl && this.formControl.utcPickerControl) {
      if (this.datepickerSelectionInProgress) this.requestFormDirty('datepicker.selection');
      this.datepickerSelectionInProgress = false;
      return;
    }
    if (dateValue instanceof Date && !Number.isNaN(dateValue.getTime())) {
      const isDatepickerUserSelection = this.datepickerSelectionInProgress;
      const previousValue = normalizeDateInputValue(this.formControl?.value, true);
      const isUtcMidnight =
        previousValue instanceof Date &&
        previousValue.getUTCHours() === 0 &&
        previousValue.getUTCMinutes() === 0 &&
        previousValue.getUTCSeconds() === 0 &&
        previousValue.getUTCMilliseconds() === 0;
      const offsetChange =
        isDatepickerUserSelection && this.preservePickerUtcDate && isUtcMidnight
          ? previousValue.getTimezoneOffset() - dateValue.getTimezoneOffset()
          : 0;
      if (offsetChange) {
        // Robust typed dates are UTC midnight. ngx retains the old local clock
        // time when choosing a new day, so DST can turn midnight into 23:00 on
        // the previous UTC day. Adjust the shared picker emission before its
        // value accessor publishes it too; a later write would expose a wrong
        // intermediate date. Full timestamps and explicit time/zone modes keep
        // their existing picker semantics.
        dateValue.setTime(dateValue.getTime() + offsetChange * 60_000);
      }

      this.lastValidValue = dateValue;
      if (!areDateInputValuesEqual(this.formControl?.value, dateValue)) {
        // The picker already displays this value. Writing it back through its
        // value accessor applies useUtc again and can recurse indefinitely.
        this.formControl?.setValue(dateValue, { emitEvent: true, emitModelToViewChange: false });
      }

      if (isDatepickerUserSelection) {
        this.requestFormDirty('datepicker.selection');
        this.formControl?.markAsDirty();
        this.formControl?.markAsTouched();
      }

      this.datepickerSelectionInProgress = false;
    }
  }

  private requestFormDirty(reason: string): void {
    const control = this.formControl;
    if (!control) return;
    this.eventBus.publish(
      createFormStatusDirtyRequestEvent({
        fieldId: this.formFieldConfigName() || undefined,
        sourceId: this.formFieldConfigName() || undefined,
        control,
        reason,
      })
    );
  }

  private syncDateValue(dateValue: DateInputModelValueType | string | undefined): void {
    if (this.model?.dateOnly) return;
    if (!this.robustParsing && typeof dateValue === 'string') {
      return;
    }

    if (isInvalidDateValue(dateValue)) {
      const recovery = this.lastValidValue instanceof Date ? this.lastValidValue : null;
      this.rewriteInputValue(recovery);
      this.formControl?.setValue(recovery, { emitEvent: true });
      return;
    }

    const normalizedValue = normalizeDateInputValue(dateValue);

    if (typeof dateValue === 'string' && normalizedValue === undefined) {
      return;
    }

    if (normalizedValue !== undefined && !areDateInputValuesEqual(this.formControl?.value, normalizedValue)) {
      this.formControl?.setValue(normalizedValue, { emitEvent: typeof dateValue === 'string' });
    }

    this.onDateChange((normalizedValue ?? dateValue ?? null) as DateInputModelValueType);

    if (normalizedValue instanceof Date) {
      this.lastValidValue = normalizedValue;
    }
  }

  get dateText(): string {
    const control = this.formControl;
    const value = control instanceof CalendarDateFormControl ? control.pickerControl.value : control.value;
    if (typeof value === 'string') return value;
    return value instanceof Date && !Number.isNaN(value.getTime())
      ? formatDate(
          value,
          this.bsConfig.dateInputFormat ?? this.dateFormat,
          this.calendarLocale.currentLocale,
          this.bsConfig.useUtc
        )
      : '';
  }

  private get timeDate(): DateTime | undefined {
    const value = normalizeDateInputValue(this.formControl?.value, true);
    return value ? DateTime.fromJSDate(value, { zone: this.bsConfig.useUtc ? 'utc' : 'local' }) : undefined;
  }

  get timeText(): string {
    return this.timeDate?.toFormat('HH:mm') ?? '';
  }

  onTimeChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    const date = this.timeDate;
    if (this.isReadonly || this.isDisabled || !date || !input.value) {
      input.value = this.timeText;
      return;
    }
    const [hour, minute] = input.value.split(':').map(Number);
    this.formControl.markAsDirty();
    this.formControl.markAsTouched();
    this.model?.setValue(date.set({ hour, minute, second: 0, millisecond: 0 }).toJSDate());
    this.requestFormDirty('date-time.change');
  }

  onInputBlur(event: FocusEvent): void {
    if (this.isReadonly || this.isDisabled) return;
    if (this.ignoreNextBlur) {
      this.ignoreNextBlur = false;
      return;
    }

    const inputEl = event.target as HTMLInputElement;
    const rawText = inputEl?.value || '';
    if (this.model?.dateOnly) {
      this.formControl.markAsTouched();
      const dateInputFormat = this.bsConfig.dateInputFormat ?? this.dateFormat;
      const parsed = this.robustParsing
        ? parseFreeTextDate(rawText, dateInputFormat)
        : DateTime.fromFormat(rawText, mapMomentToLuxonFormat(dateInputFormat), { zone: 'utc' }).toJSDate();
      const day =
        normalizeCalendarDate(rawText) ??
        (parsed instanceof Date ? DateTime.fromJSDate(parsed, { zone: 'utc' }).toISODate() : undefined);
      // Keep the prior value for invalid text; never put timestamps into this model.
      this.formControl.setValue(day ?? (rawText.trim() ? this.formControl.value : null));
      this.rewriteCalendarInput();
      return;
    }
    if (!rawText || rawText.trim() === '') {
      this.lastValidValue = null;
      this.formControl?.setValue(null, { emitEvent: true });
      return;
    }

    if (!this.robustParsing) {
      const luxonFmt = mapMomentToLuxonFormat(this.dateFormat);
      const configuredDate = DateTime.fromFormat(rawText, luxonFmt, { zone: 'utc' });
      const matchesConfiguredFormat = configuredDate.isValid && configuredDate.toFormat(luxonFmt) === rawText;

      if (!matchesConfiguredFormat) {
        this.formControl?.setValue(rawText as unknown as DateInputModelValueType, {
          emitEvent: false,
          emitModelToViewChange: false,
        });
        inputEl.value = rawText;
      }
      return;
    }

    const parsed = parseFreeTextDate(rawText, this.dateFormat);
    if (parsed instanceof Date) {
      const luxonFmt = mapMomentToLuxonFormat(this.dateFormat);
      const formatted = DateTime.fromJSDate(parsed, { zone: 'utc' }).toFormat(luxonFmt);
      inputEl.value = formatted;
      if (!areDateInputValuesEqual(this.formControl?.value, parsed)) {
        this.formControl?.setValue(parsed, { emitEvent: true });
      }
    } else {
      this.rewriteInputValue(this.lastValidValue);
      this.formControl?.setValue(this.lastValidValue, { emitEvent: true });
    }
  }

  onCalendarMouseDown(): void {
    if (!this.datepicker?.isOpen || !this.dateInputEl) return;
    this.datepickerSelectionInProgress = true;
    if (this.dateInputEl.nativeElement === this.dateInputEl.nativeElement.ownerDocument.activeElement) {
      this.ignoreNextBlur = true;
    }
  }

  onCalendarShown(): void {
    const calendar = this.calendar?.nativeElement;
    if (!calendar) return;
    // ngx-bootstrap recreates its grid when the displayed month or view changes.
    this.calendarObserver = new MutationObserver(() => this.updateCalendarAccessibility());
    this.calendarObserver.observe(calendar, { childList: true, subtree: true });
    // The datepicker stops click propagation, so capture view changes before it redraws.
    calendar.addEventListener('click', this.onCalendarClick, true);
    this.updateCalendarAccessibility();
    const popup = calendar.querySelector('bs-datepicker-container');
    requestAnimationFrame(() => {
      if (popup?.isConnected) popup.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    });
    this.requestRender();
  }

  onCalendarHidden(): void {
    this.calendarObserver?.disconnect();
    this.calendar?.nativeElement.removeEventListener('click', this.onCalendarClick, true);
    this.calendarFocusOnRender = undefined;
    this.datepickerSelectionInProgress = false;
    this.ignoreNextBlur = false;
    if (this.restoreCalendarFocus) this.calendarToggle?.nativeElement.focus();
    this.restoreCalendarFocus = false;
    this.requestRender();
  }

  @HostListener('keydown.escape', ['$event'])
  dismissCalendar(event: Event): void {
    if (!this.datepicker?.isOpen) return;
    event.preventDefault();
    event.stopPropagation();
    this.datepicker.hide();
    this.calendarToggle?.nativeElement.focus();
  }

  @HostListener('focusout', ['$event'])
  closeCalendarWhenFocusLeaves(event: Event): void {
    if (
      event instanceof FocusEvent &&
      this.datepicker?.isOpen &&
      event.relatedTarget instanceof Node &&
      event.currentTarget instanceof HTMLElement &&
      !event.currentTarget.contains(event.relatedTarget)
    ) {
      this.datepicker.hide();
    }
  }

  private updateCalendarAccessibility(): void {
    const calendar = this.calendar!.nativeElement;
    const days = calendar.querySelector('.bs-datepicker-body .days');
    const yearView = !!calendar.querySelector('bs-years-calendar-view');
    const period = days ? 'month' : yearView ? 'year-range' : 'year';
    for (const direction of ['previous', 'next']) {
      const control = calendar.querySelector<HTMLElement>('button.' + direction);
      control?.setAttribute('aria-label', this.calendarI18n.t('form-date-' + direction + '-' + period));
      control?.firstElementChild?.setAttribute('aria-hidden', 'true');
    }
    const locale = getLocale(this.calendarLocale.currentLocale);
    const weekdays = locale.weekdays();
    calendar.querySelectorAll('th[aria-label="weekday"]').forEach((header, index) => {
      header.setAttribute('aria-label', weekdays[(locale.firstDayOfWeek() + index) % weekdays.length]);
      header.setAttribute('scope', 'col');
    });

    const choices = this.calendarChoices();
    for (const choice of choices) {
      choice.setAttribute('role', 'button');
      choice.parentElement?.setAttribute('aria-selected', String(choice.classList.contains('selected')));
      if (choice.classList.contains('rb-date-today')) choice.setAttribute('aria-current', 'date');
    }
    const active = calendar.ownerDocument.activeElement;
    const selected = choices.find(choice => choice.classList.contains('selected'));
    const today = choices.find(choice => choice.classList.contains('rb-date-today'));
    const firstCurrent = choices.find(choice => !choice.classList.contains('is-other-month'));
    const pendingFocus = this.calendarFocusOnRender;
    const nearest = pendingFocus === 'day' && days && !selected ? this.nearestCalendarDay(days, choices) : undefined;
    const focus =
      choices.find(choice => choice === active) ?? selected ?? nearest ?? today ?? firstCurrent ?? choices[0];
    for (const choice of choices) {
      choice.tabIndex = choice === focus ? 0 : -1;
    }
    if (pendingFocus) {
      const navigation = pendingFocus === 'previous' || pendingFocus === 'next';
      const control =
        (navigation ? calendar.querySelector<HTMLElement>('button.' + pendingFocus + ':enabled') : focus) ??
        focus ??
        calendar.querySelector<HTMLElement>('button.current:enabled');
      if (control) {
        this.calendarFocusOnRender = undefined;
        control.focus({ preventScroll: pendingFocus === 'opening' });
      }
    }
  }

  private nearestCalendarDay(days: Element, choices: HTMLElement[]): HTMLElement | undefined {
    const value = this.inputControl.value;
    if (!(value instanceof Date)) return;
    const currentDays = [...days.querySelectorAll('td:not(.week) > span:not(.is-other-month)')];
    const dayIndex = value.getDate() - 1;
    let nearest: HTMLElement | undefined;
    let distance = Infinity;
    for (const choice of choices) {
      const index = currentDays.indexOf(choice);
      if (index < 0) continue;
      const offset = Math.abs(index - dayIndex);
      if (offset < distance) {
        nearest = choice;
        distance = offset;
      }
    }
    return nearest;
  }

  private readonly onCalendarClick = (event: MouseEvent): void => {
    if (!(event.target instanceof Element)) return;
    const cell = event.target.closest('td[role="gridcell"]:not(.disabled)');
    if (cell?.closest('bs-month-calendar-view')) {
      this.calendarFocusOnRender = 'day';
    } else if (event.target.closest('button.current') || cell?.closest('bs-years-calendar-view')) {
      this.calendarFocusOnRender = 'choice';
    } else if (this.calendarFocusOnRender !== 'choice') {
      const button = event.target.closest('button.previous, button.next');
      if (button) this.calendarFocusOnRender = button.classList.contains('previous') ? 'previous' : 'next';
    }
  };

  private calendarChoices(): HTMLElement[] {
    const calendar = this.calendar!.nativeElement;
    const cell = 'td[role="gridcell"]:not(.disabled) > span:not(.disabled)';
    return [
      ...calendar.querySelectorAll<HTMLElement>(
        cell + (this.bsConfig.selectFromOtherMonth ? '' : ':not(.is-other-month)')
      ),
    ];
  }

  onCalendarKeydown(event: KeyboardEvent): void {
    const choices = this.calendarChoices();
    const current = choices.findIndex(choice => choice === event.target);
    if (current < 0) return;
    const calendar = this.calendar!.nativeElement;
    const days = !!calendar.querySelector('.bs-datepicker-body .days');
    const choice = choices[current];
    const columns = choice.closest('tr')!.querySelectorAll('td:not(.week)').length;
    const cells = [...choice.closest('tbody')!.querySelectorAll('td:not(.week)')];
    const cellIndex = cells.indexOf(choice.parentElement!);
    const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
    let next: HTMLElement | undefined;
    if (event.key === 'Enter' || event.key === ' ') {
      this.datepickerSelectionInProgress = days;
      this.restoreCalendarFocus = true;
      this.calendarFocusOnRender = 'choice';
      choice.click();
      this.restoreCalendarFocus = false;
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      const nav = calendar.querySelector<HTMLButtonElement>(event.key === 'PageUp' ? 'button.previous' : 'button.next');
      if (nav && !nav.disabled && nav.getClientRects().length) {
        this.calendarFocusOnRender = 'choice';
        nav.click();
      }
    } else if (event.key === 'Home' || event.key === 'End') {
      const row = choices.filter(item => item.closest('tr') === choice.closest('tr'));
      next = event.key === 'Home' ? row[0] : row.at(-1);
    } else if (Object.hasOwn(offsets, event.key)) {
      const step = offsets[event.key];
      for (let index = cellIndex + step; index >= 0 && index < cells.length; index += step) {
        next = choices.find(item => item.parentElement === cells[index]);
        if (next) break;
      }
    } else {
      return;
    }
    event.preventDefault();
    if (next && next !== choice) {
      choice.tabIndex = -1;
      next.tabIndex = 0;
      next.focus();
    }
  }

  private rewriteInputValue(value: Date | null): void {
    const inputEl = this.dateInputEl?.nativeElement;
    if (!inputEl) return;
    if (value instanceof Date) {
      const luxonFmt = mapMomentToLuxonFormat(this.dateFormat);
      inputEl.value = DateTime.fromJSDate(value, { zone: 'utc' }).toFormat(luxonFmt);
    } else {
      inputEl.value = '';
    }
  }

  private rewriteCalendarInput(): void {
    const value = this.inputControl.value;
    if (!this.dateInputEl) return;
    this.dateInputEl.nativeElement.value =
      value instanceof Date
        ? DateTime.fromJSDate(value).toFormat(mapMomentToLuxonFormat(this.bsConfig.dateInputFormat ?? this.dateFormat))
        : '';
  }

  public toggleDatepicker(): void {
    if (!this.datepicker) return;
    this.datepicker.isDisabled = this.isReadonly || this.isDisabled;
    if (this.datepicker.isDisabled) return;
    if (this.datepicker.isOpen) {
      this.datepicker.hide();
    } else {
      this.calendarFocusOnRender = 'opening';
      this.datepicker.show();
    }
  }

  get dateFormat(): string {
    return this.model?.dateFormat ?? this.dateFormatDefault;
  }

  get enableTimePicker(): boolean {
    return !this.model?.dateOnly && (this.model?.enableTimePicker ?? this.enableTimePickerDefault);
  }

  @Input() public override model?: DateInputModel;
}
