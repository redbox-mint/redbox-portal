import { parse, Visitor } from 'handlebars';
import { toPath } from 'lodash';
import type { NamedQueryDefinition } from '@researchdatabox/sails-ng-common';
import type { VocabQuery } from '../../config/vocab.config';
import { graphqlDiagnostic, type ValidatedGraphqlNamedQuery } from './graphql-validation';

// NamedQueryService.runTemplate uses lodash paths or Handlebars. Inspect the
// syntax without running helpers or treating comments and literal text as input.
function templateParameters(template: string): Set<string> {
  const names = new Set<string>();
  const collect = ([root, key]: string[]) => {
    if (root === 'paramMap' && key) names.add(key);
  };
  if (!template.includes('{{')) {
    collect(toPath(template));
    return names;
  }
  const visitor = new Visitor();
  visitor.PathExpression = path => collect(path.data && path.parts[0] === 'root' ? path.parts.slice(1) : path.parts);
  // The built-in lookup helper also accepts a literal key, including in subexpressions.
  const lookup = ({ path, params }: Parameters<Visitor['MustacheStatement']>[0] | Parameters<Visitor['SubExpression']>[0]) => {
    if (path.type !== 'PathExpression' || !('original' in path) || path.original !== 'lookup') return;
    const [map, key] = params;
    if (map?.type === 'PathExpression' && 'original' in map && map.original === 'paramMap' &&
        key?.type === 'StringLiteral' && 'value' in key && typeof key.value === 'string') names.add(key.value);
  };
  visitor.MustacheStatement = node => {
    lookup(node);
    Visitor.prototype.MustacheStatement.call(visitor, node);
  };
  visitor.SubExpression = node => {
    lookup(node);
    Visitor.prototype.SubExpression.call(visitor, node);
  };
  visitor.accept(parse(template));
  return names;
}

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
  const declared = new Set<string>();
  const errors = [];
  if (definition.source !== 'graphql') {
    for (const [name, param] of Object.entries(definition.queryParams ?? {})) {
      declared.add(name);
      // setParamsInQuery checks required before defaults and skips ignored templates.
      if (!supplied.has(name)) {
        if (param?.required === true) errors.push(issue('LOOKUP_PARAMETER_REQUIRED', `${name} is a required parameter`));
        if (param?.whenUndefined === 'ignore') continue;
      }
      if (param?.template) {
        try {
          for (const key of templateParameters(param.template)) declared.add(key);
        } catch {
          errors.push(issue('LOOKUP_QUERY_INVALID', `Invalid template for parameter: ${name}`));
        }
      }
    }
  } else {
    for (const [name, binding] of Object.entries(definition.graphql.variables)) {
      if (binding.ownership !== 'consumer') continue;
      declared.add(binding.parameter);
      const operationDefault = prepared?.operation.variableDefinitions?.find(v => v.variable.name.value === name)?.defaultValue;
      if (binding.required && !supplied.has(binding.parameter) && !Object.hasOwn(binding, 'defaultValue') && !operationDefault) {
        errors.push(issue('INVALID_GRAPHQL_PARAMETER', `${binding.parameter} is a required parameter`));
      }
    }
  }
  const unknownCode = definition.source === 'graphql' ? 'INVALID_GRAPHQL_PARAMETER' : 'LOOKUP_PARAMETER_UNKNOWN';
  for (const name of supplied) {
    if (!declared.has(name)) errors.push(issue(unknownCode, `Undeclared lookup parameter: ${name}`));
  }
  return errors;
}
