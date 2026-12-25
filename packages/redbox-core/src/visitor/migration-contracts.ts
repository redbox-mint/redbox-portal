import { map, toPath } from 'lodash';
import { z } from 'zod';

const text = z.string().min(1);
// fields and omissions use original /fields/N paths. Classes map legacy class
// names to a supported Class|CompClass pair. Expression and related-source
// keys use migrated component pointers. Group values are initial memberships.
const mapping = z.record(text, text);
export const MigrationOverridesSchema = z.strictObject({
  version: z.literal(1),
  fields: mapping.optional(),
  classes: mapping.optional(),
  expressions: z
    .record(
      text,
      z.strictObject({
        visibility: text.optional(),
        value: text.optional(),
        disabled: text.optional(),
      })
    )
    .optional(),
  selectors: mapping.optional(),
  relatedSources: mapping.optional(),
  validationOverrides: z.record(text, z.string().trim().min(1)).optional(),
  validationGroups: z.record(text, z.enum(['all', 'none'])).optional(),
  validationOperations: z.record(text, z.array(text)).optional(),
  editOnly: z.array(text).optional(),
  omissions: z.array(text).optional(),
  acknowledgedWarnings: z.array(text).optional(),
});
export type MigrationOverrides = z.infer<typeof MigrationOverridesSchema>;

export const MigrationReportSchema = z.strictObject({
  version: z.literal(1),
  minimumVersions: z.strictObject({ portal: text, sailsNgCommon: text }),
  rules: z.array(
    z.strictObject({
      id: text,
      pointer: text.nullable(),
      kind: z.enum(['component', 'subscribe', 'publish', 'visibilityCriteria', 'disabledExpression']),
      status: z.enum(['converted', 'best-effort', 'overridden', 'unsupported']),
      weakensValidation: z.literal(true).optional(),
      snippet: z.string().optional(),
      reason: text,
      recipe: text,
    })
  ),
  warnings: z.array(z.strictObject({ id: text, message: text, acknowledged: z.boolean() })),
});
export type MigrationReport = z.infer<typeof MigrationReportSchema>;

type Mode = 'edit' | 'view';
type Legacy = Record<string, any>;
export interface LegacyField {
  modes: Mode[];
  path: string;
  raw: Legacy;
  effectiveClass?: string;
  name?: string;
  id?: string;
  hasVisibilityCriteria: boolean;
  publishesValueUpdate: boolean;
  shape: 'array' | 'string' | 'boolean' | 'object' | 'unknown';
  vocabKeys?: string[];
  unmatchedGroup?: boolean;
  textCollection?: 'required' | 'optional';
  rowTemplate: boolean;
  repeatableDescendant: boolean;
  bindings: { pointer: string; dataModel: (string | number)[]; companion: boolean }[];
}

// v4.6.1 VocabField.getFieldValuePair assigns literal target keys. Source
// paths can contain dots and need not have the same name as the target.
function vocabKeys(d: Legacy): string[] {
  const keys = new Set<string>();
  for (const entry of Array.isArray(d.fieldNames) ? d.fieldNames : []) {
    if (typeof entry === 'string') keys.add(entry);
    else if (entry && typeof entry === 'object') Object.keys(entry).forEach(key => keys.add(key));
  }
  if (!(d.restrictToSelection ?? d.forceLookupOnly) && !d.storeFreeTextAsString)
    keys.add(d.stringLabelToField || 'dc_title');
  return [...keys];
}

function legacyShape(raw: Legacy, type: string): LegacyField['shape'] {
  const d = raw.definition ?? {};
  const control = String(d.controlType ?? '').toLowerCase();
  const value = d.value ?? d.defaultValue ?? d.options?.[0]?.value;
  if (raw.class === 'VocabField') {
    if (d.storeLabelOnly === true) return 'string';
    if (d.storeLabelOnly || d.storeFreeTextAsString) return 'unknown';
    return 'object';
  }
  if (['DataLocation', 'RelatedFileUpload', 'ANDSVocab', 'PublishDataLocationSelector'].includes(raw.class))
    return 'array';
  if (raw.class === 'MapField') return 'object';
  if (/Toggle/.test(type) || control === 'toggle') return 'boolean';
  // SelectionField creates a FormArray even for a single checkbox option.
  if (
    /Repeatable|TreeSelector/.test(type) ||
    d.multiple ||
    (control === 'checkbox' && /SelectionField/.test(type)) ||
    Array.isArray(value)
  )
    return 'array';
  if (d.storeValueAndLabel || /Group|RelatedObject|MetadataRetriever|Contributor/.test(type)) return 'object';
  if (/Checkbox/i.test(type) || control === 'checkbox' || typeof value === 'boolean') return 'boolean';
  if (value && typeof value === 'object') return 'object';
  if (
    [
      'TextField',
      'TextArea',
      'MarkdownTextArea',
      'DateTime',
      'SelectionField',
      'LinkValueComponent',
    ].includes(raw.class)
  )
    return 'string';
  return 'unknown';
}

export interface MigrationTransition {
  buttonIssue?: string;
  targetStep: string;
  operation: string;
  enabledValidationGroups: string[];
  roles?: string[];
}

function actionList(value: any): Legacy[] {
  const actions = map(value, (a: Legacy) =>
    a?.action === 'setProp' && a.props ? { ...a, props: map(a.props, prop => prop) } : (a ?? {})
  );
  return actions.length ? actions : [{}];
}

export function legacyModes(raw: Legacy): Mode[] {
  // v4 uses loose comparisons, including for numeric and string flags.
  const modes: Mode[] = [];
  if (raw.viewOnly != true) modes.push('edit');
  if (raw.editOnly != true) modes.push('view');
  return modes;
}

const validationProperties = new Set(['required', 'validators', 'activeValidators', 'requiredIfHasValue']);
const validationPath = (path: string) => toPath(path).some(key => validationProperties.has(key));

// FieldBase only calls reactEvent for a defined result without a target property.
export function adjustsRange(raw: Legacy, actions: Legacy[], arraySource = false) {
  if ((raw.class !== 'DateTime' && raw.compClass !== 'DateTimeComponent') || !(raw.definition ?? {}).adjustStartRange)
    return false;
  if (
    actions.some(
      a =>
        typeof a.targetProperty === 'string' &&
        a.targetProperty &&
        !['name', 'id', 'controlType', 'compClass'].includes(a.targetProperty)
    )
  )
    return false;
  // FieldBase collects even void per-entry results into a defined array.
  if (arraySource && !actions.some(a => a.dataAsArray)) return true;
  const last = actions.findLast(a => a.action);
  if (!last) return true;
  if (
    [
      'setValue',
      'setProp',
      'publishValueUpdated',
      'setRequired',
      'setRequiredAndClearValueOnFalse',
      'setRequiredIfDependenciesHaveValue',
      'publishValueLoaded',
    ].includes(last.action) ||
    (last.action === 'setVisibility' && last.returnData != true) ||
    (['publishProcessedValueLoaded', 'publishProcessedValueUpdated'].includes(last.action) && last.returnData == false)
  )
    return false;
  return true;
}

// v4.6.1 getInitArrayEntry creates a blank control and RepeatableTextfieldComponent
// disables removal of the last row. Only lift unconditional, plain text required checks.
function textCollectionMode(raw: Legacy): LegacyField['textCollection'] {
  const d = raw.definition;
  const child = d?.fields?.[0];
  const row = child?.definition;
  const eligible =
    raw.class === 'RepeatableContainer' &&
    raw.compClass === 'RepeatableTextfieldComponent' &&
    d?.fields?.length === 1 &&
    child?.class === 'TextField' &&
    !child.compClass &&
    !child.viewOnly &&
    !child.editOnly &&
    !child.roles &&
    !child.needsEditAccess &&
    !!row &&
    (row.required === undefined || typeof row.required === 'boolean') &&
    (row.type === undefined || row.type === 'text') &&
    Object.keys(row).every(key => ['name', 'type', 'required', 'validationMessages', 'label', 'help'].includes(key)) &&
    Object.keys(d).every(key =>
      ['name', 'label', 'help', 'editOnly', 'required', 'fields', 'disabledExpression', 'subscribe'].includes(key)
    ) &&
    Object.values<Legacy>(d.subscribe ?? {}).every(events =>
      Object.entries(events ?? {}).every(
        ([event, actions]) =>
          event === 'onValueUpdate' &&
          Array.isArray(actions) &&
          actions.every(action => !action?.targetProperty && action?.action === 'utilityService.getPropertyFromObject')
      )
    );
  if (eligible && !d.allowZeroRows) return row.required ? 'required' : 'optional';
  // getInitArrayEntry always supplies a row, even for groups and vocabularies.
  if (
    /Repeatable/.test(raw.class) &&
    d?.required &&
    !d.allowZeroRows &&
    d.fields?.length === 1 &&
    !d.fields.some(validatedRows)
  )
    return 'optional';
}

export function requiresRow(raw: Legacy): boolean {
  const d = raw.definition ?? {};
  return !!d.required || !!d.fields?.some(requiresRow);
}

export function validatedRows(raw: Legacy): boolean {
  const d = raw.definition ?? {};
  return (
    /Contributor/.test([raw.class, raw.compClass].join(' ')) ||
    [...validationProperties, 'minLength', 'maxLength', 'pattern', 'email'].some(key => !!d[key]) ||
    !!d.fields?.some(validatedRows)
  );
}

export function mutableTemplate(a: Legacy) {
  return a?.action === 'utilityService.runTemplate' && (a.includeFieldInFnCall || /\bfield\b/.test(a.template));
}

// An arbitrary field method can emit onValueUpdate even without a configured publisher.
function mayEmit(a: Legacy) {
  return (
    !!a?.action &&
    ![
      'publishValueLoaded',
      'setRequired',
      'setRequiredIfDependenciesHaveValue',
      'updateVisibility',
      'setVisibility',
      'utilityService.getPropertyFromObject',
      'utilityService.getPropertyFromObjectConcat',
      'utilityService.getPropertyFromObjectMapping',
      'utilityService.concatenate',
      'utilityService.getMergedObjectArrayAsArray',
    ].includes(a.action)
  );
}

function validationRisk(a: Legacy) {
  if (!a.action) return false;
  if (a.action === 'setProp') return Object.values(a.props ?? {}).some((p: any) => validationPath(p?.key));
  if (a.action === 'setAnotherProperty') return validationPath(a.propertyPath) || !!a.template;
  if (mutableTemplate(a)) return true;
  // Unknown methods can change validation too. Only exempt known non-validation actions.
  return ![
    'publishValueLoaded',
    'publishMetadata',
    'getRelatedRecordId',
    'updateVisibility',
    'setVisibility',
    'setValue',
    'reset',
    'recordSelected',
    'updateTitle',
    'utilityService.getPropertyFromObject',
    'utilityService.getPropertyFromObjectConcat',
    'utilityService.getPropertyFromObjectMapping',
    'utilityService.runTemplate',
    'utilityService.concatenate',
    'utilityService.getMergedObjectArrayAsArray',
  ].includes(a?.action);
}

export interface LegacyEdge {
  source: string;
  target: LegacyField;
  event: string;
  actions: Legacy[];
}

// Preserve the original definition, including ordered actions, publish maps, roles,
// validation flags and own properties whose values cannot round-trip through JSON.
export class LegacyFormGraph {
  readonly inactiveSubscriptions = new Set<string>();
  readonly validationGaps = new Set<string>();
  readonly transitions = new Map<string, MigrationTransition>();
  readonly outcomes = new Map<string, Pick<MigrationReport['rules'][number], 'status' | 'reason'>>();
  readonly warnings = new Map<string, string>();
  readonly fields = new Map<string, LegacyField>();
  readonly byName = new Map<string, LegacyField[]>();
  readonly byId = new Map<string, LegacyField[]>();
  readonly edges: LegacyEdge[] = [];

  constructor(readonly form: Legacy) {
    this.collect(form.fields, '', false, ['edit', 'view']);
  }

  private collect(fields: Legacy[], parent: string, repeatable: boolean, parentModes: Mode[], rowTemplate = false) {
    if (!Array.isArray(fields)) return;
    fields.forEach((raw, index) => {
      if (!raw || typeof raw !== 'object') return;
      const path = parent + '/fields/' + index;
      const d = raw.definition ?? {};
      const type = [raw.class, raw.compClass].join(' ');
      const modes = legacyModes(raw).filter(mode => parentModes.includes(mode));
      const field: LegacyField = {
        modes,
        textCollection: textCollectionMode(raw),
        path,
        raw,
        name: d.name,
        id: d.id,
        publishesValueUpdate: !!d.publish?.onValueUpdate,
        hasVisibilityCriteria: Object.hasOwn(d, 'visibilityCriteria'),
        rowTemplate,
        repeatableDescendant: repeatable,
        bindings: [],
        shape: legacyShape(raw, type),
        ...(raw.class === 'VocabField' && !d.storeLabelOnly ? { vocabKeys: vocabKeys(d) } : {}),
      };
      this.fields.set(path, field);
      for (const [map, key] of [
        [this.byName, field.name],
        [this.byId, field.id],
      ] as const) {
        if (key) map.set(key, [...(map.get(key) ?? []), field]);
      }
      const criteria = d.visibilityCriteria;
      if ((Array.isArray(criteria) ? criteria : [criteria]).some(mayEmit)) field.publishesValueUpdate = true;
      for (const [source, events] of Object.entries(d.subscribe ?? {})) {
        for (const [event, actions] of Object.entries(events ?? {})) {
          const list = actionList(actions);
          if (list.some(mayEmit)) field.publishesValueUpdate = true;
          this.edges.push({ source, target: field, event, actions: list });
        }
      }
      this.collect(
        d.fields,
        path + '/definition',
        repeatable || /Repeatable/.test(type),
        modes,
        /Repeatable/.test(type)
      );
    });
  }

  arraySource(key: string, target: LegacyField) {
    return key === 'this' ? target.shape === 'array' : this.byName.get(key)?.some(f => f.shape === 'array');
  }

  eventSources(key: string, mode: Mode) {
    return (this.byName.get(key) ?? []).filter(field => field.modes.includes(mode));
  }

  resolve(key: string, mode: Mode) {
    const matches = new Set([...(this.byName.get(key) ?? []), ...(this.byId.get(key) ?? [])]);
    return [...matches].filter(field => field.modes.includes(mode));
  }

  // Resolve at use time so forward references and edit/view pairs use the
  // same index. Keep the publish mapping alongside each outgoing action chain.
  outgoing(source: LegacyField, mode: Mode) {
    return this.edges
      .filter(edge => {
        return (
          edge.target.modes.includes(mode) &&
          (edge.source === 'this' ? edge.target === source : this.eventSources(edge.source, mode).includes(source))
        );
      })
      .map(edge => ({
        ...edge,
        publishFields: source.raw.definition?.publish?.[edge.event]?.fields,
      }));
  }

  diagnostics(mode: Mode) {
    const warnings = new Map<string, string>();
    const dependencies = new Map<LegacyField, LegacyField[]>();
    for (const key of new Set([...this.byName.keys(), ...this.byId.keys()])) {
      if (this.resolve(key, mode).length > 1) warnings.set(mode + ':collision:' + key, 'Ambiguous field name or id');
    }
    for (const { source, target, event } of this.edges) {
      if (source === 'form' || !target.modes.includes(mode)) continue;
      const matches = source === 'this' ? [target] : this.eventSources(source, mode);
      if (matches.length !== 1) {
        warnings.set(
          `${mode}:${target.path}:${source}:${event}`,
          matches.length ? 'Ambiguous source' : 'Unresolved source'
        );
      } else {
        dependencies.set(target, [...(dependencies.get(target) ?? []), matches[0]]);
      }
    }
    const active = new Set<LegacyField>(),
      done = new Set<LegacyField>();
    function visit(field: LegacyField) {
      if (active.has(field)) warnings.set(mode + ':' + field.path, 'Dependency cycle');
      if (done.has(field)) return;
      done.add(field);
      active.add(field);
      for (const source of dependencies.get(field) ?? []) visit(source);
      active.delete(field);
    }
    for (const field of dependencies.keys()) visit(field);
    return warnings;
  }
}

export function migrationReport(
  graph: LegacyFormGraph,
  overrides: MigrationOverrides = { version: 1 },
  redact = false
): MigrationReport {
  const rules: MigrationReport['rules'] = [];
  const warnings = new Map([...graph.diagnostics('edit'), ...graph.diagnostics('view'), ...graph.warnings]);
  for (const field of graph.fields.values()) {
    const { path, raw, bindings, repeatableDescendant } = field;
    const pointer = bindings[0]?.pointer ?? null;
    for (const [prefix, owner] of [
      [path, raw],
      [path + '/definition', raw.definition ?? {}],
    ] as const) {
      function add(
        kind: MigrationReport['rules'][number]['kind'],
        suffix: string,
        value: unknown,
        chain: Legacy[] = [],
        source = ''
      ) {
        const id = prefix + '/' + kind + suffix;
        const action = value as Legacy;
        const outcome = graph.outcomes.get(id);
        const outer = prefix === path && (kind !== 'component' || !!suffix);
        const live = !outer && kind === 'subscribe' && !graph.inactiveSubscriptions.has(id);
        const range = live && adjustsRange(raw, chain, graph.arraySource(source, field));
        const visibility =
          kind === 'visibilityCriteria' ||
          (live &&
            (['setVisibility', 'updateVisibility'].includes(action.action) ||
              action.targetProperty === 'visible' ||
              (action.action === 'setProp' && action.props?.some((p: Legacy) => p?.key === 'visible'))));
        const gap =
          !outer &&
          ((kind === 'component' && graph.validationGaps.has(path)) ||
            range ||
            (live && validationPath(action.targetProperty)) ||
            (outcome?.status !== 'converted' &&
              ((kind === 'visibilityCriteria' &&
                (Array.isArray(action) ? action : [action]).some(c => c === null || validationRisk(c ?? {}))) ||
                (live && validationRisk(action)) ||
                (visibility && /Repeatable/.test([raw.class, raw.compClass].join(' ')) && validatedRows(raw)))));
        rules.push({
          id,
          kind,
          pointer,
          status: 'unsupported',
          ...(redact ? {} : { snippet: JSON.stringify(value, (_, v) => (v === undefined ? '[undefined]' : v)) }),
          reason: !pointer
            ? 'No migrated component'
            : repeatableDescendant
              ? 'Repeatable row scope requires review'
              : 'Behavioural equivalence has not been established',
          ...outcome,
          ...(outer && {
            status: 'unsupported' as const,
            reason: 'Outer ' + (kind === 'component' ? suffix.slice(1) : kind) + ' is not used in v4',
          }),
          ...(gap && { status: 'unsupported' as const, weakensValidation: true as const }),
          ...(range && {
            reason: 'DateTime adjustStartRange raises blank or earlier end dates and sets the picker minimum date.',
          }),
          recipe: outer
            ? 'Remove the ignored outer entry.'
            : range
              ? 'Set dynamic bsFullConfig.minDate and raise blank or earlier end dates to the start date.'
              : live && action.action === 'setRequiredIfDependenciesHaveValue'
                ? 'Restore requiredIfHasValue for ' +
                  (raw.definition?.requiredIfHasValue ?? []).join(', ') +
                  ' and test parent change timing.'
                : !gap && ['converted', 'overridden'].includes(outcome?.status ?? '')
                  ? 'Verify the generated rule against saved records and edit events.'
                  : {
                      component:
                        'Implement an equivalent v5 control or map a supported legacy class in overrides.classes and verify its data model.',
                      subscribe:
                        'Rebuild the ordered actions in a form behaviour and test each event in edit and view.',
                      publish: 'Map the published fields into a JSONata transform and check each subscriber.',
                      visibilityCriteria:
                        'Add a field.visible expression and gate all affected validators at form level.',
                      disabledExpression: 'Add a field.disabled expression and test server validation on save.',
                    }[kind],
        });
      }
      if (prefix === path && graph.outcomes.has(path + '/component')) add('component', '', raw.class);
      if (prefix === path) {
        for (const key of Object.keys(raw)) {
          if (
            ![
              'class',
              'compClass',
              'definition',
              'variableSubstitutionFields',
              'roles',
              'viewOnly',
              'editOnly',
              'needsEditAccess',
              'subscribe',
              'publish',
              'visibilityCriteria',
              'disabledExpression',
            ].includes(key)
          )
            add('component', '/' + key, raw[key]);
        }
      }
      for (const kind of ['visibilityCriteria', 'disabledExpression'] as const) {
        if (Object.hasOwn(owner, kind)) add(kind, '', owner[kind]);
      }
      for (const [event, value] of Object.entries(owner.publish ?? {})) add('publish', '/' + event, value);
      for (const [source, events] of Object.entries(owner.subscribe ?? {})) {
        for (const [event, actions] of Object.entries(events ?? {})) {
          const chain = actionList(actions);
          chain.forEach((action, i) => add('subscribe', `/${source}/${event}/${i}`, action, chain, source));
        }
      }
      if (prefix !== path && Object.hasOwn(owner, 'disabledExpression'))
        warnings.set(
          path + '/disabled',
          warnings.get(path + '/disabled') ?? 'Disabled fields may still block server validation.'
        );
    }
    if (raw.class === 'RecordMetadataRetriever')
      warnings.set(path + '/relatedDisplay', 'Review relatedDisplay for transient display only.');
  }
  for (const [id, resolution] of Object.entries(overrides.validationOverrides ?? {})) {
    const rule = rules.find(r => r.id === id && r.weakensValidation);
    if (!rule) throw Error('Unknown validation gap: ' + id);
    delete rule.weakensValidation;
    rule.status = 'overridden';
    rule.reason = redact ? 'Explicit validation override' : resolution;
    rule.recipe = 'Verify the manual replacement before deployment.';
  }
  for (const id of overrides.acknowledgedWarnings ?? [])
    if (!warnings.has(id)) throw new Error('Unknown warning: ' + id);
  return MigrationReportSchema.parse({
    version: 1,
    minimumVersions: { portal: '5.0.0', sailsNgCommon: '0.2.1' },
    rules,
    warnings: [...warnings].map(([id, message]) => ({
      id,
      message,
      acknowledged: overrides.acknowledgedWarnings?.includes(id) ?? false,
    })),
  });
}
