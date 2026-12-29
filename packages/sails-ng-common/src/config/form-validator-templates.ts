export type FormValidatorTemplate = 'date-order' | 'presence-any' | 'presence-all';

export const formValidatorTemplateNames: Record<FormValidatorTemplate, string> = {
  'date-order': 'End date after Start date',
  'presence-any': 'At least one answer',
  'presence-all': 'All selected answers',
};

const readAnswer =
  '$read := function($path) { $reduce($path, function($parent, $key) { $lookup($parent, $key) }, $) }; ';
// Calendar days can arrive as dates or ISO timestamps. Check the actual date
// components without $toMillis, which throws on invalid input.
const dateOrder = String.raw`$blank := function($v) { $not($exists($v)) or $v = null or ($type($v) = 'string' and $not($contains($v, /\S/))) }; $text := function($v) { $replace($trim($string($v)), /^"|"$/, '') }; $day := function($v) { $substring($text($v), 0, 10) }; $valid := function($v) { ($t := $text($v); $contains($t, /^[0-9]{4}-[0-9]{2}-[0-9]{2}(T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]+)?)?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])?)?$/) ? ($y := $number($substring($t, 0, 4)); $m := $number($substring($t, 5, 2)); $d := $number($substring($t, 8, 2)); $leap := $y % 4 = 0 and ($y % 100 != 0 or $y % 400 = 0); $m >= 1 and $m <= 12 and $d >= 1 and $d <= [31, $leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][$m - 1]) : false) }; $s := $read($paths[0]); $e := $read($paths[1]); ($blank($s) or $valid($s)) and ($blank($e) or $valid($e)) and ($blank($s) or $blank($e) or $day($e) > $day($s))`;
const presence = String.raw`$present := function($path) { ($v := $read($path); $type($v) = 'string' ? $contains($v, /\S/) : false) }; `;
const presentCount = '$sum([$map($paths, function($path) { $present($path) ? 1 : 0 })])';
const legacyPresentCount = '$count($filter($paths, $present))';

export function formValidatorTemplateExpression(
  kind: FormValidatorTemplate,
  paths: readonly (readonly string[])[],
): string {
  const check =
    kind === 'date-order'
      ? dateOrder
      : presence + presentCount + (kind === 'presence-any' ? ' > 0' : ' = $count($paths)');
  return '($paths := ' + JSON.stringify(paths) + '; ' + readAnswer + check + ')';
}

export function recogniseFormValidatorTemplate(
  expression: unknown,
): { kind: FormValidatorTemplate; paths: string[][] } | undefined {
  if (typeof expression !== 'string' || !expression.startsWith('($paths := ')) return;
  const end = expression.indexOf('; ' + readAnswer);
  if (end === -1) return;
  let paths: unknown;
  try {
    paths = JSON.parse(expression.slice('($paths := '.length, end));
  } catch {
    return;
  }
  if (
    !Array.isArray(paths) ||
    !paths.length ||
    !paths.every(
      (path) => Array.isArray(path) && path.length && path.every((part) => typeof part === 'string' && part.length),
    )
  )
    return;
  for (const kind of Object.keys(formValidatorTemplateNames) as FormValidatorTemplate[]) {
    const generated = formValidatorTemplateExpression(kind, paths);
    if (
      (kind !== 'date-order' || paths.length === 2) &&
      (generated === expression ||
        (kind !== 'date-order' && generated.replace(presentCount, legacyPresentCount) === expression))
    )
      return { kind, paths };
  }
  return undefined;
}

/** Compile older generated presence checks with the same counting semantics as newly authored checks. */
export function currentFormValidatorExpression(expression: string): string {
  if (!expression.includes(legacyPresentCount)) return expression;
  const template = recogniseFormValidatorTemplate(expression);
  return template ? formValidatorTemplateExpression(template.kind, template.paths) : expression;
}
