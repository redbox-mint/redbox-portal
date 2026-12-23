import { LegacyField, LegacyEdge, LegacyFormGraph, MigrationReport } from './migration-contracts';
import { access, checked, translate, truth } from './lodash-to-jsonata';

type Config = Record<string, any>;
// FieldBase.getEventEmitter resolves dotted control paths (also Mongo-escaped).
// Its onValueUpdate output exists but needs a valueChanges publisher.
const controlChanges = (event: string) => event.replaceAll('_$_', '.') === 'formModel.valueChanges';
const def = (f: LegacyField) => ({ ...f.raw, ...f.raw.definition });
export const publishesChanges = (source: LegacyField, event: string) =>
  controlChanges(event) ||
  (event === 'onValueUpdate' && def(source).publish?.onValueUpdate?.modelEventSource === 'valueChanges');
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
    child => !child.viewOnly && !child.definition?.viewOnly && (child.definition ?? child).controlType !== 'none'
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
  const matches = f.bindings.filter(b => !b.companion);
  if (matches.length !== 1 || f.repeatableDescendant || !f.modes.includes('edit'))
    throw Error('Missing, ambiguous, view-only or row-scoped binding');
  return matches[0];
}
function read(root: string, path: string, source?: LegacyField, intermediate = false) {
  if (typeof path !== 'string' || !/^[-\w]+(?:\[\d+\]|\.[-\w]+)*$/.test(path))
    throw Error('Expected a simple property path');
  const parts = path.match(/[-\w]+|\[\d+\]/g)!.map(k => (k.startsWith('[') ? Number(k.slice(1, -1)) : k));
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
    const candidates = graph.resolve(e.source, 'edit');
    if (candidates.length !== 1) throw Error('Unresolved or ambiguous source ' + e.source);
    return candidates[0];
  }
  function selector(f: LegacyField) {
    const edges = incoming(f).filter(
      e => e.event === 'relatedObjectSelected' && e.actions.length === 1 && e.actions[0]?.action === 'publishMetadata'
    );
    if (edges.length !== 1) throw Error('Expected one related-object selector');
    const field = resolve(edges[0]);
    if (!binding(field).dataModel.length) throw Error('Missing selector data model');
    return field;
  }
  function cyclic(f: LegacyField, seen = new Set<LegacyField>()): boolean {
    if (seen.has(f)) return true;
    return incoming(f).some(e =>
      graph.resolve(e.source, 'edit').some(s => getter(s) && cyclic(s, new Set([...seen, f])))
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
  const visibility = new Map<LegacyEdge, string>();
  const required = new Map<LegacyField, { predicate: string; sources: LegacyField[] }>();
  const timing =
    'Change-only required rules use changed values. Verify repeated events and edits reverted to their original values.';
  for (const e of graph.edges) {
    const { target: t, actions } = e;
    if (actions.length === 1 && ['publishValueLoaded', 'updateVisibility'].includes(actions[0]?.action)) continue;
    if (actions.length === 1 && actions[0]?.action === 'setVisibility' && !actions[0].returnData) continue;
    const owned = rules.filter(r =>
      [t.path, t.path + '/definition'].some(p => r.id.startsWith(p + '/subscribe/' + e.source + '/' + e.event + '/'))
    );
    try {
      if (getter(t) || refresh(t)) related(e);
      else {
        const s = resolve(e),
          b = binding(t),
          source = binding(s),
          item = components.get(t.path);
        if (!item?.model || !b.dataModel.length) throw Error('Missing target model');
        // A manual refresh can feed the same projection as a getter. These are
        // independent copies and do not wait for multiple emitters.
        const sources = incoming(t);
        if (actions.length === 1 && actions[0].action === 'setRequiredIfDependenciesHaveValue') {
          if (sources.some(edge => !publishesChanges(resolve(edge), edge.event)))
            throw Error('Inactive in v4: dependency has no matching change publisher');
          const names = def(t).requiredIfHasValue;
          if (
            !Array.isArray(names) ||
            !names.length ||
            !sources.every(
              edge =>
                edge.actions.length === 1 &&
                edge.actions[0].action === actions[0].action &&
                !edge.actions[0].targetProperty &&
                controlChanges(edge.event)
            )
          )
            throw Error('Unsupported dependency list or event timing');
          const dependencies = names.map((name: string) => {
            const matches = graph.resolve(name, 'edit');
            if (matches.length !== 1) throw Error('Ambiguous or missing dependency ' + name);
            const dep = matches[0];
            if (
              binding(dep).dataModel.length !== 1 ||
              binding(dep).dataModel[0] !== name ||
              def(dep).disabled ||
              def(dep).disabledExpression ||
              eligibility(dep).roleGroups?.length ||
              getter(dep) ||
              def(dep).publish
            )
              throw Error('Unsupported dependency scope or publisher');
            return dep;
          });
          const drivers = sources.map(resolve);
          if (sources.some((edge, i) => drivers[i].shape === 'array' && !edge.actions[0].dataAsArray))
            throw Error('Per-element dependency events do not fire on an empty array');
          if (!drivers.every(f => dependencies.includes(f)) || !dependencies.every(f => drivers.includes(f)))
            throw Error('Dependencies without matching change subscriptions require v4 timing');
          if (
            def(t).validators ||
            ['pattern', 'email', 'minLength', 'maxLength'].some(k => def(t)[k] != null) ||
            item.model.config?.validators?.some((v: Config) => v.class !== 'required') ||
            !['TextField', 'TextArea'].includes(t.raw.class)
          )
            throw Error('Unsupported conditional validator replacement');
          const predicate = dependencies
            .map((dep: LegacyField) => {
              const value = access('$d', binding(dep).dataModel);
              return `($v:=${value}; $type($v)="string" ? $length($v)>0 : $type($v)="array" ? $count($v)>0 : $exists($v) and $v!=null)`;
            })
            .join(' or ');
          required.set(t, { predicate: checked('(' + predicate + ')'), sources: drivers });
          graph.warnings.set(t.path + '/timing', timing);
          for (const r of owned)
            graph.outcomes.set(r.id, { status: 'converted', reason: 'Required if any dependency has a value' });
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
        if (!synthetic && !publishesChanges(s, e.event))
          throw Error('Inactive in v4: no matching change publisher for ' + e.event);
        if (publish && publish.modelEventSource !== 'valueChanges') throw Error('Unsupported publisher event source');
        const replacement = overrides.expressions?.[b.pointer]?.value;
        if (replacement && sources.length !== 1) throw Error('Value override requires one subscription');
        const result = replacement
          ? { template: checked(replacement), visible: undefined, required: undefined }
          : compile(
              e,
              s,
              synthetic ? 'event.value' : access('$d', source.dataModel),
              access('$d', b.dataModel),
              (operation, key) => checkSourceRead(s, t, components.get(s.path)?.component, operation, key),
              publish
            );
        if (
          result.required &&
          (item.model.config?.validators?.some((v: Config) => v.class !== 'required') ||
            ['pattern', 'email', 'minLength', 'maxLength'].some(k => def(t)[k]))
        )
          throw Error('Conditional required replaces other validators');
        if (
          result.required &&
          (s.shape === 'boolean' || s.shape === 'string') &&
          actions.some(a => a.action === 'utilityService.getPropertyFromObject')
        )
          throw Error('Required predicate reads a property outside the scalar source model');
        if (result.visible) {
          checkSourceRead(s, t, components.get(s.path)?.component, 'comparison');
          if (def(s).options?.some?.((o: Config) => typeof o.value === 'string' && o.value.startsWith('@')))
            throw Error('Unsupported option representation');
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
        if (replacement) unusedValues.delete(b.pointer);
        if (result.visible) visibility.set(e, result.visible);
        if (result.required) graph.warnings.set(t.path + '/timing', timing);
        if (result.required) required.set(t, { predicate: result.required, sources: [s] });
        if (result.template)
          (item.expressions ??= []).push({
            name: 'populate-' + e.source + '-' + item.name,
            config: {
              conditionKind: 'jsonpointer',
              condition: changed(s),
              runOnFormReady: false,
              target: 'model.value',
              hasTemplate: true,
              template: result.template,
            },
          });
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
      for (const r of owned) graph.outcomes.set(r.id, { status: 'unsupported', reason: String(err) });
    }
  }
  for (const f of graph.fields.values())
    for (const event of Object.keys(def(f).publish ?? {})) {
      const consumers = graph.outgoing(f, 'edit').filter(e => e.event === event);
      if (
        consumers.length &&
        consumers.every(
          e =>
            graph.outcomes.get(e.target.path + '/definition/subscribe/' + e.source + '/' + event + '/0')?.status ===
            'converted'
        )
      )
        for (const r of rules)
          if ([f.path, f.path + '/definition'].some(p => r.id === p + '/publish/' + event))
            graph.outcomes.set(r.id, { status: 'converted', reason: 'Projected at subscribers' });
    }
  if (unusedSources.size || unusedValues.size)
    throw Error('Unused migration overrides: ' + [...unusedSources, ...unusedValues]);
  return { visibility, required };
}

export function checkContributorPath(source: LegacyField, path: (string | number)[], intermediate = false) {
  let fields = def(source).fields;
  for (const part of intermediate ? path : path.slice(0, -1)) {
    if (typeof part === 'number') continue;
    const child = fields?.find?.((f: Config) => (f.definition?.name ?? f.name) === part);
    if (!child) return;
    if (
      ['ContributorField', 'RepeatableContributor'].some(
        type => child.class === type || child.compClass === type + 'Component'
      )
    )
      throw Error('Unsupported nested contributor property read through ' + part);
    fields = child.definition?.fields ?? child.fields;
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
        return `($exists(${value}) and ${value}!=null)`;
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
    checkProperty(key.split(/[.\[]/, 1)[0]);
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
  let visible: string | undefined, required: string | undefined, side: string | undefined;
  const pipeline = (result: string) => '(' + steps.join(';') + ';' + result + ')';
  const predicate = (result: string) => checked(`($input:=${value};${pipeline(result)})`);
  const perRow = !whole && s.shape === 'array';
  const stringify = (v: string, direct: boolean) => {
    const scalar = `$string(${v})`;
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
        if (
          perRow ||
          required ||
          publish ||
          d.validators ||
          !['TextField', 'TextArea'].includes(e.target.raw.class) ||
          getter(s) ||
          refresh(s) ||
          a !== actions.at(-1) ||
          side
        )
          throw Error('Unsupported required action scope, replacement or timing');
        required = predicate(truth('$v'));
        if (a.action === 'setRequiredAndClearValueOnFalse') side = pipeline(`${truth('$v')} ? ${old} : null`);
        returns = false;
        next = missing;
        break;
      case 'utilityService.getPropertyFromObject':
        next = sourceRead('$v', a.field);
        break;
      case 'utilityService.getPropertyFromObjectConcat':
        next = a.field
          .map((k: string) => sourceRead('$v', k))
          .reduce((out: string, v: string) => `$append(${out},${v})`, '[]');
        break;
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
        const join = (list: string) =>
          `$join([$map($filter(${list},function($x){${truth('$x')}}),function($x){$string($x)})],${delim})`;
        next = `($type($v)="array" ? [${join('$map($v,function($x){' + sourceRead('$x', a.fields.at(-1)) + '})')}] : ${join('[' + a.fields.map((k: string) => sourceRead('$v', k)).join(',') + ']')})`;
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
        next = `($r:=${expr}; $exists($r) and $r!=null ? ${stringify('$r', true)} : "")`;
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
          '$val:=$object?$v.value:$v',
          '$checked:=$object?$boolean($v.checked):true'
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
            else if (['visible', 'required'].includes(prop.key) && typeof prop.val === 'boolean') {
              if (
                s.shape !== 'boolean' ||
                !Array.isArray(a.valueFalse) ||
                ![true, false].every(v => [...a.valueTest, ...a.valueFalse].includes(v)) ||
                publish ||
                steps.length !== 4
              )
                throw Error('Stateful setProp needs exhaustive boolean cases');
              const test = predicate(`(${yes} and $checked ? ${prop.val} : ${!prop.val})`);
              if (prop.key === 'visible' && !visible) visible = test;
              else if (prop.key === 'required' && !required && !d.validators && !e.target.repeatableDescendant)
                required = test;
              else throw Error('Conflicting setProp effects');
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
  if ((visible || required) && (def(s).editOnly || !s.modes.includes('view')))
    throw Error('Mode restricted visibility or validation source');
  if (!returns && !side && !perRow) return { visible, required };
  const run = pipeline('$v');
  // Append one wrapped result at a time, including when the only result is itself an array.
  const mapped = `$reduce($input,function($rows,$input){($row:=${run};${nonempty('$row')} ? $append($rows,${wrapRow('$row')}) : $rows)},[])`;
  const result = side ?? (whole || visible || required ? run : `$type($input)="array" ? ${mapped} : ${run}`);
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
  return { visible, required, template };
}
