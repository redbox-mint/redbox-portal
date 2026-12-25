// Copyright (c) 2017 Queensland Cyber Infrastructure Foundation (http://www.qcif.edu.au/)
//
// GNU GENERAL PUBLIC LICENSE
//    Version 2, June 1991
//
// This program is free software; you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation; either version 2 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License along
// with this program; if not, write to the Free Software Foundation, Inc.,
// 51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA.

// Extracts from angular-legacy/shared/form at v4.6.1 (575b56ce3).
// Only the value-producing methods are needed. Substitute a value holder for
// Angular controls and omit UI callbacks, validators and console output.
import _ from 'lodash';

// Constructor defaults that affect stored values in FieldBase, field-simple,
// field-vocab.component and field-datalocation.component at the pinned release.
// Resolve aliases before sampling so branches and writers see identical options.
export function legacyOptions(component: string, definition: Record<string, any> = {}): Record<string, any> {
  const options = { controlType: '', required: false, ...definition };
  switch (component) {
    case 'Toggle':
      return { type: 'checkbox', ...options };
    case 'SelectionField':
      return { options: [], storeValueAndLabel: false, ...options };
    case 'VocabField':
      return {
        ...options,
        disableEditAfterSelect: definition.disableEditAfterSelect ?? true,
        restrictToSelection: definition.restrictToSelection ?? definition.forceLookupOnly ?? false,
        storeLabelOnly: definition.storeLabelOnly || false,
        storeFreeTextAsString: definition.storeFreeTextAsString ?? false,
        stringLabelToField: definition.stringLabelToField || 'dc_title',
        fieldNames: definition.fieldNames || [],
      };
    case 'DataLocation':
      return {
        ...options,
        value: definition.value || [],
        defaultSelect: definition.defaultSelect ?? 'confidential',
        dataTypes: _.isEmpty(definition.dataTypes)
          ? ['url', 'physical', 'file', 'attachment'].map(value => ({ value }))
          : definition.dataTypes,
      };
    default:
      return options;
  }
}

class FormControl {
  constructor(readonly value: unknown) {}
}

export class LegacyWriter {
  value: any;
  formModel?: FormControl;
  readonly editMode = true;
  readonly storeLabelOnly: boolean;
  readonly storeFreeTextAsString: boolean;
  readonly stringLabelToField: string;
  readonly fieldNames: any[];
  newLocation: Record<string, unknown> = { type: 'url', location: '', notes: '' };
  readonly defaultSelect: string;
  constructor(
    readonly options: Record<string, any>,
    readonly translationService: { t: (key: string) => unknown }
  ) {
    this.storeLabelOnly = options.storeLabelOnly;
    this.storeFreeTextAsString = options.storeFreeTextAsString;
    this.stringLabelToField = options.stringLabelToField;
    this.fieldNames = options.fieldNames;
    this.defaultSelect = options.defaultSelect;
    this.value = this.getTranslated(options.value, undefined);
    const defaultValue = this.getTranslated(options.defaultValue, undefined);
    if (_.isEmpty(this.value) && !_.isUndefined(defaultValue)) this.value = defaultValue;
  }
  setValue(value: unknown) {
    this.value = value;
  }
  getTranslated(key: any, defValue: any) {
    if (!_.isEmpty(key) && !_.isUndefined(key)) {
      if (_.isFunction(key.startsWith) && key.startsWith('@') && this.translationService) {
        return this.translationService.t(key);
      } else {
        return key;
      }
    } else {
      return defValue;
    }
  }
  public createFormModel(valueElem: any = null): any {
    if (valueElem) {
      this.value = valueElem;
    }
    this.formModel = new FormControl(this.value || '');
    return this.formModel;
  }
  setToggle() {
    if (this.options.valueCheck && this.options['checkedWhen'] && this.editMode) {
      return this.options.valueCheck === this.options['checkedWhen'];
    } else {
      return this.options['value'] || false;
    }
  }
  setEmptyValue() {
    this.value = [];
    return this.value;
  }
  addLocation() {
    this.value.push(this.newLocation);
    this.setValue(this.value);
    /* BEGIN UTS IMPORT */
    this.newLocation = { type: 'url', location: '', notes: '', isc: this.defaultSelect };
    /* END UTS IMPORT */
  }
  public getValue(data: any) {
    const valObj: Record<string, unknown> = Object.create(null);
    if (!_.isUndefined(data) && !_.isEmpty(data)) {
      if (_.isString(data)) {
        if (this.storeLabelOnly || this.storeFreeTextAsString) {
          return data;
        } else {
          valObj[this.stringLabelToField] = data;
        }
        return valObj;
      }

      _.forEach(this.fieldNames, (fldName: any) => {
        if (data.originalObject) {
          this.getFieldValuePair(fldName, data.originalObject, valObj);
        } else {
          this.getFieldValuePair(fldName, data, valObj);
        }
      });
    }
    return valObj;
  }
  public getFieldValuePair(fldName: any, data: any, valObj: any) {
    if (_.isString(fldName)) {
      valObj[fldName] = _.get(data, fldName);
    } else {
      // expects a value pair
      _.forOwn(fldName, (srcFld, targetFld) => {
        if (_.get(data, srcFld)) {
          valObj[targetFld] = _.get(data, srcFld);
        } else {
          valObj[targetFld] = _.get(data, targetFld);
        }
      });
    }
  }
}
