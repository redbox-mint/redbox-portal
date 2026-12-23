import {
  adjustsRange,
  legacyModes,
  mutableTemplate,
  LegacyField,
  LegacyEdge,
  LegacyFormGraph,
  MigrationReport,
} from './migration-contracts';
import { access, checked, interpolate, translate, truth } from './lodash-to-jsonata';

type Config = Record<string, any>;
// FieldBase.getEventEmitter resolves dotted control paths (also Mongo-escaped).
// Its onValueUpdate output exists but needs a valueChanges publisher.
const controlChanges = (event: string) => event.replaceAll('_$_', '.') === 'formModel.valueChanges';
const def = (f: LegacyField) => ({ ...f.raw, ...f.raw.definition, publish: f.raw.definition?.publish });
export const publishesChanges = (source: LegacyField, event: string) =>
  // RelatedObjectSelectorField.setValue patches silently. Only relatedObjectSelected is emitted.
  source.raw.class !== 'RelatedObjectSelectorField' &&
  !is(source, 'RelatedObjectSelector') &&
  (controlChanges(event) ||
    (event === 'onValueUpdate' && def(source).publish?.onValueUpdate?.modelEventSource === 'valueChanges'));

class InactiveSubscription extends Error {}

export function checkChangeSource(source: LegacyField, event: string, visibility: boolean) {
  if (!publishesChanges(source, event)) {
    // Only ordinary controls without a publisher can be proven silent.
    const dead =
      event === 'onValueUpdate' &&
      !source.publishesValueUpdate &&
      ['TextField', 'TextArea', 'MarkdownTextArea', 'DateTime', 'Toggle', 'HiddenValue'].includes(source.raw.class) &&
      !/ParameterRetriever|RecordMetadataRetriever|PublishDataLocationRefresh|SelectionField/.test(
        source.raw.compClass
      );
    if (dead) throw new InactiveSubscription('Inactive in v4: no matching change publisher for ' + event);
    throw Error('Unsupported v4 event or publisher: ' + event);
  }
  if (def(source).options?.some?.((o: Config) => typeof o.value === 'string' && o.value.startsWith('@')))
    throw Error('Translated option values cannot be compared without resolving translation keys');
  if (visibility && event === 'onValueUpdate')
    throw Error('v4 valueNotNull suppresses null updates and preserves the previous visibility');
}
const is = (f: LegacyField, type: string) => f.raw.class === type || f.raw.compClass === type + 'Component';
const getter = (f: LegacyField) => is(f, 'RecordMetadataRetriever');
const refresh = (f: LegacyField) => is(f, 'PublishDataLocationRefresh');
const missing = '$lookup({},"missing")';
const literal = (v: unknown) => JSON.stringify(v) ?? missing;
function groupRows(config: Config, old: string) {
  // Container.setValue patches the surviving row. addElem creates every child control afresh.
  const group = config.fields?.[0];
  const children: Config[] = (group?.definition ?? group)?.fields ?? [];
  const controls = children.filter(
    child => legacyModes(child).includes('edit') && (child.definition ?? child).controlType !== 'none'
  );
  if (!controls.length) throw Error('Missing repeatable group controls');
  const entries = controls.map(child => {
    const { name } = child.definition ?? child;
    if (!name || !['TextField', 'TextArea'].includes(child.class))
      throw Error('Unsupported repeatable group control ' + child.class);
    const value = `$lookup($r,${literal(name)})`;
    return `${literal(name)}:${truth(value)} ? ${value} : ""`;
  });
  const create = `{${entries.join(',')}}`;
  return `[$map($out,function($r,$i){$i=0 and $type(${old}[0])="object" and ($r=null or $type($r)="object") ? $merge([${old}[0],$r=null ? {} : $r]) : ${create}})]`;
}
function binding(f: LegacyField) {
  if (f.unmatchedGroup) throw Error('Unsupported standalone groupName');
  const matches = f.bindings.filter(b => !b.companion);
  if (matches.length !== 1 || f.repeatableDescendant || !f.modes.includes('edit'))
    throw Error('Missing, ambiguous, view-only or row-scoped binding');
  return matches[0];
}
function read(root: string, path: string, source?: LegacyField, intermediate = false) {
  if (typeof path !== 'string' || !/^[-\w]+(?:\[\d+\]|\.[-\w]+)*$/.test(path))
    throw Error('Expected a simple property path');
  const parts = path.match(/[-\w]+|\[\d+\]/g)!.map(k => (k.startsWith('[') ? Number(k.slice(1, -1)) : k));
  if (parts.includes('length')) throw Error('Unsupported length in property path');
  if (source) checkContributorPath(source, parts, intermediate);
  return access(root, parts);
}
export const selectorOid = (input: string) =>
  `($sel := ${input}; $raw := $type($sel)="object" ? ($exists($sel.oid) ? $sel.oid : $sel.redboxOid) : $sel; $type($raw)="string" ? $trim($raw) : "")`;
function parameter(f: LegacyField) {
  const key = def(f).parameterName;
  if (typeof key !== 'string' || !key.trim()) throw Error('Missing parameterName');
  return `($p := ${access('runtimeContext.requestParams', [key])}; $p := $type($p)="array" ? $p[0] : $p; $type($p)="string" ? $trim($p) : "")`;
}
const transform = (template: string) => ({
  type: 'jsonataTransform',
  config: { template: checked(template), hasTemplate: true },
});
const emit = (fieldId: string, reimportOnReselect = false) => ({
  type: 'emitEvent',
  config: {
    fieldId,
    sourceId: '*',
    eventType: 'field.value.changed',
    ...(reimportOnReselect ? { reimportOnReselect } : {}),
  },
});
const set = (fieldPath: string, valueTemplate: string) => ({
  type: 'setValue',
  config: { fieldPath, valueTemplate: checked(valueTemplate), hasValueTemplate: true },
});
const changed = (f: LegacyField) => binding(f).pointer + '::field.value.changed';
const nonempty = (v: string) =>
  `($type(${v})="string" ? $length(${v})>0 : $type(${v})="array" ? $count(${v})>0 : $type(${v})="object" ? $count($keys(${v}))>0 : false)`;

type SourceRead = 'property read' | 'publish.fields projection' | 'comparison';
export function checkSourceRead(
  source: LegacyField,
  target: LegacyField,
  component: Config | undefined,
  operation: SourceRead,
  property?: string | number
) {
  const control = component?.config?.elementTemplate?.component ?? component;
  if (
    operation !== 'comparison' &&
    control?.class === 'CheckboxTreeComponent' &&
    !['notation', 'label', 'name', 'genealogy'].includes(String(property))
  )
    throw Error('Unsupported tree selection property ' + property);
  if (operation !== 'comparison' && control?.class === 'TypeaheadInputComponent') {
    const reason = `Unsupported ${operation} from typeahead ${source.name} to ${target.name}`;
    const config = control.config;
    if (config?.valueMode !== 'optionObject') throw Error(reason + ': scalar value');
    // Angular projects configured fields instead of spreading the raw lookup result.
    const mapping = config.optionObjectFields;
    const fields =
      mapping && typeof mapping === 'object' && !Array.isArray(mapping)
        ? Object.entries(mapping)
            .filter(([key, path]) => key.trim() && String(path ?? '').trim())
            .map(([key]) => key.trim())
        : [];
    if (!fields.length) fields.push('label', 'value', 'sourceType');
    if (config.sourceType === 'vocabulary') fields.push('sourceType', 'historical');
    if (!fields.includes(String(property))) throw Error(reason + ': missing property ' + property);
  }
  if (def(source).storeValueAndLabel)
    throw Error(
      `Unsupported ${operation} from storeValueAndLabel source ${source.name} to ${target.name}: scalar value`
    );
}

const actionOptions: Record<string, string[]> = {
  publishValueLoaded: [],
  publishMetadata: [],
  getRelatedRecordId: [],
  updateVisibility: ['debug', 'field', 'fieldValue', 'targetProperty'],
  setVisibility: ['returnData'],
  setValue: [],
  reset: [],
  setProp: ['debug', 'valueCase', 'valueSet', 'valueTest', 'valueFalse', 'props', 'defer'],
  setRequired: [],
  setRequiredAndClearValueOnFalse: [],
  setRequiredIfDependenciesHaveValue: [],
  'utilityService.getPropertyFromObject': ['field'],
  'utilityService.getPropertyFromObjectConcat': ['field'],
  'utilityService.getPropertyFromObjectMapping': ['field', 'mapping', 'default', 'targetProperty'],
  'utilityService.concatenate': ['fields', 'delim'],
  'utilityService.getMergedObjectArrayAsArray': [
    'includeFieldInFnCall',
    'fieldsToMatch',
    'fieldsToSet',
    'templateObject',
    'fieldsToMatchMustNotBeEmpty',
  ],
  'utilityService.runTemplate': ['template', 'json', 'returnUndefinedOnEmpty'],
};

export function checkActionOptions(a: Config, criterion = false) {
  if (!criterion && mutableTemplate(a)) throw Error('Template may mutate field validators');
  const allowed = actionOptions[a?.action];
  if (!Array.isArray(allowed)) throw Error('Unsupported action ' + (a?.action ?? '(pass-through reactEvent)'));
  const common = criterion
    ? ['action', 'type', 'fieldName', 'passCriteria', 'includeFieldInFnCall']
    : ['action', 'dataAsArray'];
  for (const key of Object.keys(a))
    if (![...common, ...allowed].includes(key)) throw Error('Unsupported option ' + key + ' on ' + a.action);
}

export function synthesisePipelines(
  graph: LegacyFormGraph,
  components: Map<string, Config>,
  form: Config,
  rules: MigrationReport['rules'],
  overrides: import('./migration-contracts').MigrationOverrides,
  eligibility: (f: LegacyField) => { roleGroups?: string[][] }
) {
  const unusedSources = new Set(Object.keys(overrides.relatedSources ?? {}));
  const unusedValues = new Set(
    Object.entries(overrides.expressions ?? {})
      .filter(([, v]) => v.value)
      .map(([p]) => p)
  );
  const incoming = (f: LegacyField) => graph.edges.filter(e => e.target === f);
  function resolve(e: LegacyEdge) {
    if (getter(e.target) && e.event === 'relatedObjectSelected') {
      const pointer = binding(e.target).pointer;
      const source = overrides.relatedSources?.[pointer];
      if (source) {
        const matches = [...graph.fields.values()].filter(f =>
          f.bindings.some(b => !b.companion && b.pointer === source)
        );
        if (matches.length !== 1 || !binding(matches[0]).dataModel.length)
          throw Error('Invalid related source ' + source);
        unusedSources.delete(pointer);
        return matches[0];
      }
    }
    const candidates = graph.eventSources(e.source, 'edit');
    if (candidates.length !== 1) throw Error('Unresolved or ambiguous source ' + e.source);
    return candidates[0];
  }
  function selector(f: LegacyField) {
    const edges = incoming(f).filter(
      e => e.event === 'relatedObjectSelected' && e.actions.length === 1 && e.actions[0]?.action === 'publishMetadata'
    );
    if (edges.length !== 1) throw Error('Expected one related-object selector');
    checkActionOptions(edges[0].actions[0]);
    const field = resolve(edges[0]);
    if (field.raw.class !== 'RelatedObjectSelector')
      throw Error('Expected RelatedObjectSelector emitting relatedObjectSelected');
    if (!binding(field).dataModel.length) throw Error('Missing selector data model');
    return field;
  }
  function cyclic(f: LegacyField, seen = new Set<LegacyField>()): boolean {
    if (seen.has(f)) return true;
    return incoming(f).some(e =>
      graph.eventSources(e.source, 'edit').some(s => getter(s) && cyclic(s, new Set([...seen, f])))
    );
  }
  function add(fields: LegacyField[], config: Config) {
    const roleGroups = fields.flatMap(f => eligibility(f).roleGroups ?? []);
    (form.behaviours ??= []).push({
      targetModes: ['edit'],
      ...(roleGroups.length && { roleGroups }),
      runOnFormReady: false,
      conditionKind: 'jsonpointer',
      ...config,
    });
  }
  function related(e: LegacyEdge) {
    const t = e.target,
      p = binding(t).pointer;
    const last = e.actions.at(-1);
    if (refresh(t)) {
      if (e.source !== 'form') resolve(e);
      if (incoming(t).length !== 1) throw Error('Ambiguous refresh source');
      if (e.actions.length !== 1 || last?.action !== 'getRelatedRecordId') throw Error('Unsupported refresh trigger');
      const getters = [...graph.fields.values()].filter(
        f => getter(f) && incoming(f).some(a => a.event === 'relatedObjectSelected')
      );
      if (getters.length !== 1) throw Error('Cannot identify a unique related record for refresh');
      const sel = selector(getters[0]);
      const params = incoming(getters[0])
        .filter(a => a.event === 'onValueUpdate')
        .map(resolve)
        .filter(f => is(f, 'ParameterRetriever'));
      if (params.length > 1) throw Error('Ambiguous refresh parameter');
      const path = access('formData', binding(sel).dataModel);
      const input = params.length ? `($exists(${path}) ? ${path} : ${parameter(params[0])})` : path;
      add([sel, t, getters[0], ...params], {
        name: 'fetchOnRefreshButtonClicked-' + t.name,
        condition: changed(t),
        processors: [transform(selectorOid(input)), { type: 'fetchMetadata' }],
        actions: [emit(p)],
      });
      return;
    }
    const s = resolve(e);
    if (cyclic(t)) throw Error('Getter dependency cycle');
    if (last?.action !== 'publishMetadata' || e.actions.some(a => a?.targetProperty || a?.includeFieldInFnCall))
      throw Error('Unsupported metadata action');
    if (e.event === 'onValueUpdate' && is(s, 'ParameterRetriever') && e.actions.length === 1) {
      const sel = selector(t),
        ptr = binding(sel).pointer,
        param = parameter(s);
      add([s, sel, t], {
        name: 'fetchOnFormReady-' + def(s).parameterName,
        runOnFormReady: true,
        conditionKind: 'jsonata_query',
        condition: checked(
          `(${param} != "" and ($not($exists(runtimeContext.oid)) or $trim($string(runtimeContext.oid))="") and event.fieldId=${literal(ptr)} and event.sourceId="form.definition.ready")`
        ),
        processors: [transform(param)],
        actions: [set(ptr, '{"oid":value}'), emit(ptr)],
      });
      return;
    }
    const chain = getter(s) && e.event === 'onValueUpdate';
    if (!chain && (e.event !== 'relatedObjectSelected' || selector(t) !== s))
      throw Error('Unsupported metadata source');
    let input = chain ? 'event.value' : access('formData', binding(s).dataModel);
    for (const a of e.actions.slice(0, -1)) {
      if (a.action !== 'utilityService.getPropertyFromObject') throw Error('Unsupported chained getter transform');
      input = read(input, a.field);
    }
    add([s, t], {
      name: (chain ? 'fetchOnMetadata-' : 'fetchOnRelatedObjectSelected-') + e.source,
      condition: changed(s),
      processors: [transform(selectorOid(input)), { type: 'fetchMetadata' }],
      actions: [
        emit(p, !chain),
        ...(chain
          ? []
          : [
              set(
                binding(s).pointer,
                '$type(value.oid)="string" and $trim(value.oid)!="" ? {"oid":value.oid,"title":value.title} : null'
              ),
            ]),
      ],
    });
  }
  const requiredPairs = new Map<LegacyField, LegacyField>();
  const pendingValues = new Map<LegacyEdge, Config>();
  const replaced = new Set<LegacyEdge>();
  const isVisibilityOrLoadOnly = ({ actions }: LegacyEdge) =>
    actions.length === 1 &&
    (['publishValueLoaded', 'updateVisibility'].includes(actions[0]?.action) ||
      (actions[0]?.action === 'setVisibility' && !actions[0].returnData));
  const visibility = new Map<LegacyEdge, string>();
  for (const e of graph.edges) {
    const { target: t, actions } = e;
    const owned = rules.filter(r =>
      [t.path, t.path + '/definition'].some(p => r.id.startsWith(p + '/subscribe/' + e.source + '/' + e.event + '/'))
    );
    const hasValueOverride = t.bindings.some(b => !b.companion && overrides.expressions?.[b.pointer]?.value);
    if (
      hasValueOverride &&
      actions.some(
        a =>
          ['setRequired', 'setRequiredAndClearValueOnFalse', 'setRequiredIfDependenciesHaveValue'].includes(a.action) ||
          (a.action === 'setProp' && Array.isArray(a.props) && a.props.some((prop: Config) => prop.key === 'required'))
      )
    )
      throw Error('Value override would discard the conditional required predicate for ' + t.name);
    try {
      if (adjustsRange(t.raw, actions, graph.arraySource(e.source, t))) {
        if (e.event === 'onValueUpdate') checkChangeSource(resolve(e), e.event, false);
        throw Error('Unsupported DateTime adjustStartRange');
      }
      if (isVisibilityOrLoadOnly(e)) {
        actions.forEach(a => checkActionOptions(a));
        continue;
      }
      if (!hasValueOverride || getter(t) || refresh(t)) actions.forEach(a => checkActionOptions(a));
      if (getter(t) || refresh(t)) related(e);
      else {
        const s = resolve(e),
          b = binding(t),
          source = binding(s),
          item = components.get(t.path);
        if (!item?.model || !b.dataModel.length) throw Error('Missing target model');
        // A manual refresh can feed the same projection as a getter. These are
        // independent copies and do not wait for multiple emitters.
        const sources = incoming(t).filter(edge => !hasValueOverride || !isVisibilityOrLoadOnly(edge));
        if (actions.length === 1 && actions[0].action === 'setRequiredIfDependenciesHaveValue') {
          checkChangeSource(s, e.event, false);
          throw Error(
            'setRequiredIfDependenciesHaveValue reads the previous parent value during Angular 4 change events'
          );
        }
        // Both events must carry the same scalar, with no other actions changing the target.
        if (
          sources.length === 2 &&
          ['setRequired', 'setRequiredAndClearValueOnFalse'].includes(actions[0]?.action) &&
          sources.every(
            edge =>
              edge.source === e.source && edge.actions.length === 1 && edge.actions[0]?.action === actions[0].action
          ) &&
          sources.some(edge => edge.event === 'onValueLoaded')
        ) {
          const change = sources.find(edge => edge.event !== 'onValueLoaded');
          if (
            !change ||
            !['Toggle', 'TextField', 'TextArea', 'MarkdownTextArea'].includes(s.raw.class) ||
            !['DateTime', 'TextField', 'TextArea', 'MarkdownTextArea'].includes(t.raw.class) ||
            !source.dataModel.length ||
            eligibility(s).roleGroups?.length ||
            s === t ||
            def(s).publish?.[change.event]?.fields ||
            def(s).publish?.onValueLoaded ||
            (change.event === 'onValueUpdate' && s.raw.class !== 'Toggle') ||
            (actions[0].action === 'setRequiredAndClearValueOnFalse' && graph.outgoing(t, 'edit').length)
          )
            throw Error('Unsupported conditional required driver or target');
          // Only the change edge can be proven inactive by its missing publisher.
          if (e.event === 'onValueLoaded' && !publishesChanges(s, change.event))
            throw Error('Cannot pair the load subscription with an unsupported change publisher');
          checkChangeSource(s, change.event, false);
          sources.forEach(edge => checkActionOptions(edge.actions[0]));
          requiredPairs.set(t, s);
          continue;
        }
        if (sources.length !== 1) {
          const pair = sources.map(resolve);
          if (
            pair.length !== 2 ||
            !pair.some(getter) ||
            !pair.some(refresh) ||
            !sources.every(
              edge =>
                edge.event === 'onValueUpdate' &&
                edge.actions.every(a => a.action === 'utilityService.getPropertyFromObject')
            )
          )
            throw Error('Multiple source events require v4 timing');
        }
        if (eligibility(s).roleGroups?.length) throw Error('Role-restricted driver');
        const synthetic = getter(s) || refresh(s);
        const publish = def(s).publish?.[e.event];
        if (synthetic ? e.event !== 'onValueUpdate' : !source.dataModel.length)
          throw Error('Unsupported event or load-only source');
        if (!synthetic)
          checkChangeSource(
            s,
            e.event,
            actions.some(a => a.action === 'setVisibility' || a.targetProperty === 'visible')
          );
        if (publish && publish.modelEventSource !== 'valueChanges') throw Error('Unsupported publisher event source');
        const replacement = overrides.expressions?.[b.pointer]?.value;
        if (replacement && sources.length !== 1) throw Error('Value override requires one subscription');
        const result = replacement
          ? { template: checked(replacement), visible: undefined }
          : compile(
              e,
              s,
              synthetic ? 'event.value' : access('$d', source.dataModel),
              access('$d', b.dataModel),
              (operation, key) => checkSourceRead(s, t, components.get(s.path)?.component, operation, key),
              publish
            );
        if (result.visible) {
          checkSourceRead(s, t, components.get(s.path)?.component, 'comparison');
        }
        if (result.template && graph.outgoing(t, 'edit').length)
          throw Error('Silent v4 assignment required for chained subscription source ' + t.name);
        if (
          result.template &&
          ((is(t, 'ContributorField') && def(t).splitNames) ||
            (is(t, 'RepeatableContributor') &&
              (def(t).splitNames || def(t).fields?.some((f: Config) => f.definition?.splitNames || f.splitNames))))
        )
          throw Error('Contributor splitNames requires v4 setMissingFields');
        if (replacement) {
          unusedValues.delete(b.pointer);
          replaced.add(e);
        }
        if (result.visible) visibility.set(e, result.visible);
        if (result.template) {
          const expression = {
            name: 'populate-' + e.source + '-' + item.name,
            config: {
              conditionKind: 'jsonpointer',
              condition: changed(s),
              runOnFormReady: false,
              target: 'model.value',
              hasTemplate: true,
              template: result.template,
            },
          };
          if (result.visible) pendingValues.set(e, expression);
          else (item.expressions ??= []).push(expression);
        }
      }
      const pointer = binding(t).pointer;
      const overridden = getter(t)
        ? e.event === 'relatedObjectSelected' && overrides.relatedSources?.[pointer]
        : overrides.expressions?.[pointer]?.value;
      for (const r of owned)
        graph.outcomes.set(
          r.id,
          overridden
            ? { status: 'overridden', reason: 'Explicit subscription override' }
            : { status: 'converted', reason: 'Ordered subscription pipeline' }
        );
    } catch (err) {
      if (err instanceof InactiveSubscription) for (const rule of owned) graph.inactiveSubscriptions.add(rule.id);
      const dependencies = def(t).requiredIfHasValue;
      const detail =
        actions.some(a => a.action === 'setRequiredIfDependenciesHaveValue') && Array.isArray(dependencies)
          ? ' (requiredIfHasValue: ' + dependencies.join(', ') + ')'
          : '';
      for (const r of owned) graph.outcomes.set(r.id, { status: 'unsupported', reason: String(err) + detail });
    }
  }
  if (unusedSources.size || unusedValues.size)
    throw Error('Unused migration overrides: ' + [...unusedSources, ...unusedValues]);
  return { visibility, pendingValues, replaced, requiredPairs };
}

export function accountPublishers(graph: LegacyFormGraph, rules: MigrationReport['rules']) {
  for (const f of graph.fields.values())
    for (const event of Object.keys(def(f).publish ?? {})) {
      const consumers = graph.outgoing(f, 'edit').filter(e => e.event === event);
      if (
        consumers.length &&
        consumers.every(
          e =>
            e.actions.length &&
            e.actions.every((_, index) => {
              const ids = [e.target.path, e.target.path + '/definition'].map(
                p => p + '/subscribe/' + e.source + '/' + event + '/' + index
              );
              const matches = rules.filter(r => ids.includes(r.id));
              return (
                matches.length &&
                matches.every(r => ['converted', 'overridden'].includes(graph.outcomes.get(r.id)?.status ?? ''))
              );
            })
        )
      )
        for (const r of rules)
          if ([f.path, f.path + '/definition'].some(p => r.id === p + '/publish/' + event))
            graph.outcomes.set(r.id, { status: 'converted', reason: 'Projected at subscribers' });
    }
}

export function checkContributorPath(source: LegacyField, path: (string | number)[], intermediate = false) {
  function children(field: Config) {
    const fields = field.definition?.fields ?? field.fields;
    if (/Repeatable/.test([field.class, field.compClass].join(' ')) && fields?.length === 1)
      return fields[0].definition?.fields ?? fields[0].fields ?? fields;
    return fields;
  }
  let fields = children(source.raw);
  for (const part of intermediate ? path : path.slice(0, -1)) {
    if (typeof part === 'number' || /^(0|[1-9]\d*)$/.test(part)) continue;
    const child = fields?.find?.((f: Config) => (f.definition?.name ?? f.name) === part);
    if (!child) return;
    if (
      ['ContributorField', 'RepeatableContributor'].some(
        type => child.class === type || child.compClass === type + 'Component'
      )
    )
      throw Error('Unsupported nested contributor property read through ' + part);
    fields = children(child);
  }
}

export function contributorControl(s: LegacyField, key: string) {
  const contributor = is(s, 'ContributorField') || is(s, 'RepeatableContributor');
  const split =
    contributor && (def(s).splitNames || def(s).fields?.some((f: Config) => f.definition?.splitNames || f.splitNames));
  if (!contributor || key === 'email' || key === 'orcid') return key;
  if (split && ['honorific', 'family_name', 'given_name'].includes(key)) return key;
  if (!split && ['name', 'text_full_name'].includes(key)) return 'name';
  throw Error('Unsupported contributor property ' + key);
}

// v4 compares every match key independently and reuses a single blank row.
function mergeRows(a: Config, old: string, target: LegacyField, sourceRead: typeof read) {
  const keys = a.fieldsToMatch,
    fields = a.fieldsToSet;
  if (
    !a.includeFieldInFnCall ||
    !a.dataAsArray ||
    !Array.isArray(keys) ||
    !keys.length ||
    !Array.isArray(fields) ||
    !a.templateObject ||
    fields.some(k => !/^[-\w]+$/.test(k))
  )
    throw Error('Expected whole-array merge with flat template fields');
  const targetKey = (key: string) => contributorControl(target, key);
  const targetRead = (root: string, key: string) => read(root, targetKey(key));
  const valid = (root: string, get: typeof read) =>
    keys
      .map(k => {
        const value = get(root, k);
        return a.fieldsToMatchMustNotBeEmpty
          ? `($key:=${value}; ${nonempty('$key')} and ($type($key)!="array" or ${interpolate('$key')}!=""))`
          : `($exists(${value}) and ${value}!=null)`;
      })
      .join(' and ');
  const duplicate = keys.map(k => `${targetRead('$row', k)}=${sourceRead('$entry', k)}`).join(' or ');
  const base = Object.fromEntries(
    Object.entries(a.templateObject)
      .filter(([k]) => !fields.includes(k))
      .map(([k, v]) => [targetKey(k), v])
  );
  const obj = fields.map(k => literal(targetKey(k)) + ':' + sourceRead('$entry', k)).join(',');
  const entries = '$reduce($v,function($all,$batch){$append($all,$batch)},[])';
  return `$reduce(${entries},function($rows,$entry){($new := $merge([${literal(base)},{${obj}}]); ${valid('$entry', sourceRead)} and $count($filter($rows,function($row){${duplicate}}))=0 ? ($count($rows)=1 and $not(${valid('$rows[0]', targetRead)}) ? [$new] : $append($rows,[$new])) : $rows)},${old})`;
}

// JSONata flattens [array], so an array row needs a second wrapper.
const wrapRow = (row: string) => `($type(${row})="array" ? [[${row}]] : [${row}])`;

function translatedLiteral(value: unknown) {
  if (typeof value === 'string' && value.startsWith('@')) throw Error('Unresolved setProp translation key ' + value);
  const v = literal(value);
  return `(${nonempty(v)} ? ${v} : ${missing})`;
}

// Both truth values can be emitted, so either static requirement can be reversed.
// v4 retains the last event's state across saves in the same editing session.
const sessionRequired = 'Change-only required state persists across saves in v4 and needs manual validation';

function compile(
  e: LegacyEdge,
  s: LegacyField,
  input: string,
  old: string,
  checkRead: (operation: SourceRead, key: string | number) => void,
  publish?: Config
) {
  const actions = e.actions,
    whole = actions.some(a => a.dataAsArray),
    d = def(e.target);
  if (!actions.length) throw Error('Empty action list');
  const target = actions.find(
    a => a.targetProperty && !['name', 'id', 'controlType', 'compClass'].includes(a.targetProperty)
  )?.targetProperty;
  if (target && target !== 'visible') throw Error('Unsupported targetProperty ' + target);
  // Only reads of the original contributor use its control names. Published
  // aliases and later action results have their own property names.
  let original = true;
  const checkProperty = (key: string | number) => {
    if (original) checkRead(publish?.fields?.length ? 'publish.fields projection' : 'property read', key);
  };
  const control = (key: string) => (original ? contributorControl(s, key) : key);
  const sourceRead = (root: string, key: string) => {
    checkProperty(key.split(/[.[]/, 1)[0]);
    return read(root, control(key), original ? s : undefined, actions.length > 1);
  };
  let value = input;
  if (publish?.fields?.length) {
    if (!Array.isArray(publish.fields)) throw Error('Expected publish.fields array');
    const projection = Object.entries(Object.assign({}, ...publish.fields) as Record<string, string>)
      .map(([k, v]) => literal(k) + ':' + sourceRead('$row', v))
      .join(',');
    original = false;
    value = `($row:=${input}; $project:=function($row){{${projection}}}; $type($row)="array" ? [$map($filter($row,function($x){${nonempty('$x')}}),$project)] : ${nonempty('$row')} ? $project($row) : {})`;
  } else if (publish?.fields && Object.keys(publish.fields).length) throw Error('Unsupported publish.fields');
  // Accumulate the return stream separately from side effects. Undefined is
  // still passed to the next action and only suppresses the final reactEvent.
  const steps = ['$v:=$input'];
  let visible: string | undefined, side: string | undefined;
  const pipeline = (result: string) => '(' + steps.join(';') + ';' + result + ')';
  const predicate = (result: string) => checked(`($input:=${value};${pipeline(result)})`);
  const perRow = !whole && s.shape === 'array';
  const stringify = (v: string, direct: boolean) => {
    const scalar = `(${v}=null ? "null" : ${interpolate(v)})`;
    if (!whole || !direct || s.shape !== 'array') return scalar;
    const d = def(s);
    const complex = (value: unknown) => value != null && typeof value === 'object';
    if (
      !original ||
      !is(s, 'SelectionField') ||
      !Array.isArray(d.options) ||
      d.options.some((o: Config) => complex(o?.value)) ||
      [d.value, d.defaultValue].some(value => Array.isArray(value) && value.some(complex))
    )
      throw Error('Unsupported array coercion: expected scalar selection values');
    return `($type(${v})="array" ? $join([$map(${v}, function($item){$item=null ? "" : $string($item)})], ",") : ${scalar})`;
  };
  let returns = true;
  for (const a of actions) {
    if (a.includeFieldInFnCall && a.action !== 'utilityService.getMergedObjectArrayAsArray')
      throw Error('Unsupported field argument');
    let next: string;
    returns = true;
    switch (a.action) {
      case 'setRequired':
      case 'setRequiredAndClearValueOnFalse':
        throw Error(sessionRequired);
      case 'utilityService.getPropertyFromObject':
        next = sourceRead('$v', a.field);
        break;
      case 'utilityService.getPropertyFromObjectConcat':
        throw Error('Property concatenation must preserve undefined positions for missing fields');
      case 'utilityService.getPropertyFromObjectMapping': {
        const key = a.field ? sourceRead('$v', a.field) : '$v';
        next = a.mapping.reduceRight(
          (rest: string, m: Config) => `($key=${literal(String(m.key))} ? ${literal(m.value)} : ${rest})`,
          literal(a.default)
        );
        next = `($key:=${key};$key:=$exists($key)?${stringify('$key', !a.field)}:"undefined";${next})`;
        break;
      }
      case 'utilityService.concatenate': {
        if (!Array.isArray(a.fields) || !a.fields.length) throw Error('Expected concatenate fields');
        const delim = literal(String(a.delim));
        // Coerce each property before collecting strings so arrays cannot flatten.
        const part = (v: string) => `($part:=${v}; ${truth('$part')} ? ${interpolate('$part')})`;
        const join = (list: string) => `$reduce([${list}],function($acc,$x){$acc & ($acc="" ? "" : ${delim}) & $x},"")`;
        next = `($type($v)="array" ? [${join('$map($v,function($x){' + part(sourceRead('$x', a.fields.at(-1))) + '})')}] : ${join(a.fields.map((k: string) => part(sourceRead('$v', k))).join(','))})`;
        break;
      }
      case 'utilityService.getMergedObjectArrayAsArray':
        next = mergeRows(a, old, e.target, sourceRead);
        break;
      case 'utilityService.runTemplate': {
        if (a.json || !/^<%=[\s\S]*%>$/.test(a.template)) throw Error('Expected a single runTemplate interpolation');
        const expr = translate(a.template, ([root, ...path]) => {
          if (root !== 'data') throw Error('Unsupported template input');
          if (original) checkContributorPath(s, path, actions.length > 1);
          if (path.length) checkProperty(path[0]);
          if (path.length && typeof path[0] === 'string') path[0] = control(path[0]);
          return access('$v', path);
        });
        next = a.returnUndefinedOnEmpty
          ? `($rendered:=${interpolate(expr)}; $rendered!="" ? $rendered)`
          : interpolate(expr);
        break;
      }
      case 'setVisibility': {
        const c = d.visibilityCriteria;
        if (perRow || visible || getter(s) || refresh(s) || publish || (typeof c === 'object' && c !== null))
          throw Error('Unsupported ordered visibility criteria or event timing');
        visible = predicate(c === undefined ? '$not($exists($v)) or $v=null' : '$v=' + literal(c));
        returns = a.returnData === true;
        next = returns ? '$v' : missing;
        break;
      }
      case 'setValue':
        if (perRow || side || target || actions.at(-1) !== a) throw Error('Unsupported repeated setValue side effects');
        side = pipeline('$v');
        next = missing;
        returns = false;
        break;
      case 'reset':
        if (!/Repeatable/.test(e.target.raw.class) || actions.length !== 1 || !whole)
          throw Error('reset requires whole-array repeatable repopulation');
        // reset clears the template row. reactEvent then reuses it if data arrives.
        next = '$type($v)="array" and $count($v)>0 ? $v : [null]';
        break;
      case 'setProp': {
        checkProperty('value');
        checkProperty('checked');
        if (a.defer || actions.at(-1) !== a || perRow || side || (a.valueFalse && !Array.isArray(a.valueFalse)))
          throw Error('Unsupported deferred or repeated setProp');
        steps.push(
          '$object:=$type($v) in ["object","array"]',
          `$val:=$object?${access('$v', ['value'])}:$v`,
          `$checked:=$object?$boolean(${access('$v', ['checked'])}):true`
        );
        if (a.valueCase) {
          side = pipeline(
            a.valueCase.reduceRight(
              (rest: string, c: Config) =>
                `($checked and $val=${literal(c.val)} ? ${translatedLiteral(c.set)} : ${rest})`,
              old
            )
          );
        } else if (a.valueSet) {
          // A translation key may only become known when the source publishes.
          side = pipeline(
            `$type($val)="string" and $substring($string($val),0,1)="@" ? $error("Unsupported setProp translation key") : ${nonempty('$val')} ? $val : ${missing}`
          );
        } else if (Array.isArray(a.valueTest) && Array.isArray(a.props) && a.props.length) {
          const yes = `($val in ${literal(a.valueTest)})`,
            no = `($val in ${literal(a.valueFalse ?? [])})`;
          for (const prop of a.props) {
            if (prop.key === 'value' && !side)
              side = pipeline(
                `(${yes} and $checked ? ${translatedLiteral(prop.val)} : ${prop.clear ? '(' + yes + ' or ' + no + ' ? "" : ' + old + ')' : old})`
              );
            else if (prop.key === 'required') throw Error(sessionRequired);
            else if (prop.key === 'visible' && typeof prop.val === 'boolean') {
              if (
                s.shape !== 'boolean' ||
                !Array.isArray(a.valueFalse) ||
                ![true, false].every(v => [...a.valueTest, ...a.valueFalse].includes(v)) ||
                publish ||
                steps.length !== 4
              )
                throw Error('Stateful setProp needs exhaustive boolean cases');
              if (visible) throw Error('Conflicting setProp effects');
              visible = predicate(`(${yes} and $checked ? ${prop.val} : ${!prop.val})`);
            } else throw Error('Unsupported setProp key');
          }
        } else throw Error('Unsupported setProp variant');
        next = missing;
        returns = false;
        break;
      }
      default:
        throw Error('Unsupported action ' + a.action);
    }
    if (a.action !== 'setVisibility' || !returns) original = false;
    steps.push('$v:=' + next);
  }
  if (target === 'visible') {
    if (
      visible ||
      side ||
      !returns ||
      perRow ||
      getter(s) ||
      refresh(s) ||
      publish ||
      actions.at(-1)?.action !== 'utilityService.getPropertyFromObjectMapping' ||
      typeof actions.at(-1)?.default !== 'boolean' ||
      actions.at(-1)?.mapping.some((m: Config) => typeof m.value !== 'boolean')
    )
      throw Error('Expected a total boolean targetProperty mapping');
    visible = predicate('$v');
    returns = false;
  }
  if (visible && !s.modes.includes('view')) throw Error('Mode restricted visibility or validation source');
  if (!returns && !side && !perRow) return { visible };
  const run = pipeline('$v');
  // Append one wrapped result at a time, including when the only result is itself an array.
  const mapped = `$reduce($input,function($rows,$input){($row:=${run};${nonempty('$row')} ? $append($rows,${wrapRow('$row')}) : $rows)},[])`;
  const result = side ?? (whole || visible ? run : `$type($input)="array" ? ${mapped} : ${run}`);
  // A configured lookup can populate every fieldNames key. Reject the import
  // before projecting rows if a legacy value has no migrated control.
  if (is(e.target, 'RepeatableContributor')) {
    for (const field of [d, ...(d.fields ?? [])]) {
      for (const mapping of (field.definition ?? field).fieldNames ?? []) {
        for (const key of Object.keys(mapping)) contributorControl(e.target, key);
      }
    }
  }
  // Repeatable.reactEvent removes all but the template before iterating.
  // Metadata can also contain values absent from the lookup configuration.
  const unsupportedKeys =
    '$filter($keys($r),function($k){($x:=$lookup($r,$k);$not($k in ["text_full_name","name","email","orcid"]) and $x!=null and $x!="")})';
  const rows = is(e.target, 'RepeatableContributor')
    ? `[$map($out,function($r){($extra:=${unsupportedKeys};$exists($extra) ? $error("Unsupported contributor property " & $extra[0]) : {"name":$exists($r.text_full_name)?$r.text_full_name:$r.name,"email":$r.email,"orcid":$r.orcid})})]`
    : is(e.target, 'RepeatableGroup')
      ? groupRows(d, old)
      : is(e.target, 'RepeatableTextfield')
        ? `[$map($out,function($r,$i){$i=0 or ${truth('$r')} ? $r : ""})]`
        : '$out[]';
  const projected = /Repeatable/.test(e.target.raw.class)
    ? `($out=null or ($type($out)="array" and $count($out)=0) ? ($first:=${old}[0];${wrapRow('$first')}) : ${rows})`
    : '$out';
  const assign = side ? '$out' : `$exists($out) ? ${projected} : ${old}`;
  // fetchMetadata leaves an empty OID unchanged. v4 never broadcast metadata on clear.
  const guard =
    getter(s) || refresh(s)
      ? `$type($raw)!="object" ? ${old} : `
      : publish
        ? `$raw=null or ($type($raw)="array" and $raw[0]=null) ? ${old} : `
        : '';
  const template = checked(`($d:=formData;$raw:=${input};$input:=${value};$out:=${result};${guard}${assign})`);
  return { visible, template };
}
