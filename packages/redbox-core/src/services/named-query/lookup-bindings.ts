import { parse, Visitor } from 'handlebars';
import { toPath } from 'lodash';
import type { NamedQueryDefinition } from '@researchdatabox/sails-ng-common';
import type { VocabQuery } from '../../config/vocab.config';
import { graphqlDiagnostic, type ValidatedGraphqlNamedQuery } from './graphql-validation';

// Undefined means the template may consume additional keys. Never execute a
// helper to discover them, or infer an unused binding from incomplete analysis.
function templateParameters(template: string): Set<string> | undefined {
  const names = new Set<string>();
  let complete = true;
  function collect(parts: string[]) {
    if (!parts.length || (parts[0] === 'paramMap' && !parts[1])) complete = false;
    else if (parts[0] === 'paramMap') names.add(parts[1]);
  }
  if (!template.includes('{{')) {
    collect(toPath(template));
    return complete ? names : undefined;
  }

  // Contexts and lexical block parameters carry paths relative to the root.
  const contexts: string[][] = [[]];
  let aliases = new Map<string, string[]>();
  function resolve(path: hbs.AST.PathExpression): string[] {
    const [first, ...rest] = path.parts;
    if (path.data) return first === 'root' ? rest : ['@data'];
    if (!path.depth && !/^(this[./]|\.\/)/.test(path.original) && aliases.has(first)) {
      return [...aliases.get(first)!, ...rest];
    }
    const context = contexts[contexts.length - 1 - path.depth];
    if (!context) complete = false;
    return [...(context ?? []), ...path.parts];
  }

  const visitor = new Visitor();
  visitor.PathExpression = path => collect(resolve(path));
  visitor.PartialStatement = visitor.PartialBlockStatement = () => { complete = false; };
  visitor.MustacheStatement = visitor.SubExpression = (node: hbs.AST.MustacheStatement | hbs.AST.SubExpression) => {
    const [target, key] = node.params;
    if ('original' in node.path && node.path.original === 'lookup' && target?.type === 'PathExpression') {
      const base = resolve(target as hbs.AST.PathExpression);
      if (key?.type === 'StringLiteral') collect([...base, (key as hbs.AST.StringLiteral).value]);
      else {
        collect(base);
        visitor.accept(key);
      }
    } else if (node.params.length || node.hash) {
      visitor.acceptArray(node.params);
    } else {
      visitor.accept(node.path);
    }
    visitor.accept(node.hash);
  };
  visitor.BlockStatement = node => {
    const helper = node.path.original;
    const target = node.params[0];
    visitor.accept(node.hash);
    if (helper === 'if' || helper === 'unless') {
      visitor.acceptArray(node.params);
      visitor.accept(node.program);
    } else if (helper === 'with' && target?.type === 'PathExpression') {
      const context = resolve(target as hbs.AST.PathExpression);
      if (context.length > 1) collect(context);
      const previous = aliases;
      aliases = new Map(previous);
      const alias = node.program?.blockParams?.[0];
      if (alias) aliases.set(alias, context);
      contexts.push(context);
      visitor.accept(node.program);
      contexts.pop();
      aliases = previous;
    } else {
      // Iteration and custom blocks can expose arbitrary keys or change scope.
      complete = false;
    }
    visitor.accept(node.inverse);
  };
  visitor.accept(parse(template));
  return complete ? names : undefined;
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
  let complete = true;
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
          const keys = templateParameters(param.template);
          if (!keys) complete = false;
          else for (const key of keys) declared.add(key);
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
  if (!complete) return errors;
  const unknownCode = definition.source === 'graphql' ? 'INVALID_GRAPHQL_PARAMETER' : 'LOOKUP_PARAMETER_UNKNOWN';
  for (const name of supplied) {
    if (!declared.has(name)) errors.push(issue(unknownCode, `Undeclared lookup parameter: ${name}`));
  }
  return errors;
}
