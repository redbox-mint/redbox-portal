import { inject } from '@angular/core';
import { RelatedDataStateService, RelatedDataWorkScope } from '../related-records/related-data-state.service';
import type { ProjectedViewRuleData } from '@researchdatabox/sails-ng-common';
import { FormComponentEventBus } from './form-component-event-bus.service';
import {
  FormComponentEvent,
  FormComponentEventType,
  FormComponentEventTypeValue,
  recordImportApplications,
} from './form-component-event.types';
import {
  FormComponentEventBaseProducerConsumer,
  FormComponentEventBindingOptions,
  FormComponentEventQuerySource,
} from './form-component-base-event-producer-consumer';
import {
  FormExpressionsConfigFrame,
  ExpressionsConditionKind,
  ExpressionsConditionKindType,
  FormExpressionsTargetValidationGroups,
  DynamicScriptResponse,
  jsonataDecodeCompile,
  type ProjectedRulePairs,
} from '@researchdatabox/sails-ng-common';
import { isEmpty as _isEmpty, merge } from 'lodash-es';
import { ControlSetValueOptions, isTypeFormValidationGroupsChangeRequestInfo } from '../custom-set-value.control';
import { applyExpressionTarget } from '../apply-expression-target';
import { FormFieldModel } from '@researchdatabox/portal-ng-common';
/**
 * Options main bag for matching events against conditions
 */
export interface FormComponentEventMatchOptions {
  condition: string;
  conditionKind: ExpressionsConditionKindType;
  event: FormComponentEvent;
  expression: FormExpressionsConfigFrame;
}

export interface FormComponentEventJSONPointerMatchOptions extends FormComponentEventMatchOptions {
  conditionKind: typeof ExpressionsConditionKind.JSONPointer;
  querySource: FormComponentEventQuerySource;
}

export interface FormComponentEventJSONataMatchOptions extends FormComponentEventMatchOptions {
  conditionKind: typeof ExpressionsConditionKind.JSONata;
}

export interface FormComponentEventJSONataQueryMatchOptions extends FormComponentEventMatchOptions {
  conditionKind: typeof ExpressionsConditionKind.JSONataQuery;
  querySource: FormComponentEventQuerySource;
}

/**
 * Base class for form component event consumers.
 *
 * Subclasses decide which event stream to listen to; this base class owns the
 * shared mechanics for expression matching, compiled JSONata lookup, runtime
 * evaluation context, and target mutation.
 */
export abstract class FormComponentEventBaseConsumer extends FormComponentEventBaseProducerConsumer {
  private readonly relatedDataState = inject(RelatedDataStateService, { optional: true });
  private readonly work = new RelatedDataWorkScope();
  private bindingGeneration = 0;
  private destroyed = false;
  private readonly eventGenerations = new WeakMap<FormComponentEvent, number>();
  private static nextConsumerId = 0;
  /** Distinguishes this binding's expressions in event expression chains. */
  private readonly consumerId = FormComponentEventBaseConsumer.nextConsumerId++;

  /** Cache for the compiled items module */
  protected compiledItemsCache?: DynamicScriptResponse;

  /** The event type this consumer listens to - must be set by subclasses */
  protected abstract readonly consumedEventType: FormComponentEventTypeValue;

  constructor(eventBus: FormComponentEventBus) {
    super(eventBus);
  }

  /**
   * Connect the consumer to a component instance. Replaces any existing subscription.
   */
  bind(options: FormComponentEventBindingOptions): void {
    this.destroy();
    this.destroyed = false;
    try {
      this.setupEventConsumption(options, this.consumedEventType);
    } catch (error) {
      this.loggerService.error(
        `${this.constructor.name}: Error during setupEventConsumption for event type '${this.consumedEventType}'.`,
        { error, consumedEventType: this.consumedEventType, options }
      );
      return;
    }
  }

  /**
   * Tear down active subscriptions.
   */
  override destroy(): void {
    this.destroyed = true;
    ++this.bindingGeneration;
    this.work.cancel();
    super.destroy();
    this.model = undefined;
    this.compiledItemsCache = undefined;
  }

  /**
   * Get the compiled items module, caching the result for subsequent calls.
   */
  protected async getCompiledItems(): Promise<DynamicScriptResponse | undefined> {
    if (this.compiledItemsCache) {
      return this.compiledItemsCache;
    }
    if (!this.formComp) {
      this.loggerService.warn(`${this.constructor.name}: No form component available to get compiled items.`);
      return undefined;
    }
    try {
      // Use the record's current workflow-stage form (oid-aware) so expression keys match
      // the rendered form. Workflow-stage forms can differ structurally from the starting-step
      // form, which otherwise yields "Unknown key" errors when evaluating expressions.
      this.compiledItemsCache = await this.formComp.getRecordCompiledItems();
      return this.compiledItemsCache;
    } catch (error) {
      this.loggerService.error(`${this.constructor.name}: Error getting compiled items.`, error);
      return undefined;
    }
  }

  /**
   * Build the key for the compiled JSONata expression property.
   * The key format matches what TemplateFormConfigVisitor produces:
   * [...lineagePaths.formConfig, 'expressions', expressionIndex, 'config', <property name>]
   */
  protected buildExpressionPropertyKey(
    expression: FormExpressionsConfigFrame,
    propertyName: string
  ): (string | number)[] | undefined {
    if (!this.options?.definition?.lineagePaths?.formConfig) {
      this.loggerService.warn(
        `${this.constructor.name}: No lineage paths available for building expression's ${propertyName} key.`
      );
      return undefined;
    }
    const expressionIndex = this.expressions?.indexOf(expression);
    if (expressionIndex === undefined || expressionIndex < 0) {
      this.loggerService.warn(`${this.constructor.name}: Expression not found in expressions array.`, expression);
      return undefined;
    }
    return [...this.options.definition.lineagePaths.formConfig, 'expressions', expressionIndex, 'config', propertyName];
  }

  /**
   * Evaluate the JSONata expression template with the provided context.
   *
   * Ordinary expressions use the fallback value when evaluation is unavailable.
   * A tracked import condition must succeed before its update can be applied.
   *
   * @param expression - The expression config frame containing the template.
   * @param event - The event that triggered the evaluation.
   * @param propertyName - The property name in the expression config to evaluate (e.g., 'template', 'condition').
   * @param fallbackValue - Value returned when evaluation is unavailable or fails; defaults to the event value.
   * @returns The result of the evaluated expression.
   */
  protected async evaluateExpressionJSONata(
    expression: FormExpressionsConfigFrame,
    event: FormComponentEvent,
    propertyName: string,
    additionalData: object = {},
    fallbackValue: unknown = (event as { value?: unknown }).value,
    snapshot?: { formData: unknown }
  ): Promise<unknown> {
    const trackedCondition =
      propertyName === 'condition' &&
      event.type === FormComponentEventType.FIELD_VALUE_CHANGED &&
      !!event[recordImportApplications];
    const compiledItems = await this.getCompiledItems();
    const templateKey = compiledItems && this.buildExpressionPropertyKey(expression, propertyName);
    if (!compiledItems || !templateKey) {
      if (trackedCondition) throw new Error('Could not load the linked record import condition.');
      return snapshot ? undefined : fallbackValue;
    }

    try {
      const dataFieldId = event.fieldId || '';
      const normalizedFieldId = dataFieldId && !dataFieldId.startsWith('/') ? '/' + dataFieldId : dataFieldId;

      // Expressions are allowed to reshape their inputs. Clone everything we
      // expose to JSONata so a mutating expression cannot leak writes back
      // into Angular form state or event objects.
      const rawFormValue = snapshot ? snapshot.formData : this.rawFormData();
      const valueOriginal = normalizedFieldId ? this.getValueForEventField(rawFormValue, normalizedFieldId) : undefined;
      const value = this.cloneExpressionContextValue(valueOriginal, 'value');
      const eventClone = this.cloneExpressionContextValue(event, 'event');
      const formData = this.cloneExpressionContextValue(rawFormValue, 'formData');
      const requestParams = this.cloneExpressionContextValue(
        this.formComp?.requestParams?.() ?? (additionalData as { requestParams?: unknown }).requestParams ?? {},
        'requestParams'
      );
      const runtimeContext = this.cloneExpressionContextValue(
        { ...this.formComp?.getExpressionRuntimeContext?.(), requestParams },
        'runtimeContext'
      );

      // Build the context for JSONata evaluation
      // Include the event value and any additional data that may be useful
      const context = {
        ...additionalData,
        value: value,
        event: eventClone,
        // Include the current form data if available
        formData: formData,
        requestParams,
        runtimeContext,
      };

      return await compiledItems.evaluate(templateKey, context, { libraries: { jsonata: jsonataDecodeCompile } });
    } catch (error) {
      this.loggerService.error(`${this.constructor.name}: Error evaluating expression template.`, error);
      if (trackedCondition) throw error;
      return snapshot ? undefined : fallbackValue;
    }
  }

  private rawFormData(): unknown {
    const raw = this.formComp?.form?.getRawValue?.() ?? this.formComp?.form?.value ?? {};
    const saved = (this.formComp?.formDefMap?.formConfig as ProjectedViewRuleData | undefined)?.viewRuleData;
    return saved ? merge({}, saved, raw) : raw;
  }

  /**
   * Best-effort clone used to isolate JSONata evaluation from live Angular
   * state. If cloning fails, continue with the original reference because the
   * form should still behave, even if the expression loses mutation safety.
   */
  protected cloneExpressionContextValue<T>(value: T, label: string): T {
    if (value === undefined) {
      return value;
    }
    try {
      return structuredClone(value);
    } catch (error) {
      this.loggerService.warn(
        `${this.constructor.name}: Failed to clone ${label} for JSONata context. Falling back to the original value.`,
        error
      );
      return value;
    }
  }

  /**
   * Read an event field value without using the logging JSON pointer helper.
   * Some form events carry config-tree paths while the Angular form value is
   * flat, so a missing path is an expected condition rather than an error.
   */
  protected getValueForEventField(rawFormValue: unknown, normalizedFieldId: string): unknown {
    const directValue = this.getValueByJsonPointer(rawFormValue, normalizedFieldId);
    if (directValue !== undefined) {
      return directValue;
    }

    const lastSegment = normalizedFieldId.split('/').filter(Boolean).pop();
    if (
      lastSegment &&
      rawFormValue &&
      typeof rawFormValue === 'object' &&
      Object.prototype.hasOwnProperty.call(rawFormValue, lastSegment)
    ) {
      return (rawFormValue as Record<string, unknown>)[lastSegment];
    }

    return undefined;
  }

  protected getValueByJsonPointer(source: unknown, pointer: string): unknown {
    if (pointer === '') {
      return source;
    }
    if (!pointer.startsWith('/')) {
      return undefined;
    }

    let current = source;
    for (const rawSegment of pointer.split('/').slice(1)) {
      const segment = rawSegment.replace(/~1/g, '/').replace(/~0/g, '~');
      if (
        current === null ||
        current === undefined ||
        (typeof current !== 'object' && !Array.isArray(current)) ||
        !Object.prototype.hasOwnProperty.call(current, segment)
      ) {
        return undefined;
      }
      current = (current as Record<string, unknown>)[segment];
    }
    return current;
  }
  /**
   *
   * Checks if the event matches the JSON Pointer condition.
   *
   * @param opts
   * @returns
   */
  protected hasMatchedJSONPointerCondition(opts: FormComponentEventJSONPointerMatchOptions): boolean {
    if (
      opts.event.sourceId == FormComponentEventType.FORM_DEFINITION_READY &&
      opts.expression.config.runOnFormReady === false
    ) {
      return false;
    }
    const pointerCondition = this.getEventJSONPointerCondition(opts.condition);
    const targetEvent = pointerCondition.event;
    const hasMatchedTargetEvent = targetEvent === '*' || targetEvent === opts.event.type;
    // Scenarios where it will match if the `targetEvent` matches, that is '*' or the specific event type AND the `sourceId` matches:
    // 1. Scoped - the `pointerCondition.jsonPointer` will match the event.sourceId.
    // Do not require the target component's local query source to also contain that
    // pointer: cross-tree sync expressions intentionally listen to fields outside the
    // target component's subtree (e.g. People tab -> Permissions tab).
    const hasScopedMatch = pointerCondition.jsonPointer == opts.event.sourceId;
    // 2. Broadcast - the opts.event.sourceId is '*' indicating broadcast, and the condition's jsonPointer matches path of the `fieldId` of the event OR this is a form ready event and the expression is set to run on form ready
    const eventFieldId = opts.event.fieldId || '';
    const isRunOnFormReady =
      opts.event.sourceId == FormComponentEventType.FORM_DEFINITION_READY &&
      opts.expression.config.runOnFormReady !== false;
    // Precise JSON Pointer match: exact match OR path prefix followed by segment delimiter
    const jsonPointer = pointerCondition.jsonPointer;
    const hasPointerMatch =
      jsonPointer === '' || eventFieldId === jsonPointer || eventFieldId.startsWith(jsonPointer + '/');
    let hasBroadcastMatch = (opts.event.sourceId === '*' || isRunOnFormReady) && hasPointerMatch;

    return hasMatchedTargetEvent && (hasScopedMatch || hasBroadcastMatch);
  }
  /**
   * Sets up event consumption for the specified event type.
   *
   * Matching and consumption stay serial on purpose. Several expressions can
   * target the same control, and preserving declaration order avoids hidden
   * race conditions between async template evaluations.
   *
   * @param options
   * @param eventType
   */
  protected setupEventConsumption(options: FormComponentEventBindingOptions, eventType: FormComponentEventTypeValue) {
    this.options = options;

    const expressions: FormExpressionsConfigFrame[] | undefined = options.definition?.expressions;
    if (expressions === undefined || _isEmpty(expressions)) {
      const msg = `${this.constructor.name}: No expressions defined for component '${options.component?.formFieldConfigName()}'. Change events will not be consumed.`;
      this.logDebug(msg, options.definition);
      return;
    }
    this.expressions = expressions;

    // Model is optional for some components
    const model: FormFieldModel<unknown> | undefined = options.definition?.model ?? options.component?.model;
    if (!model || !model?.formControl) {
      this.logDebug(
        `${this.constructor.name}: No model or no form control found for component '${options.component?.formFieldConfigName()}'. Change events may or may not be properly consumed.`,
        options.definition
      );
    } else {
      this.model = model;
    }

    this.setupQuerySourceUpdateListener();

    const generation = this.bindingGeneration;
    const projected = options.definition?.compConfigJson as ProjectedRulePairs | undefined;
    const pairs = eventType === FormComponentEventType.FIELD_VALUE_CHANGED ? (projected?.generatedRulePairs ?? []) : [];
    const pairStarts = new Set(
      pairs.filter(index => Number.isInteger(index) && expressions[index] && expressions[index + 1])
    );
    const pairEnds = new Set([...pairStarts].map(index => index + 1));
    const legacy = expressions.filter((_rule, index) => !pairStarts.has(index) && !pairEnds.has(index));
    let latest = 0;

    const applyExpressions = async (event: FormComponentEvent) => {
      this.eventGenerations.set(event, generation);
      const release = this.work.begin(this.relatedDataState ?? this.formComp?.relatedDataState);
      try {
        const eligible =
          pairStarts.size > 0 &&
          (event.sourceId === '*' || event.sourceId === FormComponentEventType.FORM_DEFINITION_READY);
        const refresh = eligible ? ++latest : 0;
        const current = () => !this.destroyed && generation === this.bindingGeneration && event.isCurrent?.() !== false;
        const fresh = () => refresh === latest && current();
        // Ready publishes one initial value per control. Defer through that burst
        // and capture one raw snapshot for the most recent eligible event.
        const pairResults = eligible
          ? Promise.resolve().then(async () => {
              const matches = new Map<number, { expression: FormExpressionsConfigFrame; value: boolean }>();
              if (!fresh()) return matches;
              const snapshot = { formData: this.cloneExpressionContextValue(this.rawFormData(), 'formData') };
              for (const index of pairStarts) {
                if (!fresh()) break;
                const first = expressions[index];
                const second = expressions[index + 1];
                if ([first, second].some(rule => event.expressionChain?.includes(this.getExpressionChainId(rule))))
                  continue;
                const condition = await this.evaluateExpressionJSONata(
                  first,
                  event,
                  'condition',
                  {},
                  undefined,
                  snapshot
                );
                if (!fresh() || typeof condition !== 'boolean') continue;
                const expression = condition ? first : second;
                const value = await this.evaluateExpressionJSONata(
                  expression,
                  event,
                  'template',
                  {},
                  undefined,
                  snapshot
                );
                if (typeof value === 'boolean') matches.set(index, { expression, value });
              }
              return matches;
            })
          : undefined;
        // Keep the legacy condition pass and preserve authored write order.
        const matches = await this.getMatchedExpressions(
          event,
          legacy.filter(expr => !event.expressionChain?.includes(this.getExpressionChainId(expr)))
        );
        if (!pairStarts.size) {
          for (const expression of matches ?? []) {
            if (!current()) return;
            await this.consumeEvent(event, expression);
          }
          return;
        }
        for (const [index, expression] of expressions.entries()) {
          if (!current()) return;
          if (pairStarts.has(index) && pairResults) {
            const result = (await pairResults).get(index);
            if (result && fresh() && 'target' in result.expression.config && result.expression.config.target)
              await this.setTarget(result.value, result.expression.config.target, event, result.expression);
          } else if (matches?.includes(expression)) {
            await this.consumeEvent(event, expression);
          }
        }
      } finally {
        release?.();
      }
    };
    const sub = this.eventBus.select$(eventType).subscribe(async (event: FormComponentEvent) => {
      const application = applyExpressions(event);
      const imports =
        event.type === FormComponentEventType.FIELD_VALUE_CHANGED ? event[recordImportApplications] : undefined;
      if (imports) imports.pending.push(application);
      else await application;
    });
    this.subscriptions.set(eventType, sub);
  }
  /**
   * Returns all expressions that match the event based on their conditions.
   *
   * @param event
   * @param expressions
   * @returns
   */
  protected async getMatchedExpressions(
    event: FormComponentEvent,
    expressions: FormExpressionsConfigFrame[]
  ): Promise<FormExpressionsConfigFrame[] | null> {
    const matchedExpressions: FormExpressionsConfigFrame[] = [];
    for (const expr of expressions) {
      // Will match if condition is undefined
      if (expr.config.condition === undefined || expr.config.condition === null) {
        matchedExpressions.push(expr);
        continue;
      }
      // Will skip if the event is FORM_DEFINITION_READY and the expression is not set to run on form ready
      if (event.sourceId == FormComponentEventType.FORM_DEFINITION_READY && expr.config.runOnFormReady === false) {
        continue;
      }
      if (event.sourceId == FormComponentEventType.FORM_DEFINITION_READY && !this.componentDefQuerySource) {
        // Ensure the query source is available since this is the first event after form ready
        this.componentDefQuerySource = this.formComp?.getQuerySource();
      }

      const conditionKind = expr.config.conditionKind || ExpressionsConditionKind.JSONPointer;
      let hasMatchedCondition = false;

      if (conditionKind === ExpressionsConditionKind.JSONPointer) {
        const matchOpts: FormComponentEventJSONPointerMatchOptions = {
          condition: expr.config.condition || '',
          conditionKind: ExpressionsConditionKind.JSONPointer,
          querySource: this.getEventQuerySource(event)!,
          event: event,
          expression: expr,
        };
        hasMatchedCondition = this.hasMatchedJSONPointerCondition(matchOpts);
      } else if (conditionKind === ExpressionsConditionKind.JSONata) {
        const matchOpts: FormComponentEventJSONataMatchOptions = {
          condition: expr.config.condition || '',
          conditionKind: ExpressionsConditionKind.JSONata,
          event: event,
          expression: expr,
        };
        hasMatchedCondition = await this.hasMatchedJSONataCondition(matchOpts, expr);
      } else if (conditionKind === ExpressionsConditionKind.JSONataQuery) {
        const matchOpts: FormComponentEventJSONataQueryMatchOptions = {
          condition: expr.config.condition || '',
          conditionKind: ExpressionsConditionKind.JSONataQuery,
          querySource: this.getEventQuerySource(event)!,
          event: event,
          expression: expr,
        };
        // The querySource must be updated each time before evaluating the condition. The querySource is updated via subscription to the event bus, set up in `setupQuerySourceUpdateListener()` emitted via FormComponentEventType.FORM_DEFINITION_CHANGED.
        // The challenge is that this may or may not have happened at this point. There's another event that fires that root form listens and recalculates the query source, so at this point should mitigate this risk.

        hasMatchedCondition = await this.hasMatchedJSONataQueryCondition(matchOpts, expr);
      }

      if (hasMatchedCondition) {
        matchedExpressions.push(expr);
      }
    }
    return !_isEmpty(matchedExpressions) ? matchedExpressions : null;
  }

  protected async hasMatchedJSONataCondition(
    opts: FormComponentEventJSONataMatchOptions,
    expression: FormExpressionsConfigFrame
  ): Promise<boolean> {
    // JSONata will only match on broadcast events, not on scoped, or the form ready event is not set to run on form ready
    const isRunOnFormReady =
      opts.event.sourceId == FormComponentEventType.FORM_DEFINITION_READY && expression.config.runOnFormReady !== false;
    if (opts.event.sourceId !== '*' && !isRunOnFormReady) {
      return false;
    }
    const result = await this.evaluateExpressionJSONata(expression, opts.event, 'condition');
    return !!result;
  }

  protected async hasMatchedJSONataQueryCondition(
    opts: FormComponentEventJSONataQueryMatchOptions,
    expression: FormExpressionsConfigFrame
  ): Promise<boolean> {
    // JSONataQuery will only match on broadcast events, not on scoped
    const isRunOnFormReady =
      opts.event.sourceId == FormComponentEventType.FORM_DEFINITION_READY && expression.config.runOnFormReady !== false;
    if (opts.event.sourceId !== '*' && !isRunOnFormReady) {
      return false;
    }
    const result = await this.evaluateExpressionJSONata(expression, opts.event, 'condition', {
      querySource: opts.querySource?.querySource,
      runtimeContext: opts.querySource?.runtimeContext,
    });
    return !!result;
  }

  /**
   * Sets the expression target property to the value.
   *
   * Centralising target application here keeps specialised consumers, such as
   * the sync-source consumer, focused on their matching semantics rather than
   * re-implementing model/layout/component update rules.
   *
   * Supported targets:
   * - `model.value` → `this.model?.formControl.setValue`
   * - `model.disabled` → `this.model?.formControl.disabled`
   * - `layout.[prop]` → `this.options.definition.layout.componentDefinition.config.[prop]`
   * - `component.[prop]` → `this.options.definition.component.componentDefinition.config.[prop]`
   * - `field.visible` → a convenience target that sets both `component.visible` and `layout.visible`
   * - `field.disabled` → a convenience target that sets all of `component.disabled`, `layout.disabled`, and `model.disabled`
   * - `form.enabledValidationGroups` → create an event requesting the change to the form's enabledValidationGroups
   *
   * The types are defined by FormExpressionsBaseConfigFrame and the interfaces that extend it.
   *
   * @param targetValue The new value to set.
   * @param exprTarget The target property to update.
   * @param event The event associated with this change.
   * @param expression The expression associated with this change.
   * @protected
   */
  protected async setTarget(
    targetValue: unknown,
    exprTarget: string,
    event: FormComponentEvent,
    expression: FormExpressionsConfigFrame,
    options: ControlSetValueOptions = { emitEvent: false }
  ) {
    const generation = this.eventGenerations.get(event) ?? this.bindingGeneration;
    const isActive = () =>
      !this.destroyed &&
      generation === this.bindingGeneration &&
      event.isCurrent?.() !== false &&
      (event.type !== FormComponentEventType.FIELD_VALUE_CHANGED ||
        event[recordImportApplications]?.isCurrent?.() !== false);
    if (!isActive()) return;
    // Only publish validation-groups change events in response to scoped change
    // events, don't need to respond to the broadcast events. Only want to
    // respond to events targeted to a specific component.
    if (
      exprTarget === FormExpressionsTargetValidationGroups &&
      isTypeFormValidationGroupsChangeRequestInfo(targetValue) &&
      event.sourceId === '*'
    ) {
      return;
    }

    await applyExpressionTarget(
      exprTarget,
      targetValue,
      {
        model: this.model,
        component: this.options?.definition?.component,
        layout: this.options?.definition?.layout,
        displayComponent: this.options?.component,
      },
      {
        isActive,
        replaceImportedRows: options.replaceImportedRows,
        onlyImportedRows: options.onlyImportedRows,
        eventBus: this.eventBus,
        logger: this.loggerService,
        broadcastFormStatus: () => this.formComp?.broadcastFormStatus(),
        eventFieldId: event.fieldId,
        cause: {
          ...(event.isCurrent ? { isCurrent: isActive } : {}),
          ...(event.behaviourChain ? { behaviourChain: event.behaviourChain } : {}),
          expressionChain: [...(event.expressionChain ?? []), this.getExpressionChainId(expression)],
        },
      }
    );
  }

  protected getExpressionChainId(expression: FormExpressionsConfigFrame): string {
    return `${this.consumerId}:${this.expressions?.indexOf(expression) ?? -1}`;
  }

  /**
   *
   * @param event
   * @param expression
   */
  protected abstract consumeEvent(event: FormComponentEvent, expression: FormExpressionsConfigFrame): Promise<void>;
}
