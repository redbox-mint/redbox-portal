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
// Extracted from v4.6.1:angular-legacy/shared/form/field-base.ts
// Lines 173–183, 245–396, 464–543, 571–573, 650–698, 738–871. Only Angular infrastructure is stubbed.
const _ = require('lodash');
const Validators = { required: function required() {} };
class Field {
  constructor(options, bus = { events: new Map(), pending: [] }) {
    Object.assign(this, { visible: true, validators: [], subscriptionData: {}, fieldMap: {} }, options);
    this.value = this.getTranslated(options.value, undefined);
    this.defaultValue = this.getTranslated(options.defaultValue, undefined);
    if (_.isEmpty(this.value) && !_.isUndefined(this.defaultValue)) this.value = this.defaultValue;
    this.bus = bus;
    this.pending = bus.pending;
    this.events = bus.events;
    const valueChanges = this.getEventEmitter('formModel.valueChanges', 'this');
    this.formModel = {
      value: this.value || '',
      valueChanges,
      setValue: (value, { emitEvent = true } = {}) => {
        this.formModel.value = value;
        if (emitEvent) valueChanges.emit(value);
      },
      validators: this.validators,
      clearValidators: () => (this.formModel.validators = []),
      setValidators: v => (this.formModel.validators = v),
      updateValueAndValidity: () => {},
    };
    this.setupEventHandlers();
  }
  getEventEmitter(name, source) {
    const owner = source === 'this' ? this.name : source;
    const key = owner + ':' + name?.replaceAll('_$_', '.');
    if (!this.events.has(key)) {
      const listeners = [];
      const bus = this.bus;
      this.events.set(key, {
        subscribe: fn => listeners.push(fn),
        emit: value => {
          const outermost = !bus.dispatching;
          bus.dispatching = true;
          try {
            listeners.forEach(fn => fn(value));
            if (outermost) {
              while (bus.pending.length) bus.pending.shift()();
            }
          } finally {
            if (outermost) bus.dispatching = false;
          }
        },
      });
    }
    return this.events.get(key);
  }
  fire(source, name, value) {
    this.getEventEmitter(name, source).emit(value);
  }
  publishValueLoaded(data, config) {
    this.getEventEmitter('onValueLoaded', 'this').emit(this.value);
  }
  emitEvent(name, value) {
    this.published = { name, value };
    this.getEventEmitter(name, 'this').emit(value);
  }
  reactEvent(name, value) {
    this.reacted = { name, value };
    this.setValue(value, false);
  }
  getTranslated(key, defValue) {
    if (!_.isEmpty(key) && !_.isUndefined(key)) {
      if (_.isFunction(key.startsWith) && key.startsWith('@') && this.translationService) {
        return this.translationService.t(key);
      }
      return key;
    }
    return defValue;
  }
  setValue(value, emitEvent = true) {
    this.value = value;
    this.formModel.setValue(value, { emitEvent });
  }
  valueNotNull(data) {
    return !_.isNull(data) && (_.isArray(data) ? !_.isNull(data[0]) : true);
  }
  setupEventHandlers() {
    const immutableProperties = ['name', 'id', 'controlType', 'compClass'];
    const publishConfig = this.publish;
    // v4 annotates actions in place. Keep the source fixture pristine for migration.
    const subscribeConfig = _.cloneDeep(this.subscribe);
    if (!_.isEmpty(this.formModel)) {
      if (!_.isEmpty(publishConfig)) {
        _.forOwn(publishConfig, (eventConfig, eventName) => {
          const eventSourceName = eventConfig.modelEventSource;
          let eventSource = eventSourceName ? this.formModel[eventSourceName] : null;
          if (!eventSource) {
            eventSource = this.getEventEmitter(eventSourceName, 'this');
            if (!eventSource) {
              // you only need a 'publish' config block doesn't have an eventEmitter...if you do, as in the case
              // of the TabOrAccordionContainer, a simple 'subscribe' block will do
              // create the event emitter so components and other things can hook and publish stuff
              // Note: you will need publishers and subcribers to be named, otherwise they'd get lost in the map
              this[eventSource] = new EventEmitter();
            }
          }
          eventSource.subscribe(value => {
            if (this.valueNotNull(value)) {
              let emitData = value;
              if (!_.isEmpty(eventConfig.fields)) {
                if (_.isArray(value)) {
                  emitData = [];
                  _.each(value, v => {
                    if (!_.isEmpty(v)) {
                      const item = {};
                      _.each(eventConfig.fields, f => {
                        _.forOwn(f, (src, tgt) => {
                          item[tgt] = _.get(v, src);
                        });
                      });
                      emitData.push(item);
                    }
                  });
                } else {
                  emitData = {};
                  if (!_.isEmpty(value)) {
                    _.each(eventConfig.fields, f => {
                      _.forOwn(f, (src, tgt) => {
                        emitData[tgt] = _.get(value, src);
                      });
                    });
                  }
                }
              }
              this.emitEvent(eventName, emitData, value);
            }
          });
        });
      }
    }
    if (!_.isEmpty(subscribeConfig)) {
      _.forOwn(subscribeConfig, (subConfig, srcName) => {
        _.forOwn(subConfig, (eventConfArr, eventName) => {
          const eventEmitter = this.getEventEmitter(eventName, srcName);
          eventEmitter.subscribe(value => {
            let curValue = value;
            let dataAsArray = false;
            let targetProperty = null;
            _.each(eventConfArr, eventConf => {
              if (eventConf.dataAsArray) {
                // process the data as an array, setting one action will set all for this source component
                dataAsArray = true;
                return false;
              }
            });
            // adding support for custom target property
            _.each(eventConfArr, eventConf => {
              if (!_.isEmpty(eventConf.targetProperty) && !_.includes(immutableProperties, eventConf.targetProperty)) {
                // only the first entry will be used to keep it DRY
                // also doing a simple filter of immutable properties
                targetProperty = eventConf.targetProperty;
                return false;
              }
            });
            if (_.isArray(value) && !dataAsArray) {
              curValue = [];
              _.each(value, v => {
                let entryVal = v;
                _.each(eventConfArr, eventConf => {
                  // adding source of the event
                  eventConf.srcName = srcName;
                  const fn = _.get(this, eventConf.action);
                  if (fn) {
                    let boundFunction = fn;
                    if (eventConf.action.indexOf('.') == -1) {
                      boundFunction = fn.bind(this);
                    } else {
                      var objectName = eventConf.action.substring(0, eventConf.action.indexOf('.'));
                      boundFunction = fn.bind(this[objectName]);
                    }
                    if (eventConf.includeFieldInFnCall) {
                      entryVal = boundFunction(entryVal, eventConf, this);
                    } else {
                      entryVal = boundFunction(entryVal, eventConf);
                    }
                  }
                });
                if (!_.isEmpty(entryVal)) {
                  curValue.push(entryVal);
                }
              });
            } else {
              _.each(eventConfArr, eventConf => {
                // adding source of the event
                eventConf.srcName = srcName;
                const fn = _.get(this, eventConf.action);
                if (fn) {
                  let boundFunction = fn;
                  if (eventConf.action.indexOf('.') == -1) {
                    boundFunction = fn.bind(this);
                  } else {
                    var objectName = eventConf.action.substring(0, eventConf.action.indexOf('.'));
                    boundFunction = fn.bind(this[objectName]);
                  }
                  // adding more properties to the config to support advanced templating
                  if (eventConf.includeFieldInFnCall) {
                    curValue = boundFunction(curValue, eventConf, this);
                  } else {
                    curValue = boundFunction(curValue, eventConf);
                  }
                }
              });
            }
            if (!_.isUndefined(curValue)) {
              if (_.isEmpty(targetProperty)) {
                // cascade the event instance wide if only there's a valid value
                this.reactEvent(eventName, curValue, value);
              } else {
                // set the target property instead
                // note that this DOES NOT trigger a value changed event
                _.set(this, targetProperty, curValue);
              }
            }
          });
        });
      });
    }
  }
  execVisibilityFn(data, visibilityCriteria) {
    let newVisible = this.visible;
    const fn = _.get(this, _.get(visibilityCriteria, 'action'));
    if (fn) {
      let boundFunction = fn;
      if (_.get(visibilityCriteria, 'action', '').indexOf('.') == -1) {
        boundFunction = fn.bind(this);
      } else {
        var objectName = _.get(visibilityCriteria, 'action', '').substring(
          0,
          _.get(visibilityCriteria, 'action', '').indexOf('.')
        );
        boundFunction = fn.bind(this[objectName]);
      }
      if (_.get(visibilityCriteria, 'passCriteria') == true) {
        if (_.get(visibilityCriteria, 'includeFieldInFnCall') == true) {
          newVisible = boundFunction(data, visibilityCriteria, this) == 'true';
        } else {
          newVisible = boundFunction(data, visibilityCriteria) == 'true';
        }
      } else {
        newVisible = boundFunction(data) == 'true';
      }
    }
    return newVisible;
  }
  setVisibility(data, eventConf = {}) {
    let newVisible = this.visible;
    if (_.isArray(this.visibilityCriteria)) {
      // save the value of this data in a map, so we can run complex conditional logic that depends on one or more fields
      if (!_.isEmpty(eventConf) && !_.isEmpty(eventConf.srcName)) {
        this.subscriptionData[eventConf.srcName] = data;
      }
      // only run the function set if we have all the data...
      if (_.size(this.subscriptionData) == _.size(this.visibilityCriteria)) {
        newVisible = true;
        _.each(this.visibilityCriteria, visibilityCriteria => {
          const dataEntry = this.subscriptionData[visibilityCriteria.fieldName];
          newVisible = newVisible && this.execVisibilityFn(dataEntry, visibilityCriteria);
        });
      }
    } else if (_.isObject(this.visibilityCriteria) && _.get(this.visibilityCriteria, 'type') == 'function') {
      newVisible = this.execVisibilityFn(data, this.visibilityCriteria);
    } else {
      newVisible = _.isEqual(data, this.visibilityCriteria);
    }
    const that = this;
    this.pending.push(() => {
      if (!newVisible) {
        if (that.visible) {
          // remove validators
          if (that.formModel) {
            if (that['disableValidators'] != null && typeof that['disableValidators'] == 'function') {
              that['disableValidators']();
            } else {
              that.formModel.clearValidators();
            }
            that.formModel.updateValueAndValidity();
          }
        }
      } else {
        if (!that.visible) {
          // restore validators
          if (that.formModel) {
            if (that['enableValidators'] != null && typeof that['enableValidators'] == 'function') {
              that['enableValidators']();
            } else {
              that.formModel.setValidators(that.validators);
            }
            that.formModel.updateValueAndValidity();
          }
        }
      }
      that.visible = newVisible;
    });
    if (eventConf.returnData == true) {
      return data;
    }
  }
  setRequiredAndClearValueOnFalse(flag) {
    this.required = flag;
    if (flag) {
      this.validators = Validators.required;
      this.formModel.setValidators(this.validators);
    } else {
      if (_.isFunction(this.validators) && _.isEqual(this.validators, Validators.required)) {
        this.validators = null;
      }
      this.formModel.clearValidators();
      this.formModel.setValue(null);
      this.value = null;
    }
  }

  setRequired(flag) {
    this.required = flag;
    if (flag) {
      this.validators = Validators.required;
    } else {
      if (_.isFunction(this.validators) && _.isEqual(this.validators, Validators.required)) {
        this.validators = null;
      } else {
        _.remove(this.validators, (v) => {
          return _.isEqual(v, Validators.required);
        });
      }
    }
    if (this.validators) {
      this.formModel.setValidators(this.validators);
    } else {
      this.formModel.clearValidators();
    }
  }

  setRequiredIfDependenciesHaveValue(data) {
    let retVal = false;
    _.each(this.requiredIfHasValue, (name) => {
      const depVal = this.fieldMap._rootComp.getFieldValue(name);
      let hasVal = false;
      if (_.isArrayLike(depVal)) {
        hasVal = !_.isEmpty(depVal);
      } else {
        hasVal = !_.isUndefined(depVal) && !_.isNull(depVal);
      }
      retVal = retVal || hasVal;
    });
    this.setRequired(retVal);
  }
  setProp(change, config) {
    if (config['debug']) {
    }
    let defered = false;
    let value;
    let checked;
    if (_.isObject(change)) {
      value = change['value'];
      defered = _.isUndefined(change['defered']) ? false : change['defered'];
      checked = _.isUndefined(change['checked']) ? false : change['checked'];
    } else {
      value = change;
      checked = true;
    }
    if (config['defer'] && !defered) {
      return;
    }
    if (config['valueCase']) {
      let caseSet;
      _.each(config['valueCase'], cases => {
        if (cases['val'] === value) {
          value = cases['set'];
          caseSet = checked;
          return false;
        }
      });
      if (caseSet) {
        this.setValue(this.getTranslated(value, undefined));
      }
    } else if (config['valueSet']) {
      if (this.formModel) {
        this.setValue(this.getTranslated(value, undefined));
      } else {
        this.value = this.getTranslated(value, undefined);
      }
    } else if (config['valueTest']) {
      if (_.includes(config['valueTest'], value)) {
        _.each(config['props'], prop => {
          this.setPropValue(prop, checked, config['debug']);
        });
      } else if (_.includes(config['valueFalse'], value)) {
        _.each(config['props'], prop => {
          this.setPropValue(prop, false, config['debug']);
        });
      }
    }
  }
  setPropValue(prop, checked, debug) {
    if (debug) {
    }
    if (prop.key === 'required') {
      if (checked) {
        this.setRequired(prop.val);
      } else {
        this.setRequired(!prop.val);
      }
    } else if (prop.key === 'value') {
      if (prop.clear && !checked) {
        if (this.formModel) {
          this.setValue('');
        } else {
          if (Array.isArray(this.value)) {
            // Since there is no formArray.clear(); in this version of angular:
            this.getControl().controls = [];
            this.getControl().setValue([]);
          } else {
            this.value = null;
          }
        }
      } else if (checked) {
        if (this.formModel) {
          this.setValue(this.getTranslated(prop.val, undefined));
        } else {
          this.value = this.getTranslated(prop.val, undefined);
        }
      }
    } else if (prop.key === 'visible') {
      if (checked) {
        // this.setVisibility(prop.val);
        this.updateVisible(prop.val);
      } else if (!checked) {
        this.updateVisible(!prop.val);
        // this.setVisibility(!prop.val);
      }
    }
  }
  updateVisibility(visible, config) {
    if (config['debug']) {
    }
    const fieldName = config['field'];
    const fieldValue = config['fieldValue'];
    let field;
    if (this.fieldMap && this.fieldMap[fieldName]) {
      field = this.fieldMap[fieldName]['field'];
      if (field && _.includes(field['value'], fieldValue)) {
        return true;
      } else {
        return false;
      }
    } else {
      return false;
    }
  }
  updateVisible(newVisible) {
    const that = this;
    this.pending.push(() => {
      if (!newVisible) {
        if (that.visible) {
          // remove validators
          if (that.formModel) {
            that.formModel.clearValidators();
            that.formModel.updateValueAndValidity();
          }
        }
      } else {
        if (!that.visible) {
          // restore validators
          if (that.formModel) {
            that.formModel.setValidators(that.validators);
            that.formModel.updateValueAndValidity();
          }
        }
      }
      that.visible = newVisible;
    });
  }
}
module.exports = Field;

// v4.6.1 dmp-form.component.ts:469–477, short circuits before checking an invalid form.
// field-simple.component.ts:779 passes disableValidation as forceValidate.
Field.bypassesInvalid = function (skipValidationOnSave, forceValidate = false) {
  if (skipValidationOnSave && (_.isUndefined(forceValidate) || _.isNull(forceValidate) || !forceValidate)) return true;
  if (skipValidationOnSave === false && forceValidate === true) return true;
  return false;
};
// v4.6.1 field-simple.ts Toggle.setToggle
Field.setToggle = function (options, editMode) {
  if (options.valueCheck && options.checkedWhen && editMode) return options.valueCheck === options.checkedWhen;
  return options.value || false;
};
// v4.6.1 field-tree-selector.component.ts TreeSelectorField constructor and setEmptyValue.
Field.treeValue = options => options.value || [];

// v4.6.1 dmp-field.component.ts:103–163. Omit DOM effects and template cache.
Field.isDisabled = function (disabledExpression, root) {
  if (disabledExpression == null) return null;
  const imports = {};
  _.forOwn(root, (val, key) => {
    imports[key] = val;
  });
  return _.template(disabledExpression)(imports) == 'true' ? 'disabled' : null;
};

// Ordinary Container and TabOrAccordionContainer inherit FieldBase.setVisibility.
// v4.6.1 field-repeatable.component.ts:288–362, queue timers on the harness bus.
Field.RepeatableContainer = class extends Field {
  setVisibility(data, eventConf = {}) {
    let newVisible = this.visible;
    if (_.isArray(this.visibilityCriteria)) {
      // save the value of this data in a map, so we can run complex conditional logic that depends on one or more fields
      if (!_.isEmpty(eventConf) && !_.isEmpty(eventConf.srcName)) {
        this.subscriptionData[eventConf.srcName] = data;
      }
      // only run the function set if we have all the data...
      if (_.size(this.subscriptionData) == _.size(this.visibilityCriteria)) {
        newVisible = true;
        _.each(this.visibilityCriteria, visibilityCriteria => {
          const dataEntry = this.subscriptionData[visibilityCriteria.fieldName];
          newVisible = newVisible && this.execVisibilityFn(dataEntry, visibilityCriteria);
        });
      }
    } else if (_.isObject(this.visibilityCriteria) && _.get(this.visibilityCriteria, 'type') == 'function') {
      newVisible = this.execVisibilityFn(data, this.visibilityCriteria);
    } else {
      newVisible = _.isEqual(data, this.visibilityCriteria);
    }
    const that = this;
    this.pending.push(() => {
      if (!newVisible) {
        if (that.visible) {
          // remove validators
          if (that.formModel) {
            if (that['disableValidators'] != null && typeof that['disableValidators'] == 'function') {
              that['disableValidators']();
            } else {
              that.formModel.clearValidators();
            }
            that.formModel.updateValueAndValidity();
          }
          for (let field of that.fields) {
            if (field.formModel) {
              if (field['disableValidators'] != null && typeof field['disableValidators'] == 'function') {
                field['disableValidators']();
              } else {
                field.formModel.clearValidators();
              }
              field.formModel.updateValueAndValidity();
            }
          }
        }
      } else {
        if (!that.visible) {
          // restore validators
          if (that.formModel) {
            if (that['enableValidators'] != null && typeof that['enableValidators'] == 'function') {
              that['enableValidators']();
            } else {
              that.formModel.setValidators(that.validators);
            }
            that.formModel.updateValueAndValidity();
          }
          for (let field of that.fields) {
            if (field.formModel) {
              if (field['enableValidators'] != null && typeof field['enableValidators'] == 'function') {
                field['enableValidators']();
              } else {
                field.formModel.setValidators(field.validators);
              }
              field.formModel.updateValueAndValidity();
            }
          }
        }
      }
      that.visible = newVisible;
    });
    if (eventConf.returnData == true) {
      return data;
    }
  }
};
