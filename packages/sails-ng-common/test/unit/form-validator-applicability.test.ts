import { match, strictEqual } from 'node:assert/strict';
import {
  validatorApplicability,
  validatorEditableDefinition,
} from '../../src/validation/form-validator-applicability.js';

describe('validator applicability', () => {
  const field = (className: string, config: Record<string, unknown> = {}) => ({
    component: { class: className, config },
  });
  const text = field('SimpleInputComponent', { visible: false, disabled: true });
  const isInput = (node: { component?: unknown }) =>
    (node.component as { class?: string } | undefined)?.class === 'SimpleInputComponent';

  it('keeps conditionally displayed controls editable and restricts checkbox and text rules by value shape', () => {
    strictEqual(validatorEditableDefinition(text), true);
    strictEqual(validatorEditableDefinition({ ...text, constraints: { allowModes: ['view'] } }), false);
    match(validatorApplicability('requiredTrue', text, isInput)!, /yes\/no/);
    strictEqual(
      validatorApplicability('requiredTrue', field('CheckboxInputComponent', { booleanMode: true }), isInput),
      undefined
    );
    match(validatorApplicability('email', field('SimpleInputComponent', { type: 'number' }), isInput)!, /stores text/);
  });

  it('requires comparable child fields for Different values and a list of values for combined length', () => {
    const group = field('GroupComponent', {
      componentDefinitions: [
        { ...text, name: 'one' },
        { ...text, name: 'two' },
      ],
    });
    strictEqual(validatorApplicability('different-values', group, isInput), undefined);
    match(validatorApplicability('different-values', field('GroupComponent'), isInput)!, /two editable/);
    match(validatorApplicability('aggregateMaxLength', group, isInput)!, /repeatable/);
    strictEqual(
      validatorApplicability('aggregateMaxLength', field('RepeatableComponent', { elementTemplate: group }), isInput),
      undefined
    );
  });
});
