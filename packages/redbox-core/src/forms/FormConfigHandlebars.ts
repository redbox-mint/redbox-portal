import { handlebarsInstance, normaliseVisual } from '@researchdatabox/sails-ng-common';

export type TemplateNameProblem = { kind: 'helper' | 'partial'; name: string; suggestion?: string };

/**
 * Group and repeatable View overrides receive the raw answer. Check what the
 * same template renders with representative text and with the saved fields.
 */
export function lookupTemplateShapeIssue(
  template: string,
  childPath: readonly string[],
  list: boolean,
  fields: Record<string, string> | undefined,
  sourceType: string,
): 'prints-object' | 'needs-object' | undefined {
  const example = 'ReDBox example answer';
  const object =
    fields && Object.keys(fields).length
      ? Object.fromEntries(
          Object.entries(fields).map(([key, path]) => [key, path === 'sourceType' ? sourceType : example]),
        )
      : { label: example, value: example, sourceType };
  try {
    const render = handlebarsInstance().compile(normaliseVisual(template));
    const withAnswer = (answer: unknown) =>
      render({
        content: childPath.reduceRight<unknown>((value, key) => ({ [key]: value }), list ? [answer] : answer),
      });
    const objectDisplay = withAnswer(object);
    const textDisplay = withAnswer(example);
    if (fields && objectDisplay.includes('[object Object]') && !textDisplay.includes('[object Object]'))
      return 'prints-object';
    if (!fields && objectDisplay.includes(example) && textDisplay === withAnswer(undefined)) return 'needs-object';
  } catch {
    // The template checker reports invalid templates at the authored setting.
  }
  return undefined;
}

function closestName(name: string, choices: Iterable<string>): string | undefined {
  let closest: string | undefined;
  let completion: string | undefined;
  let distance = 4;
  const left = name.toLowerCase();
  for (const choice of choices) {
    const right = choice.toLowerCase();
    if (left.length >= 4 && right.startsWith(left) && (!completion || choice.length < completion.length))
      completion = choice;
    if (Math.abs(left.length - right.length) >= distance) continue;
    let row = Array.from({ length: right.length + 1 }, (_, index) => index);
    for (let i = 0; i < left.length; i++) {
      const previous = row;
      row = [i + 1];
      for (let j = 0; j < right.length; j++) {
        row.push(Math.min(previous[j + 1] + 1, row[j] + 1, previous[j] + Number(left[i] !== right[j])));
      }
    }
    if (row[right.length] < distance) {
      closest = choice;
      distance = row[right.length];
    }
  }
  return closest ?? completion;
}

export function checkHandlebarsTemplate(value: unknown): TemplateNameProblem[] {
  const runtime = handlebarsInstance();
  const ast = runtime.parse(normaliseVisual(value));
  runtime.precompile(ast);
  const helpers = new Set(Object.keys(runtime.helpers));
  const problems = new Map<string, TemplateNameProblem>();
  function missing(kind: TemplateNameProblem['kind'], name: string, available: ReadonlySet<string>): void {
    if (!available.has(name)) {
      const key = kind + '/' + name;
      if (!problems.has(key)) problems.set(key, { kind, name, suggestion: closestName(name, available) });
    }
  }

  function visit(candidate: unknown, partials: ReadonlySet<string>): void {
    if (!candidate || typeof candidate !== 'object') return;
    const node = candidate as hbs.AST.Node;
    if (node.type === 'Program') {
      const scoped = new Set(partials);
      for (const entry of (node as hbs.AST.Program).body) {
        if (entry.type !== 'DecoratorBlock') continue;
        const { path, params } = entry as hbs.AST.DecoratorBlock;
        const parameter = params[0] as hbs.AST.StringLiteral | undefined;
        if (path.original === 'inline' && parameter?.type === 'StringLiteral') scoped.add(parameter.value);
      }
      partials = scoped;
    }
    if (node.type === 'PartialStatement') {
      const target = (node as hbs.AST.PartialStatement).name;
      const name = target.type === 'SubExpression' ? undefined : (target as hbs.AST.PathExpression).original;
      if (name !== undefined) missing('partial', name, partials);
    }
    if (node.type === 'MustacheStatement' || node.type === 'BlockStatement' || node.type === 'SubExpression') {
      const call = node as hbs.AST.MustacheStatement;
      // Bare paths, including block sections, can resolve to values at runtime.
      if (node.type === 'SubExpression' || call.params.length || call.hash?.pairs.length) {
        const name = String((call.path as hbs.AST.PathExpression).original);
        missing('helper', name, helpers);
      }
    }
    for (const [key, child] of Object.entries(candidate)) {
      if (key === 'loc') continue;
      const scope =
        node.type === 'PartialBlockStatement' && key === 'program'
          ? new Set([...partials, '@partial-block'])
          : partials;
      for (const entry of Array.isArray(child) ? child : [child]) visit(entry, scope);
    }
  }

  visit(ast, new Set(Object.keys(runtime.partials)));
  return [...problems.values()];
}
