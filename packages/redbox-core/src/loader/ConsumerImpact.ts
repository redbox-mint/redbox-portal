import type { Document } from 'mongodb';
import type { UpgradeRule } from './ReviewedUpgrade';

// v4 accepted these two plural collection names. Other model identities
// must match exactly. Resolving an alias does not authorize a stored edit.
export function legacyQueryCollection<T>(name: T): T | 'record' | 'user' {
  return name === 'records' ? 'record' : name === 'users' ? 'user' : name;
}

const paths = ['metaMetadata.type', 'workflow.stage', 'metaMetadata.form', 'metaMetadata.packageType'];

function values(rule: UpgradeRule, side: 'from' | 'to') {
  return [
    ...rule[side],
    side === 'to' ? (rule.destination?.packageType ?? rule.sourcePackageType) : rule.sourcePackageType,
  ];
}

// Scope the whole conjunction on each side separately. Already-published rows
// must remain in scope on restart. Unknown package types cannot prove exclusion.
export function consumerImpact(
  criteria: Document,
  rules: UpgradeRule[],
  config: {
    queryParams?: Record<string, { path: string }>;
    brandIdFieldPath?: string;
    relatedRecordFilters?: { localField: string }[];
  } = {}
) {
  // NamedQueryService binds parameters by path (including dotted keys),
  // removes ignored filters and flattens nested criteria before execution.
  // A placeholder cannot prove exclusion or be rewritten as a literal.
  const bindings = new Set(Object.values(config.queryParams ?? {}).map(p => p.path));
  if (config.brandIdFieldPath) bindings.add(config.brandIdFieldPath);
  for (const filter of config.relatedRecordFilters ?? []) bindings.add(filter.localField);
  const dynamic = new Set(
    paths.filter(path => {
      const value = criteria[path];
      const [root, field] = path.split('.');
      return (
        bindings.has(path) ||
        bindings.has(root) ||
        (criteria[root] && Object.hasOwn(criteria[root], field)) ||
        (typeof value === 'string' && (!value.trim() || /<%|\$\{|\{\{/.test(value)))
      );
    })
  );

  const matches = (rule: UpgradeRule, side: 'from' | 'to') =>
    values(rule, side).every((value, i) => {
      const filter = criteria[paths[i]];
      return dynamic.has(paths[i]) || !value || typeof filter !== 'string' || filter === value;
    });
  const relevant = rules.filter(rule => rule.moves.length || rule.from.some((v, i) => v !== rule.to[i]));
  const prior = relevant.filter(rule => matches(rule, 'from'));
  const affected = relevant.some(rule => prior.includes(rule) || matches(rule, 'to'))
    ? rules.filter(rule => matches(rule, 'from') || matches(rule, 'to'))
    : [];
  const replacements = new Map<string, string>();
  if (affected.length) {
    // Complex predicates cannot safely be rewritten as literal equality.
    if (Object.keys(criteria).some(k => k.startsWith('$') || ['metaMetadata', 'workflow'].includes(k))) throw Error();
    paths.forEach((path, i) => {
      if (dynamic.has(path) || criteria[path] == null) return;
      if (typeof criteria[path] !== 'string') throw Error();
      if (!prior.length) return;
      const targets = new Set(rules.filter(r => matches(r, 'from')).map(r => values(r, 'to')[i] ?? criteria[path]));
      if (targets.size !== 1) throw Error();
      const [target] = targets;
      if (target !== criteria[path]) replacements.set(path, target);
    });
  }
  return { affected, replacements };
}
