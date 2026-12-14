import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { FormControl, FormGroup, Validators } from '@angular/forms';
import { FormFieldBaseComponent, FormFieldCompMapEntry, LoggerService } from '@researchdatabox/portal-ng-common';
import { FormComponentEventBus } from './form-component-event-bus.service';
import { FormComponentValueChangeEventConsumer } from './form-component-change-event-consumer';
import { FormComponentEventType, FieldValueChangedEvent, recordImportApplications } from './form-component-event.types';
import { ExpressionsConditionKind, FormExpressionsConfigFrame } from '@researchdatabox/sails-ng-common';
import { Subject } from 'rxjs';
import { CustomSetValueControl } from '../custom-set-value.control';
import { createSetup } from './spec-helper';

describe('FormComponentValueChangeEventConsumer', () => {
  let eventBus: jasmine.SpyObj<FormComponentEventBus>;
  let consumer: FormComponentValueChangeEventConsumer;
  let eventStream$: Subject<FieldValueChangedEvent>;
  let loggerService: jasmine.SpyObj<LoggerService>;

  beforeEach(() => {
    loggerService = jasmine.createSpyObj<LoggerService>('LoggerService', ['debug', 'warn', 'error']);

    TestBed.configureTestingModule({
      providers: [{ provide: LoggerService, useValue: loggerService }],
    });

    eventStream$ = new Subject();
    eventBus = jasmine.createSpyObj<FormComponentEventBus>('FormComponentEventBus', ['select$', 'publish']);
    eventBus.select$.and.returnValue(eventStream$.asObservable());

    consumer = TestBed.runInInjectionContext(() => new FormComponentValueChangeEventConsumer(eventBus));
  });

  afterEach(() => {
    consumer.destroy();
  });

  it('should subscribe to FIELD_VALUE_CHANGED events when bound', () => {
    const expr: FormExpressionsConfigFrame = {
      name: 'model-update',
      config: {
        target: 'model.value',
        condition: 'otherField',
        conditionKind: ExpressionsConditionKind.JSONPointer,
        template: '',
      },
    };
    const { definition, component } = createSetup([expr]);

    consumer.bind({ component, definition });

    expect(eventBus.select$).toHaveBeenCalledWith(FormComponentEventType.FIELD_VALUE_CHANGED);
  });

  it('should update model value when target is "model.value"', fakeAsync(() => {
    const expr: FormExpressionsConfigFrame = {
      name: 'model-update',
      config: {
        target: 'model.value',
        condition: 'otherField',
        conditionKind: ExpressionsConditionKind.JSONPointer,
        template: '',
      },
    };
    const { control, definition, component } = createSetup([expr]);

    spyOn<any>(consumer, 'getMatchedExpressions').and.returnValue(Promise.resolve([expr]));

    consumer.bind({ component, definition });

    const event: FieldValueChangedEvent = {
      type: 'field.value.changed',
      fieldId: 'otherField',
      sourceId: 'otherField',
      value: 'newValue',
      timestamp: Date.now(),
    };

    eventStream$.next(event);
    tick();

    expect(control.value).toBe('newValue');
  }));

  it('should broadcast form status after silent model updates', fakeAsync(() => {
    const expr: FormExpressionsConfigFrame = {
      name: 'model-update-broadcast-status',
      config: {
        target: 'model.value',
        condition: 'otherField',
        conditionKind: ExpressionsConditionKind.JSONPointer,
        template: '',
      },
    };
    const { control, definition, component } = createSetup([expr]);
    control.addValidators(Validators.required);
    control.updateValueAndValidity();
    const formComponent = {
      getQuerySource: () => undefined,
      broadcastFormStatus: jasmine.createSpy('broadcastFormStatus'),
    };

    spyOn<any>(consumer, 'getMatchedExpressions').and.returnValue(Promise.resolve([expr]));
    consumer.formComponent = formComponent as any;

    consumer.bind({ component, definition });

    const event: FieldValueChangedEvent = {
      type: 'field.value.changed',
      fieldId: 'otherField',
      sourceId: 'otherField',
      value: 'newValue',
      timestamp: Date.now(),
    };

    eventStream$.next(event);
    tick();

    expect(control.value).toBe('newValue');
    expect(control.valid).toBeTrue();
    expect(formComponent.broadcastFormStatus).toHaveBeenCalledTimes(1);
  }));

  it('should not update model value if unchanged', fakeAsync(() => {
    const expr: FormExpressionsConfigFrame = {
      name: 'model-update',
      config: {
        target: 'model.value',
        condition: 'otherField',
        conditionKind: ExpressionsConditionKind.JSONPointer,
        template: '',
      },
    };
    const { control, definition, component } = createSetup([expr]);
    control.setValue('sameValue');
    const formComponent = {
      getQuerySource: () => undefined,
      broadcastFormStatus: jasmine.createSpy('broadcastFormStatus'),
    };

    spyOn<any>(consumer, 'getMatchedExpressions').and.returnValue(Promise.resolve([expr]));
    const setValueSpy = spyOn(control, 'setValue').and.callThrough();
    consumer.formComponent = formComponent as any;

    consumer.bind({ component, definition });

    const event: FieldValueChangedEvent = {
      type: 'field.value.changed',
      fieldId: 'otherField',
      sourceId: 'otherField',
      value: 'sameValue',
      timestamp: Date.now(),
    };

    eventStream$.next(event);
    tick();

    expect(setValueSpy).not.toHaveBeenCalled();
    expect(formComponent.broadcastFormStatus).not.toHaveBeenCalled();
  }));

  it('should resync component display after silent model updates', fakeAsync(() => {
    const expr: FormExpressionsConfigFrame = {
      name: 'model-update-display-sync',
      config: {
        target: 'model.value',
        condition: 'otherField',
        conditionKind: ExpressionsConditionKind.JSONPointer,
        template: '',
      },
    };
    const { control, definition } = createSetup([expr]);
    const syncDisplayFromModel = jasmine.createSpy('syncDisplayFromModel').and.resolveTo();
    const component = {
      formFieldConfigName: () => 'test-field',
      model: { formControl: control },
      syncDisplayFromModel,
    } as unknown as FormFieldBaseComponent<unknown>;

    spyOn<any>(consumer, 'getMatchedExpressions').and.returnValue(Promise.resolve([expr]));

    consumer.bind({ component, definition });

    const event: FieldValueChangedEvent = {
      type: 'field.value.changed',
      fieldId: 'otherField',
      sourceId: 'otherField',
      value: 'newValue',
      timestamp: Date.now(),
    };

    eventStream$.next(event);
    tick();

    expect(control.value).toBe('newValue');
    expect(syncDisplayFromModel).toHaveBeenCalled();
  }));

  it('should resync nested child component displays after silent group updates', fakeAsync(() => {
    const expr: FormExpressionsConfigFrame = {
      name: 'group-model-update-display-sync',
      config: {
        target: 'model.value',
        condition: 'otherField',
        conditionKind: ExpressionsConditionKind.JSONPointer,
        template: '',
      },
    };
    const control = new FormControl({ name: '' });
    const definition = {
      model: { formControl: control },
      expressions: [expr],
      lineagePaths: { formConfig: ['root'] },
      layout: { componentDefinition: { config: {} } },
      component: { componentDefinition: { config: {} } },
    } as unknown as FormFieldCompMapEntry;
    const syncDisplayFromModel = jasmine.createSpy('syncDisplayFromModel').and.resolveTo();
    const component = {
      formFieldConfigName: () => 'test-group',
      model: { formControl: control },
      formFieldBaseComponents: [
        {
          syncDisplayFromModel,
        },
      ],
    } as unknown as FormFieldBaseComponent<unknown>;

    spyOn<any>(consumer, 'getMatchedExpressions').and.returnValue(Promise.resolve([expr]));

    consumer.bind({ component, definition });

    const event: FieldValueChangedEvent = {
      type: 'field.value.changed',
      fieldId: 'otherField',
      sourceId: 'otherField',
      value: { name: 'Alice Scott' },
      timestamp: Date.now(),
    };

    eventStream$.next(event);
    tick();

    expect(control.value).toEqual({ name: 'Alice Scott' });
    expect(syncDisplayFromModel).toHaveBeenCalled();
  }));

  describe('target updates', async () => {
    it('should update layout config when target starts with "layout."', fakeAsync(() => {
      const expr: FormExpressionsConfigFrame = {
        name: 'layout-update',
        config: {
          target: 'layout.disabled',
          condition: 'otherField',
          template: '',
        },
      };
      const { definition, component } = createSetup([expr]);

      spyOn<any>(consumer, 'getMatchedExpressions').and.returnValue(Promise.resolve([expr]));
      const layoutSetPropertySpy = spyOn<any>(definition?.layout, 'setProperty');
      const componentSetPropertySpy = spyOn<any>(definition?.component, 'setProperty');
      const modelSetDisabledSpy = spyOn<any>(component?.model, 'setDisabled');

      consumer.bind({ component, definition });

      const event: FieldValueChangedEvent = {
        type: 'field.value.changed',
        fieldId: 'otherField',
        sourceId: 'otherField',
        value: 'enabled',
        timestamp: Date.now(),
      };

      eventStream$.next(event);
      tick();

      expect(layoutSetPropertySpy).toHaveBeenCalledOnceWith('disabled', 'enabled');
      expect(componentSetPropertySpy).toHaveBeenCalledTimes(0);
      expect(modelSetDisabledSpy).toHaveBeenCalledTimes(0);
    }));

    it('should update component config when target starts with "component."', fakeAsync(() => {
      const expr: FormExpressionsConfigFrame = {
        name: 'component-update',
        config: {
          target: 'component.someSetting',
          condition: 'otherField',
          template: '',
        },
      };
      const { definition, component } = createSetup([expr]);

      spyOn<any>(consumer, 'getMatchedExpressions').and.returnValue(Promise.resolve([expr]));
      const layoutSetPropertySpy = spyOn<any>(definition?.layout, 'setProperty');
      const componentSetPropertySpy = spyOn<any>(definition?.component, 'setProperty');
      const modelSetDisabledSpy = spyOn<any>(component?.model, 'setDisabled');

      consumer.bind({ component, definition });

      const event: FieldValueChangedEvent = {
        type: 'field.value.changed',
        fieldId: 'otherField',
        sourceId: 'otherField',
        value: 'enabled',
        timestamp: Date.now(),
      };

      eventStream$.next(event);
      tick();

      expect(layoutSetPropertySpy).toHaveBeenCalledTimes(0);
      expect(componentSetPropertySpy).toHaveBeenCalledOnceWith('someSetting', 'enabled');
      expect(modelSetDisabledSpy).toHaveBeenCalledTimes(0);
    }));

    it('should update component config and formControl.disabled when target is "component.disabled"', fakeAsync(() => {
      const expr: FormExpressionsConfigFrame = {
        name: 'component-update',
        config: {
          target: 'component.disabled',
          condition: 'otherField',
          template: '',
        },
      };
      const { control, definition, component } = createSetup([expr]);

      spyOn<any>(consumer, 'getMatchedExpressions').and.returnValue(Promise.resolve([expr]));
      const layoutSetPropertySpy = spyOn<any>(definition?.layout, 'setProperty');
      const componentSetPropertySpy = spyOn<any>(definition?.component, 'setProperty');
      const modelSetDisabledSpy = spyOn<any>(component?.model, 'setDisabled');

      consumer.bind({ component, definition });

      const event: FieldValueChangedEvent = {
        type: 'field.value.changed',
        fieldId: 'otherField',
        sourceId: 'otherField',
        value: 'enabled',
        timestamp: Date.now(),
      };

      eventStream$.next(event);
      tick();

      expect(layoutSetPropertySpy).toHaveBeenCalledTimes(0);
      // The component.setProperty method has a special case for 'disabled' that also calls model.setDisabled.
      expect(componentSetPropertySpy).toHaveBeenCalledOnceWith('disabled', 'enabled');
      expect(modelSetDisabledSpy).toHaveBeenCalledTimes(0);
    }));
    it('should update model disabled when target is model.disabled', fakeAsync(() => {
      const expr: FormExpressionsConfigFrame = {
        name: 'model-disabled-update',
        config: {
          target: 'model.disabled',
          condition: 'otherField',
          template: '',
        },
      };
      const { definition, component } = createSetup([expr]);

      spyOn<any>(consumer, 'getMatchedExpressions').and.returnValue(Promise.resolve([expr]));
      const layoutSetPropertySpy = spyOn<any>(definition?.layout, 'setProperty');
      const componentSetPropertySpy = spyOn<any>(definition?.component, 'setProperty');
      const modelSetDisabledSpy = spyOn<any>(component?.model, 'setDisabled');

      consumer.bind({ component, definition });

      const event: FieldValueChangedEvent = {
        type: 'field.value.changed',
        fieldId: 'otherField',
        sourceId: 'otherField',
        value: 'enabled',
        timestamp: Date.now(),
      };

      eventStream$.next(event);
      tick();

      expect(layoutSetPropertySpy).toHaveBeenCalledTimes(0);
      expect(componentSetPropertySpy).toHaveBeenCalledTimes(0);
      expect(modelSetDisabledSpy).toHaveBeenCalledOnceWith(true, { emitEvent: false, onlySelf: true });
    }));
    it('should update component, layout, model disabled when target is field.disabled', fakeAsync(() => {
      const expr: FormExpressionsConfigFrame = {
        name: 'field-disabled-update',
        config: {
          target: 'field.disabled',
          condition: 'otherField',
          template: '',
        },
      };
      const { definition, component } = createSetup([expr]);

      spyOn<any>(consumer, 'getMatchedExpressions').and.returnValue(Promise.resolve([expr]));
      const layoutSetPropertySpy = spyOn<any>(definition?.layout, 'setProperty');
      const componentSetPropertySpy = spyOn<any>(definition?.component, 'setProperty');
      const modelSetDisabledSpy = spyOn<any>(component?.model, 'setDisabled');

      consumer.bind({ component, definition });

      const event: FieldValueChangedEvent = {
        type: 'field.value.changed',
        fieldId: 'otherField',
        sourceId: 'otherField',
        value: 'enabled',
        timestamp: Date.now(),
      };

      eventStream$.next(event);
      tick();

      expect(layoutSetPropertySpy).toHaveBeenCalledOnceWith('disabled', true);
      expect(componentSetPropertySpy).toHaveBeenCalledOnceWith('disabled', true);
      expect(modelSetDisabledSpy).toHaveBeenCalledOnceWith(true, { emitEvent: false, onlySelf: true });
    }));
    it('should update component and layout visible when target is field.visible', fakeAsync(() => {
      const expr: FormExpressionsConfigFrame = {
        name: 'field-disabled-update',
        config: {
          target: 'field.visible',
          condition: 'otherField',
          template: '',
        },
      };
      const { definition, component } = createSetup([expr]);

      spyOn<any>(consumer, 'getMatchedExpressions').and.returnValue(Promise.resolve([expr]));
      const layoutSetPropertySpy = spyOn<any>(definition?.layout, 'setProperty');
      const componentSetPropertySpy = spyOn<any>(definition?.component, 'setProperty');
      const modelSetDisabledSpy = spyOn<any>(component?.model, 'setDisabled');

      consumer.bind({ component, definition });

      const event: FieldValueChangedEvent = {
        type: 'field.value.changed',
        fieldId: 'otherField',
        sourceId: 'otherField',
        value: false,
        timestamp: Date.now(),
      };

      eventStream$.next(event);
      tick();

      expect(layoutSetPropertySpy).toHaveBeenCalledOnceWith('visible', false);
      expect(componentSetPropertySpy).toHaveBeenCalledOnceWith('visible', false);
      expect(modelSetDisabledSpy).toHaveBeenCalledTimes(0);
    }));
  });

  it('should use template evaluation when hasTemplate is true', fakeAsync(() => {
    const expr: FormExpressionsConfigFrame = {
      name: 'template-update',
      config: {
        target: 'model.value',
        hasTemplate: true,
        condition: 'otherField',
        template: '',
      },
    };
    const { control, definition, component } = createSetup([expr]);

    spyOn<any>(consumer, 'getMatchedExpressions').and.returnValue(Promise.resolve([expr]));
    spyOn<any>(consumer, 'evaluateExpressionJSONata').and.returnValue(Promise.resolve('templatedValue'));

    consumer.bind({ component, definition });

    const event: FieldValueChangedEvent = {
      type: 'field.value.changed',
      fieldId: 'source',
      sourceId: 'source',
      value: 'orig',
      timestamp: Date.now(),
    };

    eventStream$.next(event);
    tick();

    expect(consumer['evaluateExpressionJSONata']).toHaveBeenCalledWith(expr, event, 'template');
    expect(control.value).toBe('templatedValue');
  }));

  it('should fall back to original event data when structuredClone fails but still evaluate JSONata', async () => {
    const expr: FormExpressionsConfigFrame = {
      name: 'template-clone-fallback',
      config: {
        target: 'model.value',
        hasTemplate: true,
        condition: 'source',
        template: '',
      },
    };
    const { definition, component } = createSetup([expr]);
    const evaluateSpy = jasmine.createSpy('evaluate').and.resolveTo('templatedValue');

    (consumer as any).options = { component, definition };
    (consumer as any).expressions = [expr];
    (consumer as any).formComp = {
      form: {
        value: {
          source: {
            bad: () => 'not cloneable 1',
          },
        },
      },
    };
    spyOn<any>(consumer, 'getCompiledItems').and.resolveTo({ evaluate: evaluateSpy });

    const event: FieldValueChangedEvent = {
      type: 'field.value.changed',
      fieldId: 'source',
      sourceId: 'source',
      value: {
        bad: () => 'not cloneable 2',
      },
      timestamp: Date.now(),
    };

    const result = await (consumer as any).evaluateExpressionJSONata(expr, event, 'template');

    expect(result).toBe('templatedValue');
    expect(evaluateSpy).toHaveBeenCalled();
    expect(loggerService.warn).toHaveBeenCalledTimes(3);
    expect(loggerService.warn.calls.allArgs().map(args => [args[0], args[1]?.toString()])).toEqual([
      [
        'FormComponentValueChangeEventConsumer: Failed to clone value for JSONata context. Falling back to the original value.',
        "DataCloneError: Failed to execute 'structuredClone' on 'Window': () => 'not cloneable 1' could not be cloned.",
      ],
      [
        'FormComponentValueChangeEventConsumer: Failed to clone event for JSONata context. Falling back to the original value.',
        "DataCloneError: Failed to execute 'structuredClone' on 'Window': () => 'not cloneable 2' could not be cloned.",
      ],
      [
        'FormComponentValueChangeEventConsumer: Failed to clone formData for JSONata context. Falling back to the original value.',
        "DataCloneError: Failed to execute 'structuredClone' on 'Window': () => 'not cloneable 1' could not be cloned.",
      ],
    ]);
    expect(loggerService.error).not.toHaveBeenCalled();

    const [templateKey, context] = evaluateSpy.calls.mostRecent().args;
    expect(templateKey).toEqual(['root', 'expressions', 0, 'config', 'template']);
    expect(context.event).toBe(event);
    expect(context.formData).toBe((consumer as any).formComp.form.value);
    expect(context.value).toBe((consumer as any).formComp.form.value.source);
  });

  it('should evaluate JSONata with raw form values so disabled fields are available', async () => {
    const expr: FormExpressionsConfigFrame = {
      name: 'template-raw-form-value',
      config: {
        target: 'model.value',
        hasTemplate: true,
        condition: 'source',
        template: '',
      },
    };
    const { definition, component } = createSetup([expr]);
    const evaluateSpy = jasmine.createSpy('evaluate').and.resolveTo('templatedValue');
    const rawValue = {
      source: 'raw source',
      citation_publication_date: '2026-06-10T00:00:00.000Z',
    };

    (consumer as any).options = { component, definition };
    (consumer as any).expressions = [expr];
    (consumer as any).formComp = {
      form: {
        value: {
          source: 'enabled source',
        },
        getRawValue: () => rawValue,
      },
    };
    spyOn<any>(consumer, 'getCompiledItems').and.resolveTo({ evaluate: evaluateSpy });

    const event: FieldValueChangedEvent = {
      type: 'field.value.changed',
      fieldId: 'source',
      sourceId: 'source',
      value: 'event source',
      timestamp: Date.now(),
    };

    await (consumer as any).evaluateExpressionJSONata(expr, event, 'template');

    const [, context] = evaluateSpy.calls.mostRecent().args;
    expect(context.formData).toEqual(rawValue);
    expect(context.value).toBe('raw source');
  });

  it('should normalize a plain field name to a JSON Pointer for context.value lookup', async () => {
    const expr: FormExpressionsConfigFrame = {
      name: 'template-plain-field-name',
      config: {
        target: 'model.value',
        hasTemplate: true,
        condition: 'source',
        template: '',
      },
    };
    const { definition, component } = createSetup([expr]);
    const evaluateSpy = jasmine.createSpy('evaluate').and.resolveTo('templatedValue');
    const rawValue = {
      source: 'plain-name value',
    };

    (consumer as any).options = { component, definition };
    (consumer as any).expressions = [expr];
    (consumer as any).formComp = {
      form: {
        value: rawValue,
        getRawValue: () => rawValue,
      },
    };
    spyOn<any>(consumer, 'getCompiledItems').and.resolveTo({ evaluate: evaluateSpy });

    const event: FieldValueChangedEvent = {
      type: 'field.value.changed',
      fieldId: 'source',
      sourceId: 'source',
      value: 'event source',
      timestamp: Date.now(),
    };

    await (consumer as any).evaluateExpressionJSONata(expr, event, 'template');

    const [, context] = evaluateSpy.calls.mostRecent().args;
    expect(context.value).toBe('plain-name value');
  });

  it('should quietly fall back to the flat field value when the event fieldId is a config path', async () => {
    const expr: FormExpressionsConfigFrame = {
      name: 'template-config-path-field-name',
      config: {
        target: 'model.value',
        hasTemplate: true,
        condition: '/mainTab/about/dataRecord',
        template: '',
      },
    };
    const { definition, component } = createSetup([expr]);
    const evaluateSpy = jasmine.createSpy('evaluate').and.resolveTo('templatedValue');
    const dataRecord = { oid: 'record-1', title: 'Selected record' };
    const rawValue = {
      dataRecord,
    };

    (consumer as any).options = { component, definition };
    (consumer as any).expressions = [expr];
    (consumer as any).formComp = {
      form: {
        value: rawValue,
        getRawValue: () => rawValue,
      },
    };
    spyOn<any>(consumer, 'getCompiledItems').and.resolveTo({ evaluate: evaluateSpy });

    const event: FieldValueChangedEvent = {
      type: 'field.value.changed',
      fieldId: '/mainTab/about/dataRecord',
      sourceId: '/mainTab/about/dataRecord',
      value: dataRecord,
      timestamp: Date.now(),
    };

    await (consumer as any).evaluateExpressionJSONata(expr, event, 'template');

    const [, context] = evaluateSpy.calls.mostRecent().args;
    expect(context.value).toEqual(dataRecord);
    expect(loggerService.error).not.toHaveBeenCalled();
  });

  it('should include requestParams in JSONata evaluation context', async () => {
    const expr: FormExpressionsConfigFrame = {
      name: 'template-request-params',
      config: {
        target: 'model.value',
        hasTemplate: true,
        condition: 'source',
        template: '',
      },
    };
    const { definition, component } = createSetup([expr]);
    const evaluateSpy = jasmine.createSpy('evaluate').and.resolveTo('templatedValue');

    (consumer as any).options = { component, definition };
    (consumer as any).expressions = [expr];
    (consumer as any).formComp = {
      form: {
        value: {
          source: 'current',
        },
      },
      requestParams: () => ({
        focusTabId: 'tab2',
      }),
    };
    spyOn<any>(consumer, 'getCompiledItems').and.resolveTo({ evaluate: evaluateSpy });

    const event: FieldValueChangedEvent = {
      type: 'field.value.changed',
      fieldId: 'source',
      sourceId: '*',
      value: 'orig',
      timestamp: Date.now(),
    };

    await (consumer as any).evaluateExpressionJSONata(expr, event, 'template');

    const [, context] = evaluateSpy.calls.mostRecent().args;
    expect(context.requestParams).toEqual({ focusTabId: 'tab2' });
    expect(context.runtimeContext).toEqual({ requestParams: { focusTabId: 'tab2' } });
  });

  for (const conditionKind of [ExpressionsConditionKind.JSONata, ExpressionsConditionKind.JSONataQuery]) {
    it(`keeps the event-value fallback for ordinary ${conditionKind} condition failures`, fakeAsync(() => {
      const { control, definition, component } = createSetup([{
        name: 'copy-value',
        config: { conditionKind, condition: 'true', target: 'model.value', template: '' },
      }]);
      const evaluate = jasmine.createSpy('evaluate').and.rejectWith(new Error('Expression evaluation failed'));
      spyOn<any>(consumer, 'getCompiledItems').and.resolveTo({ evaluate });
      consumer.bind({ component, definition });
      const value = { label: 'Ordinary event' };

      eventStream$.next({
        type: FormComponentEventType.FIELD_VALUE_CHANGED,
        fieldId: '/source',
        sourceId: '*',
        value,
        timestamp: Date.now(),
      });
      tick();

      expect(evaluate).toHaveBeenCalled();
      expect(control.value).toBe(value);
    }));
  }

  it('should expose JSONataQuery runtime context under named properties', async () => {
    const expr: FormExpressionsConfigFrame = {
      name: 'jsonata-query-request-params',
      config: {
        target: 'model.value',
        condition: '$exists(runtimeContext.requestParams.focusTabId) and querySource[0].name = "parent"',
        conditionKind: ExpressionsConditionKind.JSONataQuery,
        template: '',
      },
    };
    const evaluateExpressionSpy = spyOn<any>(consumer, 'evaluateExpressionJSONata').and.resolveTo(true);
    const event: FieldValueChangedEvent = {
      type: 'field.value.changed',
      fieldId: 'source',
      sourceId: '*',
      value: 'orig',
      timestamp: Date.now(),
    };

    const matched = await (consumer as any).hasMatchedJSONataQueryCondition(
      {
        condition: expr.config.condition || '',
        conditionKind: ExpressionsConditionKind.JSONataQuery,
        expression: expr,
        event,
        querySource: {
          queryOrigSource: [],
          querySource: [{ name: 'parent' }],
          jsonPointerSource: {},
          runtimeContext: {
            requestParams: {
              focusTabId: 'tab2',
            },
          },
          event,
        },
      },
      expr
    );

    expect(matched).toBeTrue();
    expect(evaluateExpressionSpy).toHaveBeenCalledWith(expr, event, 'condition', {
      querySource: [{ name: 'parent' }],
      runtimeContext: {
        requestParams: {
          focusTabId: 'tab2',
        },
      },
    });
  });

  it('should warn if target is unknown', fakeAsync(() => {
    const expr = {
      name: 'unknown-target',
      config: {
        target: 'unknown.target',
        condition: 'otherField',
        template: '',
      },
    } as unknown as FormExpressionsConfigFrame;
    const { definition, component } = createSetup([expr]);

    spyOn<any>(consumer, 'getMatchedExpressions').and.returnValue(Promise.resolve([expr]));

    consumer.bind({ component, definition });

    const event: FieldValueChangedEvent = {
      type: 'field.value.changed',
      fieldId: 'otherField',
      sourceId: 'otherField',
      value: 'val',
      timestamp: Date.now(),
    };

    eventStream$.next(event);
    tick();

    expect(loggerService.warn).toHaveBeenCalled();
  }));

  it('should not consume events if no expressions are defined', () => {
    const { definition, component } = createSetup([]);

    // No expressions means bind returns without subscribing
    expect(() => consumer.bind({ component, definition })).not.toThrow();
    // Ensure no subscription was attempted
    expect(eventBus.select$).not.toHaveBeenCalled();
  });

  it('should return expression from getMatchedExpressions if condition is undefined or null', async () => {
    const exprUndefined: FormExpressionsConfigFrame = {
      name: 'undefined-condition',
      config: {
        target: 'model.value',
        condition: undefined,
        template: '',
      },
    };
    const exprNull: FormExpressionsConfigFrame = {
      name: 'null-condition',
      config: {
        target: 'model.value',
        condition: null as any,
        template: '',
      },
    };
    const event: FieldValueChangedEvent = {
      type: 'field.value.changed',
      fieldId: 'otherField',
      sourceId: 'otherField',
      value: 'val',
      timestamp: Date.now(),
    };

    const matched = await (consumer as any).getMatchedExpressions(event, [exprUndefined, exprNull]);

    expect(matched).toBeTruthy();
    expect(matched.length).toBe(2);
    expect(matched).toContain(exprUndefined);
    expect(matched).toContain(exprNull);
  });

  it('should clean up subscriptions on destroy', () => {
    const expr: FormExpressionsConfigFrame = {
      name: 'destroy-test',
      config: {
        target: 'model.value',
        condition: 'otherField',
        template: '',
      },
    };
    const { definition, component } = createSetup([expr]);

    consumer.bind({ component, definition });
    consumer.destroy();

    // Subsequent events should not be processed
    spyOn<any>(consumer, 'consumeEvent');

    const event: FieldValueChangedEvent = {
      type: 'field.value.changed',
      fieldId: 'otherField',
      sourceId: 'otherField',
      value: 'val',
      timestamp: Date.now(),
    };

    eventStream$.next(event);

    expect(consumer['consumeEvent']).not.toHaveBeenCalled();
  });

  function bindContributorImport(
    group: FormGroup,
    evaluate = (_key: string, context: { event: FieldValueChangedEvent }) => context.event.value.person
  ) {
    const expr: FormExpressionsConfigFrame = {
      name: 'rdmp-contributor',
      config: { target: 'model.value', hasTemplate: true, template: 'event.value.person' },
    };
    const { model, definition, component } = createSetup([expr]);
    Object.assign(model, { formControl: group, fieldConfig: { class: 'GroupModel' } });
    spyOn<any>(consumer, 'getCompiledItems').and.resolveTo({ evaluate });
    consumer.bind({ component, definition });

    return async (person?: unknown, mode: FieldValueChangedEvent['recordImport'] | 'templated' = 'changed-selection') => {
      const pending: Promise<void>[] = [];
      eventStream$.next({
        type: 'field.value.changed', fieldId: 'rdmpGetter', sourceId: '*', timestamp: Date.now(),
        value: { person },
        ...(mode === 'templated' ? {} : { recordImport: mode }),
        [recordImportApplications]: { changedSelection: mode === 'changed-selection' || mode === 'templated', pending },
      });
      await Promise.all(pending);
    };
  }

  it('replaces sparse linked contributors without retaining optional values or importing legacy keys', async () => {
    const group = new FormGroup({
      text_full_name: new FormControl('', Validators.required),
      email: new FormControl('', Validators.required),
      honorific: new FormControl('Dr'),
      orcid: new FormControl('previous identifier'),
      given_name: new FormControl({ value: 'Previous', disabled: true }),
    });
    const select = bindContributorImport(group);
    const changed = jasmine.createSpy('changed');
    group.valueChanges.subscribe(changed);
    const person = { text_full_name: 'Sam Lee', email: 'sam@example.org' };
    await select({ ...person, username: 'sam', role: 'admin' });
    expect(group.getRawValue()).toEqual({ ...person, honorific: null, orcid: null, given_name: null });
    expect(group.valid).toBeTrue();
    await select({ text_full_name: 'Jo Kim', orcid: 'supplied identifier' });
    expect(group.controls.orcid.value).toBe('supplied identifier');
    expect(group.controls.email.hasError('required')).toBeTrue();
    await select();
    expect(Object.values(group.getRawValue())).toEqual([null, null, null, null, null]);
    expect(changed).not.toHaveBeenCalled();
  });

  for (const mode of ['same-selection', 'metadata-refresh'] as const) {
    it(`preserves a missing contributor but replaces a supplied sparse object on ${mode}`, async () => {
      const group = new FormGroup({ email: new FormControl('old@example.org'), orcid: new FormControl('local') });
      const select = bindContributorImport(group);
      const original = group.getRawValue();
      await select(null, mode);
      await select(undefined, mode);
      expect(group.getRawValue()).toEqual(original);

      await select({ email: 'new@example.org' }, mode);
      expect(group.getRawValue()).toEqual({ email: 'new@example.org', orcid: null });
    });
  }

  it('clears an explicitly null contributor when switching links', async () => {
    const group = new FormGroup({ email: new FormControl('old@example.org') });
    await bindContributorImport(group)(null);
    expect(group.controls.email.value).toBeNull();
  });

  it('preserves a group when a templated metadata emission omits the contributor', async () => {
    const group = new FormGroup({ email: new FormControl('local@example.org') });
    await bindContributorImport(group)(undefined, 'templated');
    expect(group.controls.email.value).toBe('local@example.org');
  });

  it('preserves falsy values and clears every control for an empty imported object', async () => {
    const group = new FormGroup({
      active: new FormControl(true), count: new FormControl(1), email: new FormControl('old@example.org'),
    });
    const select = bindContributorImport(group);
    const person = { active: false, count: 0, email: '' };
    await select(person);
    expect(group.getRawValue()).toEqual(person);
    await select({});
    expect(group.getRawValue()).toEqual({ active: null, count: null, email: null });
  });

  it('passes ordinary sparse expressions to the group setter unchanged', fakeAsync(() => {
    const group: FormGroup = new FormGroup({ email: new FormControl(''), orcid: new FormControl('local') });
    const setter = spyOn(group, 'setValue');
    bindContributorImport(group);
    const person = { email: 'sam@example.org' };
    eventStream$.next({
      type: 'field.value.changed', fieldId: 'otherField', sourceId: '*', timestamp: Date.now(), value: { person },
    });
    tick();
    expect(setter).toHaveBeenCalledWith(person, { emitEvent: false });
  }));

  it('rejects a failed import expression without clearing the contributor', async () => {
    const group = new FormGroup({ email: new FormControl('local@example.org') });
    const select = bindContributorImport(group, () => { throw new Error('Invalid template'); });
    await expectAsync(select()).toBeRejectedWithError('Could not evaluate the linked record import.');
    expect(group.controls.email.value).toBe('local@example.org');
  });

  it('passes the original contributor to a custom group setter', async () => {
    const setCustomValue = jasmine.createSpy('setCustomValue');
    const group = Object.assign(new FormGroup({ orcid: new FormControl('') }), { setCustomValue });
    const person = { username: 'sam' };
    await bindContributorImport(group)(person);
    expect(setCustomValue).toHaveBeenCalledWith(person, { emitEvent: false });
  });

  it('leaves nested group assignments to the existing setter', async () => {
    const group = new FormGroup({ name: new FormGroup({ given: new FormControl('') }) });
    const setter = spyOn(group, 'setValue');
    const person = { name: { given: 'Sam' }, username: 'sam' };
    await bindContributorImport(group)(person);
    expect(setter).toHaveBeenCalledWith(person, { emitEvent: false });
  });

  it('should use a custom control value setter when one is registered', fakeAsync(() => {
    const expr: FormExpressionsConfigFrame = {
      name: 'custom-control-setter',
      config: {
        target: 'model.value',
        condition: 'otherField',
        template: '',
      },
    };
    const control = new FormControl('existing') as FormControl & CustomSetValueControl<unknown>;
    const customSetter = jasmine.createSpy('customSetter').and.resolveTo(undefined);
    control.setCustomValue = customSetter;
    const setValueSpy = spyOn(control, 'setValue').and.callThrough();
    const definition = {
      model: { formControl: control },
      expressions: [expr],
      lineagePaths: { formConfig: ['root'] },
      layout: { componentDefinition: { config: {} } },
      component: { componentDefinition: { config: {} } },
    } as unknown as FormFieldCompMapEntry;

    const component = {
      formFieldConfigName: () => 'test-field',
      model: { formControl: control },
    } as unknown as FormFieldBaseComponent<unknown>;

    spyOn<any>(consumer, 'getMatchedExpressions').and.returnValue(Promise.resolve([expr]));

    consumer.bind({ component, definition });

    const event: FieldValueChangedEvent = {
      type: 'field.value.changed',
      fieldId: 'otherField',
      sourceId: 'otherField',
      value: [{ name: 'new row' }],
      timestamp: Date.now(),
    };

    eventStream$.next(event);
    tick();

    expect(customSetter).toHaveBeenCalledWith([{ name: 'new row' }], { emitEvent: false });
    expect(setValueSpy).not.toHaveBeenCalled();
  }));
});
