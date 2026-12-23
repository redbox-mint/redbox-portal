import {
  checkContributorPath,
  checkSourceRead,
  contributorControl,
  publishesChanges,
  selectorOid,
  synthesisePipelines,
} from './migration-pipelines';
import { reusableFormDefinitions } from '../config/reusableFormDefinitions.config';
import { FORM_VALIDATOR_EMAIL_REGEXP, FormOverride } from '@researchdatabox/sails-ng-common';
import { LegacyField, LegacyFormGraph, MigrationOverrides, migrationReport } from './migration-contracts';
import { access, checked, includes, translate, truth } from './lodash-to-jsonata';

type Config = Record<string, any>;
const modeData = '$exists(runtimeContext.record.metadata) ? runtimeContext.record.metadata : formData';
const oidGate = /^\s*(?:<%[-=]\s*)?_\.isEmpty\(\s*relatedRecordId\s*\)\s*(?:%>)?\s*$/;
const primary = (f: LegacyField) => f.bindings.find(b => !b.companion);
const definition = (f: LegacyField) => ({ ...f.raw, ...f.raw.definition });
function ancestors(graph: LegacyFormGraph, field: LegacyField) {
  const result = [field];
  let path = field.path;
  while (path.includes('/definition/fields/')) {
    path = path.slice(0, path.lastIndexOf('/definition/fields/'));
    result.unshift(graph.fields.get(path)!);
  }
  return result;
}

function eligibilityFor(graph: LegacyFormGraph, field: LegacyField, targetModes = field.modes) {
  const roleGroups = ancestors(graph, field)
    .map(a => definition(a).roles)
    .filter(r => Array.isArray(r) && r.length);
  return { targetModes, ...(roleGroups.length && { roleGroups }) };
}

export function synthesiseRules(
  graph: LegacyFormGraph,
  components: Map<string, Config>,
  form: Config,
  overrides: MigrationOverrides,
  reusable: FormOverride
) {
  const rules = migrationReport(graph, { version: 1 }, true).rules;
  const pipelines = synthesisePipelines(graph, components, form, rules, overrides, f => eligibilityFor(graph, f));
  // A container's visibility also controls validators on its descendants.
  const validated = new Map<LegacyField, LegacyField>();
  for (const field of graph.fields.values()) {
    // Reusable contributors include email and ORCID validators.
    if (field.raw.class !== 'ContributorField' && !fieldValidators(field, components.get(field.path)).length) continue;
    for (const parent of ancestors(graph, field)) validated.set(parent, field);
  }
  const unsupportedVisibility = new Set<LegacyField>();
  const guards = new Map<LegacyField, string>();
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
      edge.actions[0]?.action === 'publishValueLoaded'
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
        (pipelines.visibility.has(e) || e.actions.some(a => ['setVisibility', 'updateVisibility'].includes(a?.action)))
    );
    const initial = d.visible;
    if (typeof initial === 'boolean' && item.component.config?.type !== 'hidden') {
      for (const part of [item.component, item.layout]) if (part) (part.config ??= {}).visible = initial;
    }
    if (field.repeatableDescendant) continue;
    for (const kind of ['visibility', 'disabled'] as const) {
      const visible = kind === 'visibility';
      const relevant = owned.filter(r =>
        visible
          ? r.kind === 'visibilityCriteria' ||
            (r.kind === 'subscribe' && edges.some(e => r.id.includes('/subscribe/' + e.source + '/' + e.event + '/')))
          : r.kind === 'disabledExpression'
      );
      if (!relevant.length) continue;
      const override = overrides.expressions?.[pointer]?.[kind];
      const selector = overrides.selectors?.[pointer];
      const dependencies = new Set<LegacyField>();
      const source = (key: string, comparesValue = true, path: (string | number)[] = []) => {
        const property = path[0];
        const matches = key === 'this' ? [field] : graph.resolve(key, field.modes.includes('edit') ? 'edit' : 'view');
        const source = matches[0],
          b = source && primary(source);
        if (matches.length !== 1 || !b?.dataModel.length || source.repeatableDescendant)
          throw Error('Missing, ambiguous or row-scoped source');
        if (
          ancestors(graph, source).some(a => !a.modes.includes('view') || Object.keys(definition(a).roles ?? {}).length)
        )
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
        dependencies.add(source);
        checkContributorPath(source, path);
        const index = typeof property === 'number' ? 1 : 0;
        const mapped = path.map((part, i) =>
          i === index && typeof part === 'string' ? contributorControl(source, part) : part
        );
        const value = access(access('$d', b.dataModel), mapped);
        // Existing records bypass create defaults. v4 publishes an unset Toggle as false.
        return visible && source.raw.class === 'Toggle' && !path.length
          ? `($toggle := ${value}; $exists($toggle) and $boolean($toggle))`
          : value;
      };
      const checkEmptyDropdown = (key: string) => {
        const driver = graph.resolve(key, 'edit')[0];
        const item = driver && components.get(driver.path);
        if (
          item?.component?.class === 'DropdownInputComponent' &&
          item.model?.config?.defaultValue == null &&
          item.component.config.options?.some((option: Config) => option.value === '')
        )
          throw Error('Dropdown without a default publishes undefined in v4 but selects an empty option in v5');
      };
      const resolve = ([key, ...rest]: string[]) => {
        if (!visible && ['user', 'oid'].includes(key)) return access('runtimeContext', [key, ...rest]);
        if (['data', 'formData'].includes(key)) key = rest.shift()!;
        if (!key) throw Error('Expected a named form field');
        return source(key, true, rest);
      };
      function checkLabel(label: string) {
        for (const dep of dependencies) {
          if (definition(dep).options?.some?.((o: any) => o.label === label && o.value !== label))
            graph.warnings.set(path + '/label', 'Criteria compare an option label. Check the stored value.');
        }
      }
      function criterion(c: any, key: string) {
        const value = key === 'form' ? '$d' : source(key, c != null);
        if (c == null || c === '') checkEmptyDropdown(key);
        if (typeof c === 'string') checkLabel(c);
        if (c === undefined) return `($not($exists(${value})) or ${value} = null)`;
        if (c === null || ['string', 'number', 'boolean'].includes(typeof c))
          return `($exists(${value}) and ${value} = ${JSON.stringify(c)})`;
        if (!Array.isArray(d.visibilityCriteria) && c?.type !== 'function') throw Error('Expected function criteria');
        if (c?.action !== 'utilityService.runTemplate' || c.passCriteria !== true || typeof c.template !== 'string')
          throw Error('Unsupported visibility function or passCriteria signature');
        if (c.json === true) throw Error('runTemplate json: true is unsupported');
        const result = translate(
          c.template,
          ([root, ...keys], emptySafe) => {
            if (!emptySafe) checkEmptyDropdown(key);
            if (root !== 'data') throw Error('Unsupported template argument');
            if (key !== 'form') return keys.length ? source(key, true, keys) : value;
            if (keys.length !== 1 || keys[0] !== 'oid') throw Error('form.onFormLoaded supplies only data.oid');
            return 'runtimeContext.oid';
          },
          checkLabel
        );
        return `(${result} in [true,"true"])`;
      }
      function visibility() {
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
          const driver = graph.resolve(e.source, 'edit')[0];
          if (driver?.raw.class === 'RecordMetadataRetriever')
            throw Error('Emitted metadata requires a population pipeline');
          if (driver && e.event !== 'onValueLoaded' && !publishesChanges(driver, e.event))
            throw Error('Inactive in v4: no matching change publisher for ' + e.event);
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
          if (action.fieldValue === '') checkEmptyDropdown(action.field);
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
            driver.repeatableDescendant ||
            driver.modes.length !== 2 ||
            !field.modes.includes('edit') ||
            ancestors(graph, driver).some(a => Object.keys(definition(a).roles ?? {}).length)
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
          const predicate = visible || override ? truth(condition) : `($string(${condition}) = "true")`;
          const template = checked(`($d := ${visible ? modeData : 'formData'}; ${predicate})`);

          const triggers = [...dependencies].map(f => primary(f)!.pointer + '::field.value.changed');
          if (!triggers.length) triggers.push('::field.value.changed');
          const hasLoadEvent = edges.some(
            e =>
              e.event === 'onFormLoaded' ||
              (e.event === 'onValueLoaded' && publishingFields.has(graph.resolve(e.source, 'edit')[0]))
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
            const target = validated.get(field);
            const changeOnly = edges.length > 0 && !hasLoadEvent;
            if (target && (changeOnly || (initial !== undefined && initial !== true))) {
              const drivers = [...new Set(edges.map(edge => edge.source))].join(', ');
              const reason = changeOnly ? 'Change-only' : 'Initially hidden or dynamic';
              unsupportedVisibility.add(field);
              if (override) unused.delete(kind + ':' + pointer);
              for (const rule of relevant)
                graph.outcomes.set(rule.id, {
                  status: 'unsupported',
                  reason: `${reason} setVisibility on ${pointer} driven by ${drivers} depends on session state for validators on ${primary(target)?.pointer ?? target.path}`,
                });
              continue;
            }
            guards.set(field, predicate);
          }
          for (const condition of triggers) {
            const list = (item.expressions ??= []);
            list.push({
              name: kind + '-' + list.length,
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
        }
        if (override) unused.delete(kind + ':' + pointer);
        if (!visible && selector && !override && oidGate.test(d.disabledExpression))
          unused.delete('selector:' + pointer);
        if (visible) visibilitySubscribers.add(field);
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
  // publishValueLoaded emits onValueLoaded to every subscriber. Account for the
  // publisher only when all consumers were migrated and run at form ready.
  for (const edge of loadPublishers) {
    const recipients = graph.outgoing(edge.target, 'edit').filter(e => e.event === 'onValueLoaded');
    if (
      !recipients.length ||
      recipients.some(
        e => !visibilitySubscribers.has(e.target) || e.actions.length !== 1 || e.actions[0]?.action !== 'setVisibility'
      )
    )
      continue;
    for (const r of rules) {
      if ([edge.target.path, edge.target.path + '/definition'].some(p => r.id === p + '/subscribe/form/onFormLoaded/0'))
        graph.outcomes.set(r.id, {
          status: 'converted',
          reason: 'Downstream visibility expressions run on form ready',
        });
    }
  }
  if (unused.size) throw Error('Unused migration overrides: ' + [...unused].join(', '));
  for (const f of graph.fields.values()) {
    const lineage = ancestors(graph, f);
    if (lineage.some(a => unsupportedVisibility.has(a))) continue;
    const parents = lineage.filter(a => guards.has(a));
    if (!parents.length) continue;
    const guard = parents.map(a => guards.get(a)!).join(' and ');
    const eligibility = eligibilityFor(graph, f);
    const item = components.get(f.path);
    const binding = primary(f);
    if (f.raw.class === 'ContributorField' && (definition(f).splitNames || definition(f).activeValidators != null)) {
      for (const parent of parents) {
        for (const [id, outcome] of graph.outcomes) {
          if (id === parent.path + '/visibilityCriteria' || id === parent.path + '/definition/visibilityCriteria')
            graph.outcomes.set(id, {
              ...outcome,
              status: 'unsupported',
              reason: 'Contributor splitNames or activeValidators requires manual validation',
            });
        }
      }
      continue;
    }
    if (item && binding && f.raw.class === 'ContributorField' && item.component.class === 'ReusableComponent') {
      // Merge semantics preserve validators from reusable definitions even when
      // a wrapper supplies an empty array. Materialise just this gated group,
      // using the same serialized overrides that the CLI writes to disk.
      const [group] = reusable.applyOverridesReusable(JSON.parse(JSON.stringify([item])), reusableFormDefinitions);
      Object.assign(item, group);
      const config = item.component.config;
      config.componentDefinitions = reusable.applyOverridesReusable(
        config.componentDefinitions,
        reusableFormDefinitions
      );
      for (const child of config.componentDefinitions) {
        if (definition(f).required && ['name', 'email'].includes(child.name)) {
          (child.model.config ??= {}).validators ??= [];
          child.model.config.validators.push({ class: 'required' });
        }
        if (!child.model?.config?.validators?.length) continue;
        const dataModel = [...binding.dataModel, child.name];
        gateValidators(
          { ...f, raw: {}, bindings: [{ ...binding, dataModel }] },
          child,
          guard,
          form,
          graph,
          eligibility
        );
      }
    }
    gateValidators(f, item, guard, form, graph, eligibility);
  }
}

function fieldValidators(f: LegacyField, item: Config | undefined) {
  const d = definition(f),
    config = item?.model?.config;
  const validators: Config[] = [...(config?.validators ?? [])];
  for (const name of ['required', 'minLength', 'maxLength', 'pattern', 'email']) {
    if (d[name] != null && d[name] !== false && !validators.some(v => v.class === name))
      validators.push({ class: name, config: { [name]: d[name] } });
  }
  if (d.validators != null) validators.push(...(Array.isArray(d.validators) ? d.validators : [d.validators]));
  return validators;
}

// Form validators evaluate the raw model, independently of UI event payloads.
// Hoisting removes the automatic required asterisk attached to field validators.
function gateValidators(
  f: LegacyField,
  item: Config | undefined,
  guard: string,
  form: Config,
  graph: LegacyFormGraph,
  eligibility: Config
) {
  const config = item?.model?.config,
    b = primary(f);
  const validators = fieldValidators(f, item);
  if (!validators.length) return;
  const remaining = [];
  for (const v of validators) {
    const name = v?.class ?? v;
    try {
      if (!b?.dataModel.length || !config) throw Error();
      let test: string;
      if (name === 'required' && f.raw.class === 'ContributorField') continue;
      if (name === 'required' && f.raw.class === 'VocabField')
        test = '$not($empty) and ($type($v) != "object" or $count($keys($v)) > 0)';
      else if (name === 'required' && !v.config?.anyOfFields) test = '$not($empty)';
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
          value = `($exists(${value}) ? ${value} : ${legacy})`;
        }
        return `($v := ${value}; $size := $type($v) = "array" ? $count($v) : $type($v) = "string" ? $length($v) : 0; $empty := $not($exists($v)) or $v = null or ($type($v) in ["array","string"] and $size = 0); ${test})`;
      }

      if (!f.modes.includes('edit')) continue;
      const expression = checked(`($d := $; $not(${guard}) or ${validate('$d', b.dataModel)})`);
      (form.validators ??= []).push({
        class: 'jsonata-expression',
        targetField: { dataModel: b.dataModel },
        config: { expression, rawFormValue: true, ...eligibility, description: name + ' when visible' },
      });
      graph.warnings.set(
        f.path + '/validators',
        'Form-level validation replaces field validators. Required labels lose their automatic asterisk.'
      );
    } catch {
      if (config?.validators?.includes(v)) remaining.push(v);
      for (const ancestor of ancestors(graph, f)) {
        for (const [id, outcome] of graph.outcomes) {
          if (id === ancestor.path + '/visibilityCriteria' || id === ancestor.path + '/definition/visibilityCriteria')
            graph.outcomes.set(id, {
              ...outcome,
              status: 'unsupported',
              reason: 'Visibility converted but a dependent validator needs a manual form-level guard',
            });
        }
      }
      graph.warnings.set(
        f.path + '/validator/' + validators.indexOf(v),
        'Unsupported visibility-coupled validator. Rebuild its predicate at form level and check hidden saves.'
      );
    }
  }
  if (config) config.validators = remaining;
}
