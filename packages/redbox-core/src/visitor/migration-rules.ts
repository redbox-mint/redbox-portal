import { isEmpty } from 'lodash';
import {
  checkActionOptions,
  checkContributorPath,
  checkSourceRead,
  contributorControl,
  checkChangeSource,
  accountPublishers,
  selectorOid,
  synthesisePipelines,
} from './migration-pipelines';
import { reusableFormDefinitions } from '../config/reusableFormDefinitions.config';
import {
  FORM_VALIDATOR_EMAIL_REGEXP,
  FormOverride,
  formValidatorsSharedDefinitions,
} from '@researchdatabox/sails-ng-common';
import { LegacyField, LegacyFormGraph, MigrationOverrides, migrationReport } from './migration-contracts';
import { access, checked, includes, interpolate, jsLength, translate, truth } from './lodash-to-jsonata';

type Config = Record<string, any>;
const modeData = '$exists(runtimeContext.record.metadata) ? runtimeContext.record.metadata : formData';
const oidGate = /^<%[-=]\s*_\.isEmpty\(\s*relatedRecordId\s*\)\s*%>$/;
const primary = (f: LegacyField) => f.bindings.find(b => !b.companion);
const definition = (f: LegacyField) => f.raw.definition ?? {};
function ancestors(graph: LegacyFormGraph, field: LegacyField) {
  const result = [field];
  let path = field.path;
  while (path.includes('/definition/fields/')) {
    path = path.slice(0, path.lastIndexOf('/definition/fields/'));
    result.unshift(graph.fields.get(path)!);
  }
  return result;
}

export function legacyRoles(field?: Config): string[] {
  const outer = field?.roles;
  if (
    outer !== undefined &&
    (!Array.isArray(outer) || !outer.length || outer.some(r => typeof r !== 'string' || !r.trim()))
  )
    throw Error('Unsupported outer roles, expected a non-empty string array for ' + field?.definition?.name);
  return outer ?? [];
}

function hasClass(field: LegacyField, ...classes: string[]) {
  return classes.includes(field.raw.class) || (!!field.effectiveClass && classes.includes(field.effectiveClass));
}

function checkLoadValue(driver: LegacyField) {
  const { controlType, options } = definition(driver);
  if (
    hasClass(driver, 'SelectionField') &&
    (controlType === 'checkbox' ||
      (controlType === 'radio' && (!Array.isArray(options) || options.some(o => typeof o?.value !== 'string'))))
  )
    throw Error('SelectionField normalises empty checkbox arrays and non-string radio values on load');
  if (hasClass(driver, 'DateTime')) throw Error('DateTime publishes a Date object instead of the stored string');
  const { value, defaultValue } = definition(driver);
  const toggle = hasClass(driver, 'Toggle');
  if (!isEmpty(value) || (toggle ? !!value : typeof value === 'number' || typeof value === 'boolean'))
    throw Error('Static value differs from missing record data on load');
  if (!toggle && !isEmpty(defaultValue))
    throw Error('Blank values publish the default on load but remain blank on change');
}

function eligibilityFor(graph: LegacyFormGraph, field: LegacyField, targetModes = field.modes) {
  const roleGroups = ancestors(graph, field)
    .map(a => legacyRoles(a.raw))
    .filter(r => r.length);
  return { targetModes, ...(roleGroups.length && { roleGroups }) };
}

export function synthesiseRules(
  graph: LegacyFormGraph,
  components: Map<string, Config>,
  form: Config,
  overrides: MigrationOverrides,
  reusable: FormOverride
) {
  const redirected = new Set<LegacyField>();
  function block(field: LegacyField, reason: string) {
    graph.validationGaps.add(field.path);
    const id = field.path + '/component';
    graph.outcomes.set(id, {
      status: 'unsupported',
      reason: [graph.outcomes.get(id)?.reason, reason].filter(Boolean).join('. '),
    });
  }
  // Compare final bindings, including expanded reusables, before any rule reads a path.
  for (const field of graph.fields.values()) {
    const item = components.get(field.path);
    const binding = primary(field);
    if (!binding || !item) continue;
    const validated = fieldValidators(field, item).length || !isEmpty(definition(field).activeValidators);
    const bound = item.model || item.component?.class === 'ReusableComponent';
    if (!validated && !(bound && (field.name || field.rowTemplate))) continue;
    const path = binding.dataModel;
    const chain = ancestors(graph, field);
    const parent = chain.at(-2);
    const prefix = chain.flatMap((row, i) => {
      if (!row.rowTemplate) return [];
      const collection = chain[i - 1];
      const group = definition(collection).groupName;
      return [
        ...(group && !(chain[i - 2]?.rowTemplate && group === chain[i - 2].name) ? [group] : []),
        collection.name,
        0,
      ];
    });
    const groupName = definition(field).groupName;
    // A row group is the row itself, including when its children reference it by name.
    const group = parent?.rowTemplate && parent.name === groupName ? undefined : groupName;
    const matches = (name?: string) => {
      const expected = field.rowTemplate ? prefix : [...prefix, ...[group, name].filter(Boolean)];
      return path.length === expected.length && expected.every((token, i) => path[i] === token);
    };
    if (!matches(field.name)) {
      redirected.add(field);
      if (validated || !matches(overrides.fields?.[field.path] ?? field.name)) field.unmatchedGroup = true;
    }
  }
  const rules = migrationReport(graph, { version: 1 }, true).rules.filter(r =>
    /\/fields\/\d+\/(definition\/(subscribe\/|publish\/|visibilityCriteria$|disabledExpression$)|component$)/.test(r.id)
  );
  const pipelines = synthesisePipelines(graph, components, form, rules, overrides, f => eligibilityFor(graph, f));
  // FieldBase.setVisibility changes only the target control. Repeatable overrides need separate handling.
  const validated = new Set<LegacyField>();
  for (const field of graph.fields.values()) {
    // Reusable contributors include email and ORCID validators.
    if (field.raw.class !== 'ContributorField' && !fieldValidators(field, components.get(field.path)).length) continue;
    validated.add(field);
  }

  const visibilityRules = new Map<LegacyField, typeof rules>();
  const guards = new Map<LegacyField, { predicate: string; dependencies: Set<LegacyField> }>();
  const staged = new Map<LegacyField, Config[]>();
  const gates = new Map<string, Config[]>();
  const unused = new Set(Object.keys(overrides.selectors ?? {}).map(p => 'selector:' + p));
  for (const [pointer, expressions] of Object.entries(overrides.expressions ?? {})) {
    for (const key of Object.keys(expressions)) if (key !== 'value') unused.add(key + ':' + pointer);
  }
  const loadPublishers = graph.edges.filter(
    edge =>
      edge.source === 'form' &&
      edge.event === 'onFormLoaded' &&
      edge.actions.length === 1 &&
      edge.actions[0]?.action === 'publishValueLoaded' &&
      !rules.some(
        r =>
          [edge.target.path, edge.target.path + '/definition'].some(
            p => r.id === p + '/subscribe/form/onFormLoaded/0'
          ) && graph.outcomes.get(r.id)?.status === 'unsupported'
      )
  );
  const publishingFields = new Set(loadPublishers.map(edge => edge.target));
  const visibilitySubscribers = new Set<LegacyField>();
  for (const field of graph.fields.values()) {
    const { path } = field,
      item = components.get(path),
      binding = primary(field),
      d = definition(field);
    if (!item || !binding) continue;
    const pointer = binding.pointer;
    const owned = rules.filter(r => r.id.startsWith(path + '/') && !r.id.startsWith(path + '/definition/fields/'));
    const edges = graph.edges.filter(
      e =>
        e.target === field &&
        !pipelines.replaced.has(e) &&
        (pipelines.visibility.has(e) || e.actions.some(a => ['setVisibility', 'updateVisibility'].includes(a?.action)))
    );
    const initial = d.visible;
    if (typeof initial === 'boolean' && item.component.config?.type !== 'hidden') {
      for (const part of [item.component, item.layout]) if (part) (part.config ??= {}).visible = initial;
    }
    if (field.repeatableDescendant || field.unmatchedGroup) continue;
    for (const kind of ['visibility', 'disabled'] as const) {
      const visible = kind === 'visibility';
      const relevant = owned.filter(r =>
        visible
          ? r.kind === 'visibilityCriteria' ||
            (r.kind === 'subscribe' && edges.some(e => r.id.includes('/subscribe/' + e.source + '/' + e.event + '/')))
          : r.kind === 'disabledExpression'
      );
      if (!relevant.length) continue;
      if (visible) visibilityRules.set(field, relevant);
      const override = overrides.expressions?.[pointer]?.[kind];
      const selector = overrides.selectors?.[pointer];
      const dependencies = new Set<LegacyField>();
      const source = (key: string, comparesValue = true, path: (string | number)[] = []) => {
        const property = path[0];
        const matches =
          key === 'this' ? [field] : graph.eventSources(key, field.modes.includes('edit') ? 'edit' : 'view');
        const source = matches[0],
          b = source && primary(source);
        const guardsValidation =
          validated.has(field) && edges.some(e => e.actions.some(a => a?.action === 'setVisibility'));
        if (visible && source && (hasClass(source, 'DateTime') || (guardsValidation && redirected.has(source)))) {
          const reason = hasClass(source, 'DateTime')
            ? 'DateTime publishes a Date object instead of the stored string'
            : 'Visibility driver metadata path changed';
          if (guardsValidation) block(field, reason);
          throw Error(reason);
        }
        if (source?.unmatchedGroup) throw Error('Unsupported standalone groupName');
        if (matches.length !== 1 || !b?.dataModel.length || source.repeatableDescendant)
          throw Error('Missing, ambiguous or row-scoped source');
        if (ancestors(graph, source).some(a => !a.modes.includes('view') || legacyRoles(a.raw).length))
          throw Error('Driver restricted by mode or roles in view');
        checkSourceRead(
          source,
          field,
          components.get(source.path)?.component,
          property !== undefined ? 'property read' : 'comparison',
          property
        );
        if (
          comparesValue &&
          definition(source).options?.some?.((o: Config) => typeof o.value === 'string' && o.value.startsWith('@'))
        )
          throw Error('Translated option values cannot be compared without resolving translation keys');
        if (
          visible &&
          publishingFields.has(source) &&
          edges.some(e => e.source === key && e.event === 'onValueLoaded')
        ) {
          try {
            checkLoadValue(source);
          } catch (error) {
            if (guardsValidation && hasClass(source, 'SelectionField')) block(field, String(error));
            throw error;
          }
        }
        dependencies.add(source);
        checkContributorPath(source, path);
        const index = typeof property === 'number' ? 1 : 0;
        const mapped = path.map((part, i) =>
          i === index && typeof part === 'string' ? contributorControl(source, part) : part
        );
        const value = access(access('$d', b.dataModel), mapped);
        // Existing records bypass create defaults. v4 publishes an unset Toggle as false.
        if (visible && hasClass(source, 'MarkdownTextArea') && !path.length)
          return `($text := ${value}; $exists($text) and $text != null ? $text : "")`;
        return visible && hasClass(source, 'Toggle') && !path.length
          ? `($toggle := ${value}; $exists($toggle) and $boolean($toggle))`
          : value;
      };
      const checkEmptyInitialValue = (key: string) => {
        const driver = key === 'this' ? field : graph.eventSources(key, 'edit')[0];
        const item = driver && components.get(driver.path);
        if (
          item?.component?.class === 'DropdownInputComponent' &&
          item.model?.config?.defaultValue == null &&
          item.component.config.options?.some((option: Config) => option.value === '')
        )
          throw Error('Dropdown without a default publishes undefined on load in v4 but selects an empty option in v5');
        if (
          driver &&
          publishingFields.has(driver) &&
          !hasClass(driver, 'MarkdownTextArea', 'Toggle') &&
          edges.some(e => e.source === key && e.event === 'onValueLoaded')
        )
          throw Error('Empty text is undefined on load but an empty string on change');
      };
      const resolve = ([key, ...rest]: string[]) => {
        if (!visible && ['user', 'oid'].includes(key)) return access('runtimeContext', [key, ...rest]);
        throw Error('Unsupported disabledExpression root member ' + key);
      };
      function checkLabel(label: string) {
        for (const dep of dependencies) {
          if (definition(dep).options?.some?.((o: any) => o.label === label && o.value !== label))
            graph.warnings.set(path + '/label', 'Criteria compare an option label. Check the stored value.');
        }
      }
      function criterion(c: any, key: string) {
        const value = key === 'form' ? '$d' : source(key, c != null);
        if (c == null || c === '') checkEmptyInitialValue(key);
        if (typeof c === 'string') checkLabel(c);
        if (c === undefined) return `($not($exists(${value})) or ${value} = null)`;
        if (c === null || ['string', 'number', 'boolean'].includes(typeof c))
          return `($exists(${value}) and ${value} = ${JSON.stringify(c)})`;
        if (!Array.isArray(d.visibilityCriteria) && c?.type !== 'function') throw Error('Expected function criteria');
        if (c?.action !== 'utilityService.runTemplate' || c.passCriteria !== true || typeof c.template !== 'string')
          throw Error('Unsupported visibility function or passCriteria signature');
        checkActionOptions(c, true);
        if (c.json === true) throw Error('runTemplate json: true is unsupported');
        const result = translate(
          c.template,
          ([root, ...keys], emptySafe) => {
            if (!emptySafe) checkEmptyInitialValue(key);
            if (root !== 'data') throw Error('Unsupported template argument');
            if (key !== 'form') return keys.length ? source(key, true, keys) : value;
            if (keys.length !== 1 || keys[0] !== 'oid') throw Error('form.onFormLoaded supplies only data.oid');
            return 'runtimeContext.oid';
          },
          checkLabel
        );
        return `(${interpolate(result)} = "true")`;
      }
      function visibility() {
        for (const edge of edges) edge.actions.forEach(a => checkActionOptions(a));
        if (owned.filter(r => r.kind === 'visibilityCriteria').length > 1)
          throw Error('Conflicting visibility criteria');
        if (edges.length === 1 && pipelines.visibility.has(edges[0])) {
          source(edges[0].source);
          return pipelines.visibility.get(edges[0])!;
        }
        if (!edges.length || edges.some(e => e.actions.length !== 1))
          throw Error('Missing subscription or ordered action pipeline');
        const keys = [...new Set(edges.map(e => e.source))];
        const loadOnly = edges.every(e => ['onFormLoaded', 'onValueLoaded'].includes(e.event));
        if (keys.length > 1 && !loadOnly) throw Error('Multi-source visibility waits for every source to emit');
        for (const e of edges) {
          if (e.source === 'form' && e.event === 'onValueChange')
            throw Error('form.onValueChange fires on every form edit');
          if (e.source === 'form' && e.event !== 'onFormLoaded') throw Error('Unsupported form event');
          const driver = e.source === 'this' ? field : graph.eventSources(e.source, 'edit')[0];
          if (driver?.raw.class === 'RecordMetadataRetriever')
            throw Error('Emitted metadata requires a population pipeline');
          if (driver && e.event !== 'onValueLoaded') checkChangeSource(driver, e.event, true);
          if (driver && definition(driver).publish?.[e.event]?.fields) throw Error('Transformed publish payload');
          if (driver?.shape === 'array' && !e.actions[0].dataAsArray)
            throw Error('Per-element visibility needs row handling');
        }
        const action = edges[0].actions[0];
        if (action.action === 'updateVisibility') {
          if (edges.length !== 1 || action.targetProperty !== 'visible' || typeof action.fieldValue !== 'string')
            throw Error('Expected updateVisibility targeting visible with a string fieldValue');
          if (edges[0].source !== action.field) throw Error('updateVisibility source differs from action.field');
          if (loadOnly) throw Error('Load-only updateVisibility does not react to edits');
          if (action.fieldValue === '') checkEmptyInitialValue(action.field);
          return includes(source(action.field), JSON.stringify(action.fieldValue));
        }
        if (edges.some(e => e.actions[0].action !== 'setVisibility')) throw Error('Mixed visibility actions');
        if (edges.some(e => e.actions[0].returnData === true))
          throw Error('setVisibility with returnData also assigns a value');
        if (loadOnly && keys.includes('form')) {
          const criteria = d.visibilityCriteria;
          criterion(Array.isArray(criteria) ? criteria.find(c => c.fieldName === 'form') : criteria, 'form');
        }
        if (loadOnly) throw Error('Load-only setVisibility does not react to edits');
        const criteria = d.visibilityCriteria;
        if (Array.isArray(criteria)) {
          if (
            !keys.length ||
            criteria.length !== keys.length ||
            !keys.every(k => criteria.some(c => c.fieldName === k))
          )
            throw Error('Incomplete multi-source criteria');
          return criteria.map(c => criterion(c, c.fieldName)).join(' and ');
        }
        if (keys.length !== 1) throw Error('Conflicting visibility sources');
        return criterion(criteria, keys[0]);
      }
      try {
        if (visible && /Repeatable/.test([field.raw.class, field.raw.compClass].join(' ')))
          throw Error('Repeatable visibility changes child validators through component-specific hooks');
        if (field.bindings.filter(b => !b.companion).length !== 1) throw Error('Multiple component bindings');
        if (!visible && !override && typeof d.disabledExpression !== 'string')
          throw Error('Expected a disabled expression string');
        if (!visible && relevant.length > 1 && !override) throw Error('Conflicting disabled expressions');
        if (!visible && d.required)
          graph.warnings.set(
            path + '/disabled',
            'Disabled required field skips Angular validation but may still block server validation.'
          );
        if (!visible && !override && oidGate.test(d.disabledExpression)) {
          const candidates = [...graph.fields.values()].filter(f =>
            selector ? primary(f)?.pointer === selector : f.raw.class === 'RelatedObjectSelector'
          );
          if (candidates.length !== 1)
            throw Error('Expected one selector. Set selectors[targetPointer] to a selector pointer.');
          const driver = candidates[0],
            b = primary(driver);
          if (
            !b?.dataModel.length ||
            driver.unmatchedGroup ||
            driver.repeatableDescendant ||
            driver.modes.length !== 2 ||
            !field.modes.includes('edit') ||
            ancestors(graph, driver).some(a => legacyRoles(a.raw).length)
          )
            throw Error('Selector or target restricted by mode, role or repeatable scope');
          let properties = gates.get(b.pointer);
          if (!properties) {
            properties = [];
            const template = checked(`${selectorOid(access('formData', b.dataModel))} = ""`);
            (form.behaviours ??= []).push({
              name: 'disable-until-selector-' + gates.size,
              conditionKind: 'jsonpointer',
              condition: b.pointer + '::field.value.changed',
              processors: [{ type: 'jsonataTransform', config: { template, hasTemplate: true } }],
              actions: [{ type: 'setUIProperties', config: { properties } }],
            });
            gates.set(b.pointer, properties);
          }
          // Disabled state only applies in edit mode. View transforms can remove the target.
          properties.push({ fieldPath: pointer, target: 'field.disabled', ...eligibilityFor(graph, field, ['edit']) });
        } else {
          const condition = override ?? (visible ? visibility() : translate(d.disabledExpression, resolve));
          const predicate = visible || override ? truth(condition) : `(${interpolate(condition)} = "true")`;
          const template = checked(`($d := ${visible ? modeData : 'formData'}; ${predicate})`);

          const triggers = [...dependencies].map(f => primary(f)!.pointer + '::field.value.changed');
          if (!triggers.length) triggers.push('::field.value.changed');
          const hasLoadEvent = edges.some(
            e =>
              e.event === 'onFormLoaded' ||
              (e.event === 'onValueLoaded' && publishingFields.has(graph.eventSources(e.source, 'edit')[0]))
          );
          const ready = !visible || !!override || hasLoadEvent;
          // updateVisibility assigns visible directly, without touching validators.
          if (
            visible &&
            edges[0]?.actions[0]?.action !== 'updateVisibility' &&
            !edges[0]?.actions.some(a => a?.targetProperty === 'visible')
          ) {
            // v4 clears validators only on a visible-to-hidden transition.
            // A save snapshot cannot tell whether that transition ever ran.
            const changeOnly = edges.length > 0 && !hasLoadEvent;
            if (validated.has(field) && (changeOnly || (initial !== undefined && initial !== true))) {
              const drivers = [...new Set(edges.map(edge => edge.source))].join(', ');
              const reason = changeOnly ? 'Change-only' : 'Initially hidden or dynamic';

              if (override) throw Error('Cannot override session-dependent visibility on ' + pointer);
              for (const rule of relevant)
                graph.outcomes.set(rule.id, {
                  status: 'unsupported',
                  reason: `${reason} setVisibility on ${pointer} driven by ${drivers} depends on session state for validators on ${pointer}`,
                });
              continue;
            }
            // Expression overrides authorise UI changes only.
            if (!override) guards.set(field, { predicate, dependencies });
          }
          const list: Config[] = [];
          if (visible && guards.has(field)) staged.set(field, list);
          for (const condition of triggers) {
            list.push({
              name: kind + '-' + ((item.expressions?.length ?? 0) + list.length),
              config: {
                conditionKind: 'jsonpointer',
                condition,
                runOnFormReady: ready,
                runInViewMode: visible && ready,
                target: 'field.' + (visible ? 'visible' : 'disabled'),
                template,
                hasTemplate: true,
              },
            });
          }
          if (!visible || !guards.has(field)) (item.expressions ??= []).push(...list);
        }
        if (override) unused.delete(kind + ':' + pointer);
        if (!visible && selector && !override && oidGate.test(d.disabledExpression))
          unused.delete('selector:' + pointer);
        if (visible) {
          visibilitySubscribers.add(field);
          for (const edge of edges) {
            const value = pipelines.pendingValues.get(edge);
            if (value) (staged.get(field) ?? (item.expressions ??= [])).push(value);
          }
        }
        for (const r of relevant)
          graph.outcomes.set(r.id, {
            status: override || (!visible && selector) ? 'overridden' : 'converted',
            reason: 'Generated field.' + (visible ? 'visible' : 'disabled'),
          });
      } catch (err) {
        if (override || (!visible && selector)) throw err;
        for (const r of relevant)
          graph.outcomes.set(r.id, {
            status: 'unsupported',
            reason: err instanceof Error ? err.message : 'Invalid expression',
          });
      }
    }
  }
  // FieldBase replaces the target validators on each event. Only hoist when both events agree.
  const carried = new Set<LegacyField>();
  for (const [target, driver] of pipelines.requiredPairs) {
    const item = components.get(target.path)!;
    const source = primary(driver)!;
    const subscriptions = rules.filter(r =>
      [target.path, target.path + '/definition'].some(prefix => r.id.startsWith(prefix + '/subscribe/'))
    );
    try {
      if (redirected.has(target) || redirected.has(driver)) throw Error('Conditional required metadata path changed');
      if (hasClass(target, 'DateTime')) throw Error('Conditional required DateTime needs v4 Moment parsing');
      checkLoadValue(driver);
      if (
        !publishingFields.has(driver) ||
        graph.edges.some(e => e.target === driver && !loadPublishers.includes(e)) ||
        !components.get(driver.path)?.model ||
        [target, driver].some(f => graph.outcomes.get(f.path + '/component')?.status === 'unsupported') ||
        !isEmpty(definition(target).activeValidators) ||
        fieldValidators(target, item).some(v => v.class !== 'required')
      )
        throw Error('Conditional required needs a reliable load publisher and no other validators');
      const predicate = truth(access('$d', source.dataModel));
      const pending: Config[] = [];
      const required = { model: { config: { validators: [{ class: 'required' }] } } };
      if (!gateValidators(target, required, predicate, pending, graph, eligibilityFor(graph, target)))
        throw Error('Cannot safely gate required validator');
      const action = graph.edges.find(e => e.target === target)!.actions[0].action;
      if (action === 'setRequiredAndClearValueOnFalse') {
        const current = access('formData', primary(target)!.dataModel);
        (item.expressions ??= []).push({
          name: 'clear-' + item.name,
          config: {
            conditionKind: 'jsonpointer',
            condition: source.pointer + '::field.value.changed',
            runOnFormReady: true,
            target: 'model.value',
            hasTemplate: true,
            template: checked(`($d := formData; ${predicate} ? ${current} : null)`),
          },
        });
      }
      (item.model.config ??= {}).validators = [];
      (form.validators ??= []).push(...pending);
      carried.add(target);
      for (const r of subscriptions)
        graph.outcomes.set(r.id, { status: 'converted', reason: 'Required on load and change' });
    } catch (err) {
      for (const r of subscriptions) graph.outcomes.set(r.id, { status: 'unsupported', reason: String(err) });
    }
  }
  // publishValueLoaded emits onValueLoaded to every subscriber. Account for the
  // publisher only when all consumers were migrated and run at form ready.
  for (const edge of loadPublishers) {
    const recipients = graph.outgoing(edge.target, 'edit').filter(e => e.event === 'onValueLoaded');
    if (
      !recipients.length ||
      recipients.some(
        e =>
          !carried.has(e.target) &&
          (!visibilitySubscribers.has(e.target) || e.actions.length !== 1 || e.actions[0]?.action !== 'setVisibility')
      )
    )
      continue;
    for (const r of rules) {
      if ([edge.target.path, edge.target.path + '/definition'].some(p => r.id === p + '/subscribe/form/onFormLoaded/0'))
        graph.outcomes.set(r.id, {
          status: 'converted',
          reason: 'Downstream expressions run on form ready',
        });
    }
  }
  if (unused.size) throw Error('Unused migration overrides: ' + [...unused].join(', '));

  // Restricted contributors still need role filtering if their visibility guard is rejected.
  const staticChecks = new Map<LegacyField, () => void>();
  const hoists = new Map<LegacyField, { configs: Config[]; validators: Config[] }>();
  // A publisher with an unconverted sibling subscriber still provides a reliable value.
  function unsupported(field: LegacyField) {
    return (
      graph.outcomes.get(field.path + '/component')?.status === 'unsupported' ||
      rules.some(
        r =>
          r.id.startsWith(field.path + '/') &&
          !r.id.startsWith(field.path + '/definition/fields/') &&
          r.kind !== 'publish' &&
          !(r.id.endsWith('/subscribe/form/onFormLoaded/0') && publishingFields.has(field)) &&
          !['converted', 'overridden'].includes(graph.outcomes.get(r.id)?.status ?? '')
      )
    );
  }
  function rejectGuard(field: LegacyField, reason: string) {
    staged.delete(field);
    for (const driver of guards.get(field)?.dependencies ?? []) {
      if (!graph.outgoing(driver, 'edit').some(e => e.target === field && e.event === 'onValueLoaded')) continue;
      for (const prefix of [driver.path, driver.path + '/definition']) {
        const id = prefix + '/subscribe/form/onFormLoaded/0';
        if (graph.outcomes.get(id)?.status === 'converted' && publishingFields.has(driver))
          graph.outcomes.set(id, { status: 'unsupported', reason: 'Rejected downstream visibility guard' });
      }
    }
    for (const r of visibilityRules.get(field) ?? []) graph.outcomes.set(r.id, { status: 'unsupported', reason });
  }
  // Preserve the complete static set unless every rule and every validator
  // on this field can be migrated. Never partially hoist a validator group.
  for (const f of graph.fields.values()) {
    const item = components.get(f.path),
      binding = primary(f),
      d = definition(f);
    if (!item || !binding || carried.has(f)) continue;
    const guard = guards.get(f)?.predicate;
    const eligibility = eligibilityFor(graph, f);
    const contributor = f.raw.class === 'ContributorField';
    const restricted = eligibility.roleGroups?.length || !f.modes.includes('edit');
    const issues: string[] = [];
    let conditionalChecks = false;
    if (contributor || f.raw.class === 'RepeatableContributor') {
      if (d.showRole) issues.push('Contributor project role selector (showRole) requires manual migration');
      for (const names of Object.values(d.activeValidators ?? {})) {
        if (!Array.isArray(names)) continue;
        for (const name of names)
          if (!formValidatorsSharedDefinitions.some(v => v.class === name))
            throw Error('Unknown contributor validator ' + name);
      }
      if (!contributor && d.activeValidators) {
        graph.validationGaps.add(f.path);
        issues.push('RepeatableContributor activeValidators must be configured on the contributor row');
      }
    }
    const targets: { field: LegacyField; config: Config; item: Config }[] = [];
    const expandContributor =
      contributor &&
      item.component.class === 'ReusableComponent' &&
      (guard || restricted || fieldValidators(f, item).length || d.activeValidators);
    if (expandContributor) {
      const [group] = reusable.applyOverridesReusable(JSON.parse(JSON.stringify([item])), reusableFormDefinitions);
      Object.assign(item, group, { constraints: item.constraints });
      if (item.model) {
        const model = (item.model.config ??= {});
        model.validators = fieldValidators(f, item);
        targets.push({ field: f, item, config: model });
      }
      const config = item.component.config;
      config.componentDefinitions = reusable.applyOverridesReusable(
        config.componentDefinitions,
        reusableFormDefinitions
      );
      const remaining = new Set(Object.keys(d.activeValidators ?? {}));
      for (const child of config.componentDefinitions) {
        if (!child.model) continue;
        const model = (child.model.config ??= {});
        const key = child.name === 'name' ? 'text_full_name' : child.name;
        const configured = d.activeValidators?.[key];
        // Reusable controls include email and ORCID checks even when absent in v4.
        model.validators = d.required && key === 'email' ? [{ class: 'email' }] : [];
        const custom = d.required || configured === null ? configured : undefined;
        if (custom === null || (Array.isArray(custom) && custom.every(name => typeof name === 'string'))) {
          remaining.delete(key);
          model.validators = (custom ?? []).map((name: string) => ({ class: name }));
        } else if (
          d.required &&
          !model.validators?.some((v: Config) => v.class === 'required') &&
          ['name', 'family_name', 'given_name', 'email'].includes(child.name)
        )
          (model.validators ??= []).push({ class: 'required' });
        const dataModel = [...binding.dataModel, child.name];
        const childField = { ...f, raw: {}, bindings: [{ ...binding, dataModel }] };
        if (!d.required && Array.isArray(configured)) {
          const pending: Config[] = [];
          const validators = configured.map(name => ({ class: name }));
          if (
            gateValidators(
              childField,
              { name: child.name, model: { config: { validators } } },
              'true',
              pending,
              graph,
              eligibility,
              true
            )
          ) {
            remaining.delete(key);
            model.validators = [];
            if (pending.length) {
              conditionalChecks = true;
              (form.validators ??= []).push(...pending);
            }
          }
        }
        targets.push({ field: childField, item: child, config: model });
      }
      if ((d.splitNames || d.freeText) && conditionalChecks) {
        graph.validationGaps.add(f.path);
        issues.push(
          d.splitNames
            ? 'Typing and clearing a split name keeps validation active for the v4 session. Migrated checks use the saved name.'
            : 'Free-text contributor validation depends on the name loaded at session start.'
        );
      }
      if (remaining.size) {
        graph.validationGaps.add(f.path);
        issues.push(
          'Contributor activeValidators require conditional validation or missing controls: ' +
            [...remaining].join(', ')
        );
      }
    } else if (f.raw.class === 'ContributorField' && item.component.class === 'ReusableComponent') {
      graph.warnings.set(
        f.path + '/validators',
        'Reusable contributor adds email and ORCID validation absent in v4. Review these stronger checks.'
      );
      item.component.config.componentDefinitions[0].constraints = item.constraints;
    } else if (item.model) {
      const config = (item.model.config ??= {});
      config.validators = fieldValidators(f, item);
      targets.push({ field: f, item, config });
    }
    if (item.model?.config?.validators?.some((v: Config) => (v.class ?? v) === 'required')) {
      const reason = unsupportedRequired(f);
      const extra = reason ? undefined : requiredValueCheck(f);
      if (reason) {
        issues.push(reason);
        graph.validationGaps.add(f.path);
      } else if (extra && !restricted) {
        // Keep the native required marker. Only test additional v4 empty values here.
        staticChecks.set(f, () =>
          item.model.config.validators.push({
            class: 'jsonata-expression',
            config: {
              rawFormValue: true,
              description: 'Legacy required value',
              expression: checked(`($v := $; ${extra})`),
            },
          })
        );
      }
    }
    if (targets.length && (expandContributor || (!contributor && isEmpty(d.activeValidators)))) carried.add(f);
    if (issues.length)
      graph.outcomes.set(f.path + '/component', {
        status: 'unsupported',
        reason: [graph.outcomes.get(f.path + '/component')?.reason, ...issues].filter(Boolean).join('. '),
      });
    // Even when visibility fails, objectRequired must reject empty vocabulary objects and scalars.
    if (
      restricted ||
      (f.raw.class === 'VocabField' &&
        targets.some(t => t.config.validators.some((v: Config) => (v.class ?? v) === 'required')))
    )
      staticChecks.set(f, () => {
        const checks: Config[] = [];
        if (targets.every(t => gateValidators(t.field, t.item, 'true', checks, graph, eligibility))) {
          for (const t of targets) t.config.validators = [];
          if (checks.length) (form.validators ??= []).push(...checks);
        } else {
          graph.validationGaps.add(f.path);
          graph.outcomes.set(f.path + '/component', {
            status: 'unsupported',
            reason: [
              ...issues,
              restricted
                ? 'Restricted field validation requires manual migration'
                : 'Vocabulary validation requires manual migration',
            ].join('. '),
          });
        }
      });
    if (!guard || (!conditionalChecks && !targets.some(t => t.config.validators?.length))) continue;
    const custom = f.raw.class === 'ContributorField' && (d.splitNames || d.activeValidators != null);
    const pending: Config[] = [];
    if (
      !unsupported(f) &&
      !custom &&
      targets.every(t => gateValidators(t.field, t.item, guard, pending, graph, eligibility))
    ) {
      hoists.set(f, { configs: targets.map(t => t.config), validators: pending });
    } else {
      rejectGuard(
        f,
        custom
          ? 'Contributor splitNames or activeValidators requires manual validation'
          : 'Cannot safely gate validators for this field'
      );
    }
  }

  // A later driver can itself fail gating. Propagate failures before clearing any static validators.
  let removed: boolean;
  do {
    removed = false;
    for (const field of hoists.keys()) {
      if (![...guards.get(field)!.dependencies].some(unsupported)) continue;
      rejectGuard(field, 'Unsupported visibility driver');
      hoists.delete(field);
      removed = true;
    }
  } while (removed);
  accountPublishers(graph, rules);
  for (const [field, apply] of staticChecks) if (!hoists.has(field)) apply();
  for (const [field, expressions] of staged) (components.get(field.path)!.expressions ??= []).push(...expressions);

  for (const [field, { configs, validators }] of hoists) {
    for (const config of configs) config.validators = [];
    if (validators.length) {
      (form.validators ??= []).push(...validators);
      graph.warnings.set(
        field.path + '/validators',
        'Form-level validation replaces field validators. Required labels lose their automatic asterisk.'
      );
    }
  }
  // Account for source fields that traversal skipped, including descendants of omitted containers.
  for (const field of graph.fields.values()) {
    const d = definition(field);
    // mergeFieldsSync fills populated groups directly, skipping child access filters.
    const chain = ancestors(graph, field);
    const group = chain.findIndex(a => a.name && a !== field && Array.isArray(definition(a).fields));
    if (
      group >= 0 &&
      (validated.has(field) || pipelines.requiredPairs.has(field)) &&
      chain.slice(group + 1).some(a => legacyRoles(a.raw).length)
    )
      block(field, 'Populated v4 groups bypass child role filters during validation');
    if (carried.has(field) || (!fieldValidators(field, undefined).length && isEmpty(d.activeValidators))) continue;
    block(field, 'Missing validation for ' + (field.name ?? field.raw.class));
  }
}

function fieldValidators(f: LegacyField, item: Config | undefined) {
  const d = definition(f),
    config = item?.model?.config;
  const validators: Config[] = [...(config?.validators ?? [])];
  for (const name of ['required', 'minLength', 'maxLength', 'pattern', 'email']) {
    if (name === 'required' && (f.textCollection === 'optional' || f.raw.class === 'RelatedObjectSelector')) continue;
    const value = ['required', 'email'].includes(name) ? !!d[name] : d[name];
    if (value != null && value !== false && !validators.some(v => v.class === name))
      validators.push({ class: name, config: { [name]: value } });
  }
  if (d.validators != null) validators.push(...(Array.isArray(d.validators) ? d.validators : [d.validators]));
  for (const validator of validators) {
    if (validator?.class !== 'pattern') continue;
    const pattern = validator.config?.pattern;
    if (Object.prototype.toString.call(pattern) === '[object RegExp]')
      throw Error('Unsupported RegExp pattern on ' + f.name + ': v5 forces anchors and discards flags');
    if (typeof pattern === 'string') validator.config.description ??= pattern;
  }
  return validators;
}

export function requiredTextRows(value: '$' | '$v') {
  return `$not($exists(${value})) or ${value} = null or ${value} = "" or ($type(${value}) = "array" and $count($filter(${value}, function($row, $i) {(
              $v := $type($row) = "array" ? $row[$i] : $row;
              $type($row) = "array" ? ($not($exists($v)) or $v = null or $v = "" or $v = false or $v = 0 or ($type($v) = "array" and $count($v) = 0)) : ($v = false or $v = 0)
            )})) = 0)`;
}

function unsupportedRequired(f: LegacyField): string | undefined {
  const d = definition(f);
  if (hasClass(f, 'DateTime')) return 'Required DateTime needs v4 Moment parsing';
  if (hasClass(f, 'Toggle')) return 'Required Toggle loads stored false as an empty control in v4';
  if (!hasClass(f, 'SelectionField')) return;
  if (d.controlType === 'radio' && Array.isArray(d.options)) {
    const types = new Set(d.options.map((o: Config) => (o?.value === null ? 'null' : typeof o?.value)));
    if ([...types].some(type => type !== 'string'))
      return 'Unsupported required radio option types: ' + [...types].join(', ');
  }
  if (
    d.controlType === 'checkbox' &&
    (d.selectFor ||
      d.storeValueAndLabel ||
      !Array.isArray(d.options) ||
      !d.options.every((o: Config) => typeof o?.value === 'string' && o.value && !o.value.startsWith('@')))
  )
    return 'Unsupported required checkbox options';
}

function requiredValueCheck(f: LegacyField): string | undefined {
  const d = definition(f);
  if (hasClass(f, 'SelectionField') && d.controlType === 'checkbox') {
    const values = JSON.stringify(d.options.map((o: Config) => o.value));
    return `$not($exists($v)) or $v = null or $v = "" or ($type($v) = "array" and ($count($v) = 0 or $count($filter($v,function($x){$x in ${values}})) > 0))`;
  }
  if (!f.rowTemplate && hasClass(f, 'TextField', 'TextArea', 'MarkdownTextArea', 'SelectionField', 'HiddenValue'))
    // FieldBase.getTranslated discards lodash-empty values before createFormModel.
    return '$not($type($v) in ["boolean","number"] or ($type($v) = "object" and $count($keys($v)) = 0))';
}

// Form validators evaluate the raw model, independently of UI event payloads.
// Hoisting removes the automatic required asterisk attached to field validators.
function gateValidators(
  f: LegacyField,
  item: Config,
  guard: string,
  pending: Config[],
  graph: LegacyFormGraph,
  eligibility: Config,
  whenNamed = false
) {
  const config = item?.model?.config,
    b = primary(f);
  const validators = config?.validators ?? [];
  for (const v of validators) {
    const name = v?.class ?? v;
    try {
      if (f.unmatchedGroup || !b?.dataModel.length || !config) throw Error();
      let test: string;
      if (name === 'required' && f.raw.class === 'VocabField')
        test = '$type($v) = "object" ? $count($keys($v)) > 0 : $size > 0';
      else if (name === 'required' && !v.config?.anyOfFields) {
        if (unsupportedRequired(f)) throw Error();
        const extra = requiredValueCheck(f);
        test = extra ? `$not($empty) and (${extra})` : '$not($empty)';
      } else if (
        name === 'jsonata-expression' &&
        f.textCollection === 'required' &&
        v.config?.expression === requiredTextRows('$')
      )
        test = requiredTextRows('$v');
      else if (['minLength', 'maxLength'].includes(name) && Number.isInteger(v.config?.[name]))
        test = `$empty or $not($type($v) in ["array","string"]) or $size ${name === 'minLength' ? '>=' : '<='} ${v.config[name]}`;
      else if (name === 'orcid') {
        // ISO 7064 MOD 11-2, matching the shared ORCID validator.
        test = String.raw`$empty or ($contains($string($v), /^(\d{4}-\d{4}-\d{4}-\d{3}[\dXx]|\d{15}[\dXx])$/) and
          ($digits := $replace($uppercase($string($v)), "-", "");
           $sumDigits := $reduce([0..14],function($total,$i){($total + $number($substring($digits,$i,1))) * 2},0);
           $substring("0123456789X",(12 - ($sumDigits % 11)) % 11,1) = $substring($digits,15)))`;
      } else if (name === 'pattern' || name === 'email') {
        const pattern = v.config?.pattern ?? (name === 'email' ? FORM_VALIDATOR_EMAIL_REGEXP : undefined);
        if (!(pattern instanceof RegExp) && typeof pattern !== 'string') throw Error();
        if (pattern instanceof RegExp && pattern.flags) throw Error();
        const raw = pattern instanceof RegExp ? pattern.source : new RegExp(pattern).source;
        const regex = (raw.startsWith('^') ? '' : '^') + raw + (raw.endsWith('$') ? '' : '$');
        test = `$empty or $contains($string($v), /${regex}/)`;
      } else throw Error();
      function validate(root: string, path: (string | number)[]): string {
        const row = path.indexOf(0);
        if (row !== -1)
          return `$count($filter(${access(root, path.slice(0, row))},function($row){$not(${validate('$row', path.slice(row + 1))})})) = 0`;
        let value = access(root, path);
        // The v5 reusable group calls the legacy text_full_name control "name".
        if (item?.name === 'name' && graph.fields.get(f.path)?.raw.class === 'ContributorField') {
          const legacy = access(root, [...path.slice(0, -1), 'text_full_name']);
          value = `($type(${value})="string" and ${value}!="" ? ${value} : ${legacy})`;
        }
        // Evaluate the name inside the row filter, so one named row cannot activate its siblings.
        let rowTest = test;
        if (whenNamed) {
          const parent = path.slice(0, -1);
          const contributor = definition(graph.fields.get(f.path)!);
          const keys = contributor.splitNames
            ? [
                'given_name',
                'family_name',
                ...(contributor.freeText && !contributor.forceLookupOnly ? [] : ['text_full_name']),
              ]
            : ['name', 'text_full_name'];
          const named = keys
            .map(key => {
              const part = access(root, [...parent, key]);
              return `($type(${part})="string" and ${part}!="")`;
            })
            .join(' or ');
          rowTest = `$not(${named}) or (${test})`;
        }
        return `($v := ${value}; $size := $type($v) = "array" ? $count($v) : $type($v) = "string" ? ${jsLength('$v')} : 0; $empty := $not($exists($v)) or $v = null or ($type($v) in ["array","string"] and $size = 0); ${rowTest})`;
      }

      if (!f.modes.includes('edit')) continue;
      const expression = checked(`($d := $; $not(${guard}) or ${validate('$d', b.dataModel)})`);
      pending.push({
        class: 'jsonata-expression',
        targetField: { dataModel: b.dataModel },
        config: {
          expression,
          rawFormValue: true,
          ...eligibility,
          description: name + (whenNamed ? ' when contributor has a name' : guard === 'true' ? '' : ' when visible'),
        },
      });
    } catch {
      graph.warnings.set(
        f.path + '/validator/' + validators.indexOf(v),
        'Unsupported visibility-coupled validator. Static validators retained.'
      );
      return false;
    }
  }
  return true;
}
