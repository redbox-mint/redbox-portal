import { inspectLookup, lookupSource } from '@researchdatabox/sails-ng-common';
import type { Inspection, InspectionContext } from './form-config-specialised-inspection.component';

export function inspect({ node, editor }: InspectionContext): Inspection {
  const config = node.definition.component.config ?? {};
  const result = inspectLookup(config, editor.catalog?.lookupProviders);
  const fixed = lookupSource(config).type === 'static';
  const hasFinding = editor.nodeFindings(node).some(finding => finding.code === 'missing-lookup-source');
  return {
    rawLabel: 'Lookup field JSON',
    note: [hasFinding ? undefined : result.unavailable, result.advanced].filter(Boolean).join(' '),
    sections: [
      {
        rows: [
          { label: 'Source', value: result.source ?? 'Custom lookup' },
          { label: 'Shown in suggestions', value: result.shown ?? 'See Advanced' },
          {
            label: 'Stored as the answer',
            value: result.stored ?? 'See Advanced',
            note: result.storedValue ? 'Value comes from ' + result.storedValue + '.' : undefined,
          },
          ...(result.selection ? [{ label: 'Answer entry', value: result.selection, note: result.selectionNote }] : []),
        ],
        itemsTitle: 'Saved fields',
        items: result.mapping?.map(({ key, field }) => key + ' uses ' + (field ?? 'a custom result field')),
      },
      ...(fixed
        ? [
            {
              title: 'Fixed choices',
              ...(Object.hasOwn(config, 'staticOptions')
                ? { pointer: node.pointer + '/component/config/staticOptions' }
                : { detail: 'Add choices in Edit lookup settings.' }),
            },
          ]
        : []),
    ],
  };
}
