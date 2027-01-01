import { Component, type OnChanges, type SimpleChanges } from '@angular/core';
import { FormConfigSettingsBase } from './form-config-settings-base';
import { FormConfigComponentControls } from './form-config-component-controls.component';
import { isObject } from './form-config-draft';

const twoDigits = (value: number) => String(value).padStart(2, '0');

function localDate(date: Date): string {
  return `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
}

function localTime(date: Date): string {
  return `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
}

function offset(date: Date): string {
  const minutes = -date.getTimezoneOffset();
  return `${minutes < 0 ? '-' : '+'}${twoDigits(Math.floor(Math.abs(minutes) / 60))}:${twoDigits(Math.abs(minutes) % 60)}`;
}

@Component({
  selector: 'form-config-date-settings',
  standalone: true,
  imports: [FormConfigComponentControls],
  templateUrl: './form-config-date-settings.component.html',
})
export class FormConfigDateSettings extends FormConfigSettingsBase implements OnChanges {
  enterDefault = false;
  ngOnChanges(changes: SimpleChanges): void {
    if (changes['node'] && changes['node'].previousValue?.definition !== this.definition) this.enterDefault = false;
  }

  get dateOnly() {
    return this.definition.model?.config?.['dateOnly'] === true;
  }
  get timeEnabled() {
    return !this.dateOnly && this.config['enableTimePicker'] === true;
  }
  get fullConfig() {
    return isObject(this.config['bsFullConfig']) ? this.config['bsFullConfig'] : {};
  }
  get dateControls() {
    return this.controls.filter(control => !this.dateOnly || control.key !== 'enableTimePicker');
  }
  get dateAnswer() {
    return typeof this.answer === 'string' ? this.answer : '';
  }
  get parsedAnswer() {
    const date = new Date(this.dateAnswer);
    return Number.isNaN(date.getTime()) ? undefined : date;
  }
  get displayDate() {
    if (this.dateOnly) return /^\d{4}-\d{2}-\d{2}$/.test(this.dateAnswer) ? this.dateAnswer : '';
    return this.parsedAnswer ? localDate(this.parsedAnswer) : '';
  }
  get displayTime() {
    return this.parsedAnswer ? localTime(this.parsedAnswer) : '00:00';
  }
  get storedSubminuteTime() {
    const date = this.parsedAnswer;
    if (!date || !(date.getSeconds() || date.getMilliseconds())) return '';
    return (
      twoDigits(date.getSeconds()) +
      (date.getMilliseconds() ? '.' + String(date.getMilliseconds()).padStart(3, '0') : '')
    );
  }
  get timezone() {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  }
  get effectiveOffset() {
    const date = this.parsedAnswer ?? new Date();
    return 'UTC' + offset(date);
  }
  get fullConfigOverrides() {
    return Object.keys(this.fullConfig).length > 0;
  }

  get effectiveFormat() {
    return (
      this.fullConfig['dateInputFormat'] ??
      (this.fullConfigOverrides && !this.dateOnly ? 'date picker default' : (this.config['dateFormat'] ?? 'YYYY/MM/DD'))
    );
  }
  get effectiveWeeks() {
    const value =
      this.fullConfig['showWeekNumbers'] ??
      (this.fullConfigOverrides && !this.dateOnly ? undefined : (this.config['showWeekNumbers'] ?? false));
    return value === undefined ? 'date picker default' : value ? 'Shown' : 'Hidden';
  }

  clear(): void {
    this.enterDefault = false;
    this.setAnswer(undefined);
  }

  editDate(date: string, time: string, editTime = false): void {
    if (!date) return this.clear();
    if (this.dateOnly) {
      this.setAnswer(date);
      return;
    }
    const intendedTime = time || '00:00';
    const seconds = editTime ? '' : this.storedSubminuteTime || '00';
    const fullTime = seconds ? intendedTime + ':' + seconds : intendedTime;
    const local = new Date(date + 'T' + fullTime);
    if (Number.isNaN(local.getTime()) || localDate(local) !== date || localTime(local) !== intendedTime) {
      this.validation.emit({
        key: 'default-answer',
        message: 'Choose a valid date and time for ' + this.timezone + '.',
      });
      return;
    }
    this.setAnswer(date + 'T' + fullTime + offset(local));
  }
}
