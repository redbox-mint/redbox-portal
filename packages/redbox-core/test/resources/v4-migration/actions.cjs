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
// v4.6.1 angular-legacy/shared/util-service.ts, record-meta.component.ts, field-simple.ts,
// field-publish-data-location-refresh.component.ts and field-repeatable.component.ts.
// Transpiled methods with lodash imports consolidated and logging removed.
const _ = require('lodash');
const Field = require('./field-base.cjs');
const moment = require('moment');
const numeral = require('numeral');
class Utility {
  compiledTemplateMap = {};
  concatenate(data, config) {
    let result = '';
    _.each(config.fields, f => {
      if (_.isArray(data)) {
        result = [];
        let itemResult = '';
        _.each(data, d => {
          const fldData = _.get(d, f);
          if (fldData) {
            itemResult = `${itemResult}${_.isEmpty(itemResult) ? '' : config.delim}${fldData}`;
          }
        });
        result.push(itemResult);
      } else {
        const fldData = _.get(data, f);
        if (fldData) {
          result = `${result}${_.isEmpty(result) ? '' : config.delim}${fldData}`;
        }
      }
    });
    return result;
  }
  checkData(valueObject, fieldsToMatch, fieldsToMatchMustNotBeEmpty) {
    let dataOk = true;
    for (let fieldToMatch of fieldsToMatch) {
      let emittedValueToMatch = _.get(valueObject, fieldToMatch);
      if (emittedValueToMatch === undefined || emittedValueToMatch === null || _.isUndefined(emittedValueToMatch)) {
        dataOk = false;
      } else if (fieldsToMatchMustNotBeEmpty) {
        if (emittedValueToMatch == '' || _.isEmpty(emittedValueToMatch)) {
          dataOk = false;
        }
      }
    }
    return dataOk;
  }
  checkConcatReq(valueObject, fieldsToMatch, fieldValues) {
    let concatReq = true;
    for (let fieldValue of fieldValues) {
      for (let fieldToMatch of fieldsToMatch) {
        let fieldValueToMatch = _.get(fieldValue, fieldToMatch);
        let emittedValueToMatch = _.get(valueObject, fieldToMatch);
        if (_.isEqual(fieldValueToMatch, emittedValueToMatch)) {
          concatReq = false;
        }
      }
    }
    return concatReq;
  }
  getMergedObjectArrayAsArray(data, config, field) {
    const fieldsToMatch = config.fieldsToMatch;
    const fieldsToSet = config.fieldsToSet;
    const templateObject = config.templateObject;
    const fieldsToMatchMustNotBeEmpty = _.get(config, 'fieldsToMatchMustNotBeEmpty', false);
    let fieldValues = _.clone(field.formModel.value);
    for (let dataObject of data) {
      fieldValues = this.mergeObjectIntoArray(
        dataObject,
        fieldValues,
        fieldsToMatch,
        fieldsToSet,
        templateObject,
        fieldsToMatchMustNotBeEmpty
      );
    }
    return fieldValues;
  }
  mergeObjectIntoArray(data, fieldValues, fieldsToMatch, fieldsToSet, templateObject, fieldsToMatchMustNotBeEmpty) {
    let wrappedData = data;
    if (!_.isArray(data)) {
      wrappedData = [data];
    }
    for (let emittedDataValue of wrappedData) {
      let checkDataOk = this.checkData(emittedDataValue, fieldsToMatch, fieldsToMatchMustNotBeEmpty);
      if (checkDataOk) {
        let concatReq = this.checkConcatReq(emittedDataValue, fieldsToMatch, fieldValues);
        if (concatReq) {
          let value = _.clone(templateObject);
          for (let fieldToSet of fieldsToSet) {
            let val = _.get(emittedDataValue, fieldToSet);
            _.set(value, fieldToSet, val);
          }
          if (fieldValues.length == 1) {
            let checkFieldValuesDataOk = this.checkData(fieldValues[0], fieldsToMatch, fieldsToMatchMustNotBeEmpty);
            if (checkFieldValuesDataOk) {
              fieldValues.push(value);
            } else {
              fieldValues = [value];
            }
          } else {
            fieldValues.push(value);
          }
        }
      }
    }
    return fieldValues;
  }
  getPropertyFromObject(data, config) {
    const fieldPath = config.field;
    return _.get(data, fieldPath);
  }
  getPropertyFromObjectMapping(data, config) {
    const fieldPath = config.field;
    const val = _.isUndefined(fieldPath) ? data : _.get(data, fieldPath);
    const foundMapping = _.find(config.mapping, mapEntry => {
      return `${mapEntry.key}` == `${val}`;
    });
    return foundMapping ? foundMapping.value : config.default;
  }
  getPropertyFromObjectConcat(data, config) {
    let values = [];
    _.each(config.field, f => {
      values.push(_.get(data, f));
    });
    return _.concat([], ...values);
  }
  runTemplate(data, config, field = undefined) {
    const imports = _.extend({ data: data, config: config, moment: moment, numeral: numeral, field: field }, this);
    const templateData = imports;
    let template = this.compiledTemplateMap[config.template];
    if (template === undefined) {
      template = _.template(config.template);
      this.compiledTemplateMap[config.template] = template;
    }
    const templateRes = template(templateData);
    if (config.json == true && !_.isEmpty(templateRes)) {
      return JSON.parse(templateRes);
    }
    return config.returnUndefinedOnEmpty && (_.isUndefined(templateRes) || _.isEmpty(templateRes))
      ? undefined
      : templateRes;
  }
}
class Related extends Field {
  publishMetadata(oid, config) {
    if (oid != undefined && oid != null && oid != '') {
      this.recordsService.getRecordMeta(oid).then(data => {
        data.oid = oid;
        this.onValueUpdate.emit(data);
      });
    }
  }
  getAttachments(event, emitEvent = true) {
    event.preventDefault();
    this.options['disabledExpression'] = 'true';
    this.recordsService.getRecordMeta(this.value).then(data => {
      this.onValueUpdate.emit(data);
      this.formModel.patchValue(this.value, { emitEvent: true, emitModelToViewChange: true });
      this.options['disabledExpression'] = this.origDisabledExpr;
      this.formModel.markAsTouched();
      this.formModel.markAsDirty();
    });
  }
  getRelatedRecordId() {
    this.value = this.fieldMap._rootComp.relatedRecordId;
  }
  publishParameterValue(value) {
    this.onValueUpdate.emit(value);
  }
  reset(data = null, eventConfig = null) {
    this.fields[0].setValue(null);
    if (this.fields.length > 1) {
      for (var i = 1; i < this.fields.length; i++) {
        this.removeElem(i);
      }
    }
    return data;
  }
}
// Angular controls are stubbed. reactEvent is from field-repeatable.component.ts:255-270.
class Repeatable extends Related {
  constructor(options, bus) {
    super(options, bus);
    this.fields = [];
    this.formModel.controls = this.fields;
    this.formModel.value = [];
    options.value.forEach(value => this.addElem(value));
  }
  addElem(value) {
    const field = { setValue: v => this.setValueAtElem(this.fields.indexOf(field), v) };
    this.fields.push(field);
    this.formModel.value.push(this.createFormModel(value));
  }
  createFormModel(value) {
    return value;
  }
  setValueAtElem(i, value) {
    this.formModel.value[i] = value;
  }
  removeElem(i) {
    this.fields.splice(i, 1);
    this.formModel.value.splice(i, 1);
  }
  reactEvent(eventName, eventData, origData) {
    while (this.fields.length > 1) {
      this.removeElem(this.fields.length - 1);
    }
    _.each(eventData, (entry, idx) => {
      if (idx >= this.formModel.controls.length) this.addElem(entry);
      else this.setValueAtElem(idx, entry);
    });
    this.formModel.updateValueAndValidity({ onlySelf: false, emitEvent: false });
  }
}
module.exports = { Utility, Related, Repeatable };
