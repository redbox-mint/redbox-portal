import { targetOf, writesTo } from './form-config-rule-builder';
import { describeLegacyPredicate, isRule, legacyRulePredicates } from './form-config-rule-edit';
import { standardDisplayLabel } from './form-config-mode-pair';
import { isObject } from './form-config-draft';
import type { Inspection, InspectionContext } from './form-config-specialised-inspection.component';

export function inspect({ node, editor }: InspectionContext): Inspection {
  const paired = editor.inspectionVersions(node);
  const transform = node.definition.overrides?.formModeClasses;
  if (!paired.length && !transform?.view && !transform?.edit)
    return {
      note: editor.nodeFindings(node).some(finding => finding.code === 'broken-edit-view-pair')
        ? 'The Edit and View versions could not be matched to one saved answer. Check the findings and the original settings in Advanced.'
        : 'This field uses its standard display.',
      sections: [],
      rawLabel: 'Field JSON',
    };
  const modes = editor
    .effectiveModes(node.definition.constraints)
    .filter(mode =>
      editor.lineage(node).every(part => editor.effectiveModes(part.definition.constraints).includes(mode))
    );
  const versions = paired.length
    ? ['edit', 'view'].map(mode => paired.find(version => version.mode === mode)!)
    : modes.map(mode => ({ node, mode }));
  const sourceCaptions = {
    allNodes: editor.allNodes,
    arrangementLabel: (source: InspectionContext['node']) => {
      const label = editor.arrangementLabel(source);
      return label.endsWith('?') ? '“' + label + '”' : label;
    },
  };
  const sections = versions.map(({ node: version, mode }) => {
    const source = version.definition.component.class;
    const invalid = editor
      .nodeFindings(version)
      .some(
        finding =>
          finding.code === 'invalid-mode-transform' &&
          (finding.pointer.includes('/formModeClasses/' + mode) || finding.pointer.endsWith('/formModeClasses'))
      );
    const presentation = invalid ? undefined : editor.presentations?.[version.pointer]?.[mode as 'edit' | 'view'];
    const override = version.definition.overrides?.formModeClasses?.[mode as 'edit' | 'view'];
    const preset = mode === 'view' ? standardDisplayLabel(override) : undefined;
    const configured = isObject(override) && typeof override['component'] === 'string' ? override['component'] : source;
    const component = presentation?.component ?? configured;
    const rules = (version.definition.expressions ?? []).filter(rule => writesTo(rule, 'show-when'));
    const targets = new Set(rules.map(targetOf));
    const contentTemplate =
      component !== source &&
      (presentation ? !!presentation.template : isObject(override) && typeof override['template'] === 'string');
    const needsContent = contentTemplate && version.definition.layout?.config?.visible === false;
    const rule = rules[0];
    // Several Event rules can apply the same visibility test when different answers change.
    const predicates =
      isRule(rule) &&
      typeof rule.config['template'] === 'string' &&
      !rule.config['template'].trim().startsWith('$not(') &&
      rules.every(
        other =>
          isRule(other) &&
          other.config['conditionKind'] === 'jsonpointer' &&
          other.config['template'] === rule.config['template'] &&
          !other.config['operation']
      )
        ? legacyRulePredicates(rule)
        : [];
    const note = predicates.length
      ? 'Shown only when ' +
        predicates.map(predicate => describeLegacyPredicate(predicate, sourceCaptions)).join(' and ') +
        '.'
      : rules.length
        ? 'Shown or hidden by this field’s rules.'
        : needsContent
          ? 'Shown only when this field has saved content.'
          : undefined;
    return {
      title: mode === 'edit' ? 'Edit' : 'View',
      pointer: version.pointer,
      rows: [
        ...(editor.arrangementLabel(version) !== editor.arrangementLabel(node)
          ? [{ label: 'Field', value: editor.arrangementLabel(version) }]
          : []),
        {
          label: 'Presentation',
          value: invalid
            ? 'Invalid settings'
            : (preset ??
              (contentTemplate
                ? 'Custom View display (template)'
                : component === 'ContentComponent' && source !== component
                  ? 'Read-only display'
                  : (editor.catalogItem(component)?.displayName ?? component))),
        },
        {
          label: 'Access',
          value: editor.accessSummary(version, undefined, {
            component: contentTemplate || targets.has('field.visible') || targets.has('component.visible'),
            layout: needsContent || targets.has('field.visible') || targets.has('layout.visible'),
            conditional: !!note,
          }),
          note,
          rules: rules.length ? version : undefined,
        },
      ],
      detail: !presentation
        ? undefined
        : contentTemplate && !preset
          ? 'Uses a custom View template.'
          : version.definition.expressions?.length
            ? 'This version has field rules.'
            : 'Uses the configured presentation.',
    };
  });
  return {
    note: paired.length
      ? 'These versions share one saved answer.'
      : modes.length === 1
        ? modes[0] === 'view'
          ? 'View only'
          : 'Edit only'
        : transform?.view
          ? 'This field has a separate View presentation.'
          : undefined,
    sections,
  };
}
