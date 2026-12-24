import type { NamedQueryDefinition } from '@researchdatabox/sails-ng-common';
import type { VocabQuery } from '../../config/vocab.config';
import { graphqlDiagnostic, type ValidatedGraphqlNamedQuery } from './graphql-validation';

/** Check the keys buildNamedQueryParamMap supplies, without needing a live user or search. */
export function inspectLookupBindings(
  alias: Pick<VocabQuery, 'queryField' | 'userQueryFields'>,
  definition: NamedQueryDefinition,
  prepared?: ValidatedGraphqlNamedQuery
) {
  const supplied = new Set<string>();
  if (alias.queryField?.type === 'text') supplied.add(alias.queryField.property);
  for (const field of alias.userQueryFields ?? []) supplied.add(field.property);
  const issue = (code: string, message: string) => graphqlDiagnostic(code, 'queryId', message, true);
  if (definition.source !== 'graphql') {
    // setParamsInQuery checks required before applying whenUndefined defaults.
    return Object.entries(definition.queryParams ?? {}).flatMap(([name, param]) =>
      param?.required === true && !supplied.has(name)
        ? [issue('LOOKUP_PARAMETER_REQUIRED', `${name} is a required parameter`)] : []
    );
  }

  const declared = new Set<string>();
  const errors = [];
  for (const [name, binding] of Object.entries(definition.graphql.variables)) {
    if (binding.ownership !== 'consumer') continue;
    declared.add(binding.parameter);
    const operationDefault = prepared?.operation.variableDefinitions?.find(v => v.variable.name.value === name)?.defaultValue;
    if (binding.required && !supplied.has(binding.parameter) && !Object.hasOwn(binding, 'defaultValue') && !operationDefault) {
      errors.push(issue('INVALID_GRAPHQL_PARAMETER', `${binding.parameter} is a required parameter`));
    }
  }
  for (const name of supplied) {
    if (!declared.has(name)) errors.push(issue('INVALID_GRAPHQL_PARAMETER', `Undeclared lookup parameter: ${name}`));
  }
  return errors;
}
