import { jsonataEvaluateFunc } from '@researchdatabox/sails-ng-common';
import {
  changeSuffix,
  newStep,
  readLiteral,
  readMapping,
  structuredBehaviour,
  triggerKind,
  writeMapping,
} from './form-config-behaviour-pipeline';

describe('Structured behaviour authoring', () => {
  it('round trips typed choice mappings and the explicit default', () => {
    const table = {
      entries: [
        { code: 'arc', value: '001' },
        { code: 'nhmrc', value: 'NH-002' },
      ],
      fallback: '',
    };
    const source = 'value = "arc" ? "001" : value = "nhmrc" ? "NH-002" : ""';
    expect(writeMapping(table)).toBe(source);
    expect(readMapping(source)).toEqual(table);
    const lists = {
      entries: [
        { code: true, value: ['a', 'b'] },
        { code: false, value: [] },
      ],
      fallback: ['c'],
    };
    expect(readMapping(writeMapping(lists))).toEqual(lists);
    expect(readMapping(source + ' + 1')).toBeUndefined();
    expect(readLiteral('"001"')).toBe('001');
    expect(readLiteral('1')).toBe(1);
    expect(readLiteral('true')).toBeTrue();
  });

  describe('checkbox-list mapping', () => {
    const table = {
      entries: [
        { code: 'arc', value: 'ARC-001' },
        { code: 'nhmrc', value: 'NH-002' },
      ],
      fallback: '',
      multiple: true as const,
    };
    const formula = writeMapping(table);

    it('round trips the guarded membership formula and leaves scalar formulas intact', () => {
      expect(formula).toBe(
        '($type(value) = "array" and "arc" in value) ? "ARC-001" : ' +
          '($type(value) = "array" and "nhmrc" in value) ? "NH-002" : ""'
      );
      expect(readMapping(formula)).toEqual(table);
      const legacy = writeMapping({ entries: table.entries, fallback: table.fallback });
      expect(writeMapping(readMapping(legacy)!)).toBe(legacy);
      expect(readMapping(formula.replace(' in value)', '  in value)'))).toBeUndefined();
    });

    const evaluate = jsonataEvaluateFunc(formula);
    it('matches one checked answer', async () => {
      expect(await evaluate({ value: ['nhmrc'] })).toBe('NH-002');
    });
    it('uses the first mapping when several inputs match, regardless of selection order', async () => {
      expect(await evaluate({ value: ['nhmrc', 'arc'] })).toBe('ARC-001');
    });
    it('uses the default with no match or a value that is not a list', async () => {
      expect(await evaluate({ value: ['other'] })).toBe('');
      expect(await evaluate({ value: 'arc' })).toBe('');
      expect(await evaluate({})).toBe('');
    });
    it('clears the answer when the last selection is unchecked', async () => {
      expect(await evaluate({ value: ['arc'] })).toBe('ARC-001');
      expect(await evaluate({ value: [] })).toBe('');
    });
  });

  it('keeps legacy opening and change triggers in Advanced', () => {
    const trigger = { conditionKind: 'jsonpointer', condition: '/source' + changeSuffix };
    expect(triggerKind(trigger)).toBe('advanced');
    expect(triggerKind({ ...trigger, runOnFormReady: false })).toBe('change');
    expect(triggerKind({ ...trigger, runOnFormReady: true })).toBe('advanced');
    expect(triggerKind({ ...trigger, condition: '::form.definition.ready', runOnFormReady: true })).toBe('ready');
  });

  it('requires Raw JSON for unknown nested settings and inherited target paths', () => {
    const entry = { fieldPath: '/field', fieldPathKind: 'componentJsonPointer', target: 'field.visible', value: true };
    const behaviour = (config: unknown) => ({ actions: [{ type: 'setUIProperties', config }] });
    expect(structuredBehaviour(behaviour({ properties: [entry] }))).toBeTrue();
    expect(structuredBehaviour(behaviour({ properties: [{ ...entry, extension: true }] }))).toBeFalse();
    expect(
      structuredBehaviour(behaviour({ fieldPath: '/field', properties: [{ target: 'field.visible', value: true }] }))
    ).toBeFalse();
    expect(structuredBehaviour({ processors: [newStep('fetchMetadata')], extra: false })).toBeFalse();
  });
});
