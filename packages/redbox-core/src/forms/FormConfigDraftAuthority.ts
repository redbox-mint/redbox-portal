import {
  jsonataCompile,
  fieldSettingName,
  type FormBehaviourConfigFrame,
  type FormConfigOutline,
  type FormModesConfig,
  type ILogger,
  type TemplateCompileInput,
} from '@researchdatabox/sails-ng-common';
import { TemplateFormConfigVisitor, type RuleTemplateCompileInput } from '../visitor/template.visitor';
import { formObject, formPointerKey, walkFormConfig, type FormConfigFinding } from './FormConfigLint';
import { ruleCompileFinding } from './FormConfigRules';
import { formSchemaProblems } from './FormConfigSchema';
import { checkHandlebarsTemplate, type TemplateNameProblem } from './FormConfigHandlebars';

type Translate = (key: string) => string | undefined;

function read(root: unknown, pointer: string): unknown {
  return pointer
    .split('/')
    .slice(1)
    .reduce<unknown>((value, key) => {
      const name = key.replaceAll('~1', '/').replaceAll('~0', '~');
      return value && typeof value === 'object' && Object.hasOwn(value, name) ? Reflect.get(value, name) : undefined;
    }, root);
}

export function draftFieldCaption(node: unknown, translate: Translate, fallback: string): string {
  if (!formObject(node)) return fallback;
  const layout = formObject(node.layout) ? node.layout.config : undefined;
  const component = formObject(node.component) ? node.component.config : undefined;
  const label = (formObject(layout) && layout.label) || (formObject(component) && component.label);
  if (formObject(node.component) && node.component.class === 'PDFListComponent' && (!label || label === 'pdf'))
    return 'PDF history';
  if (typeof label === 'string' && label.trim()) return translate(label) ?? label;
  return typeof node.name === 'string' && node.name.trim() ? node.name : fallback;
}

const componentRuntimeSetting =
  /^\/(?:component\/config\/(?:template|fileNameTemplate|labelTemplate|redirectLocation|dateFormat|bsFullConfig\/dateInputFormat|options|restrictions\/allowedFileTypes(?:\/\d+)?)|overrides\/(?:replaceName|formModeClasses\/(?:edit|view)\/template)|model\/config\/validators\/\d+(?:\/config\/validators\/\d+)*\/message)$/;
const behaviourRuntimeSetting =
  /^\/behaviours(?:\/\d+(?:\/(?:condition|conditionKind|(?:actions|processors|onError)(?:\/\d+(?:\/(?:type|config(?:\/(?:fieldPath|valueTemplate|template))?))?)?))?)?$/;

function settingName(pointer: string): string {
  const name = (pointer.split('/').at(-1) ?? '').replaceAll('~1', '/').replaceAll('~0', '~');
  return fieldSettingName(name);
}

function behaviourLocation(configuration: unknown, pointer: string): string {
  const [, , index, section, step] = pointer.split('/');
  const caption = { condition: 'When', actions: 'Do', processors: 'Process', onError: 'On error' }[section] ?? '';
  const behaviour = read(configuration, '/behaviours/' + index);
  const name =
    formObject(behaviour) && typeof behaviour.name === 'string' && behaviour.name.trim()
      ? behaviour.name
      : 'Behaviour ' + (Number(index) + 1);
  return (
    '“' +
    name +
    '”' +
    (caption ? ' · ' + caption : '') +
    (/^\d+$/.test(step ?? '') ? ' · Step ' + (Number(step) + 1) : '')
  );
}

export function draftSchemaFindings(
  configuration: unknown,
  translate: Translate,
  existing: FormConfigFinding[],
): FormConfigFinding[] {
  const nodes: Array<[string, Record<string, unknown>]> = [];
  if (formObject(configuration))
    walkFormConfig(configuration, (node, at) => {
      if (at) nodes.push([at, node]);
    });
  return formSchemaProblems(configuration).flatMap<FormConfigFinding>(({ pointer, expected, kind }) => {
    if (existing.some((finding) => finding.pointer === pointer && finding.severity === 'error')) return [];
    const location = nodes.findLast(([at]) => pointer === at || pointer.startsWith(at + '/'));
    const validator = /^\/validators\/(\d+)\/(targetField|message)$/.exec(pointer);
    // The schema documents all settings. Only types the runtime relies on are blockers.
    const severity =
      behaviourRuntimeSetting.test(pointer) ||
      (kind === 'type' && (validator || (location && componentRuntimeSetting.test(pointer.slice(location[0].length)))))
        ? 'error'
        : 'warning';
    const base = { pointer, severity, code: 'invalid-draft-setting' } as const;
    const setting = settingName(pointer);
    if (pointer === '/behaviours') return [{ ...base, message: 'Enter a list of behaviours in form JSON.' }];
    if (pointer.startsWith('/behaviours/')) {
      const message =
        expected === 'a list'
          ? 'needs a list of steps.'
          : /^\d+$/.test(setting)
            ? 'needs ' + expected + '.'
            : 'needs ' + expected + ' for ' + setting + '.';
      return [
        {
          ...base,
          owner: pointer.split('/').slice(0, 3).join('/'),
          message: behaviourLocation(configuration, pointer) + ' ' + message,
        },
      ];
    }
    if (validator) {
      const index = validator[1];
      const checkLabel =
        existing.find((finding) => finding.checkLabel && finding.pointer.startsWith('/validators/' + index + '/'))
          ?.checkLabel ?? 'Form-level validator (check ' + (Number(index) + 1) + ')';
      const reason = validator[2] === 'message' ? 'needs a text message.' : 'has an error location that isn’t a field.';
      return [{ ...base, checkLabel, code: 'invalid-validator-setting', message: '“' + checkLabel + '” ' + reason }];
    }
    const mode = /\/formModeClasses\/(edit|view)(?:\/|$)/.exec(pointer)?.[1] as FormModesConfig | undefined;
    const caption = location ? draftFieldCaption(location[1], translate, 'this field') : undefined;
    const message =
      (caption ? 'In “' + caption + '”, enter ' : 'Enter ') +
      expected +
      (setting && !/^\d+$/.test(setting) ? ' for ' + setting + '.' : ' for this entry.');
    return [
      {
        ...base,
        ...(location && { owner: location[0] }),
        ...(mode && severity === 'error' && { mode, code: 'invalid-mode-transform' }),
        message,
      },
    ];
  });
}

/** Memoized across role projections of a single draft. */
export function draftCompiler(): (entry: TemplateCompileInput) => readonly (TemplateNameProblem | 'syntax')[] {
  const results = new Map<string, readonly (TemplateNameProblem | 'syntax')[]>();
  return ({ kind, value }) => {
    const key = JSON.stringify([kind, value]);
    if (!results.has(key)) {
      try {
        if (kind === 'handlebars') results.set(key, checkHandlebarsTemplate(value));
        else {
          jsonataCompile(value);
          results.set(key, []);
        }
      } catch {
        results.set(key, ['syntax']);
      }
    }
    return results.get(key)!;
  };
}

export async function behaviourCompileFindings(
  configuration: Record<string, unknown>,
  log: ILogger,
  compile: ReturnType<typeof draftCompiler>,
  only?: number,
): Promise<FormConfigFinding[]> {
  if (!Array.isArray(configuration.behaviours)) return [];
  const visitor = new TemplateFormConfigVisitor(log);
  const findings: FormConfigFinding[] = [];
  for (const [index, behaviour] of configuration.behaviours.entries()) {
    if ((only !== undefined && index !== only) || !formObject(behaviour)) continue;
    if (
      ['processors', 'actions', 'onError'].some(
        (key) =>
          behaviour[key] !== undefined &&
          (!Array.isArray(behaviour[key]) ||
            !behaviour[key].every(
              (step) => formObject(step) && (step.config === undefined || formObject(step.config)),
            )),
      )
    )
      continue;
    const entries = await visitor.behaviourTemplates(behaviour as unknown as FormBehaviourConfigFrame, index);
    for (const entry of entries) {
      if (!compile(entry).length) continue;
      const pointer = '/' + entry.key.map(String).map(formPointerKey).join('/');
      findings.push({
        pointer,
        owner: '/behaviours/' + index,
        severity: 'error',
        code: 'behaviour-cannot-compile',
        message: 'The formula in ' + behaviourLocation(configuration, pointer) + ' cannot compile.',
      });
    }
  }
  return findings;
}

export function projectedCompileFindings(
  configuration: unknown,
  form: FormConfigOutline,
  templates: RuleTemplateCompileInput[],
  mode: FormModesConfig,
  translate: Translate,
  compile: ReturnType<typeof draftCompiler>,
): FormConfigFinding[] {
  const projection = new Map<string, string>();
  walkFormConfig(form as unknown as Record<string, unknown>, (node, at) => {
    if (formObject(node.previewDefinition) && typeof node.previewDefinition.pointer === 'string')
      projection.set(at, node.previewDefinition.pointer);
  });
  const findings: FormConfigFinding[] = [];
  for (const entry of templates) {
    if (entry.key[0] === 'behaviours') continue;
    if (entry.rule) {
      if (!compile(entry).length) continue;
      const { owner, name, property } = entry.rule;
      const source = read(configuration, owner);
      const index =
        formObject(source) && Array.isArray(source.expressions)
          ? source.expressions.findIndex((rule) => formObject(rule) && rule.name === name)
          : -1;
      const pointer = index >= 0 ? owner + '/expressions/' + index + '/config/' + property : owner;
      findings.push(
        ruleCompileFinding({
          ...entry.rule,
          pointer,
          field: index >= 0 ? draftFieldCaption(source, translate, entry.rule.field) : entry.rule.field,
        }),
      );
      continue;
    }
    const key = entry.key[0] === 'formConfig' ? entry.key.slice(1) : entry.key;
    const path = '/' + key.map(String).map(formPointerKey).join('/');
    let prefix = path;
    while (prefix && !projection.has(prefix)) prefix = prefix.slice(0, prefix.lastIndexOf('/'));
    const owner = prefix ? projection.get(prefix)! : '';
    const source = read(configuration, owner);
    const transform = owner + '/overrides/formModeClasses/' + mode + '/template';
    const authored =
      key.at(-1) === 'template' && typeof read(configuration, transform) === 'string'
        ? transform
        : prefix
          ? owner + path.slice(prefix.length)
          : path;
    const authoredValue = read(configuration, authored);
    // The runtime also emits substantial built-in View templates from sample
    // answers. Preflight authored templates, including inherited ones.
    if (
      entry.kind === 'handlebars' &&
      key.at(-1) === 'template' &&
      authoredValue === undefined &&
      !read(form, prefix + '/previewDefinition/authoredTemplate')
    )
      continue;
    const problems = compile(entry);
    if (!problems.length) continue;
    const pointer = authoredValue === undefined && owner ? owner : authored;
    const field = draftFieldCaption(source, translate, 'the form');
    const kind = entry.kind === 'handlebars' ? 'template' : 'formula';
    for (const problem of problems) {
      const reason =
        problem === 'syntax'
          ? ' cannot compile.'
          : ' uses an unknown ' +
            problem.kind +
            ' “' +
            problem.name +
            '”.' +
            (problem.suggestion
              ? ' Did you mean “' + problem.suggestion + '”?'
              : problem.kind === 'partial'
                ? ' Use a registered partial or declare this partial in the template.'
                : '');
      findings.push({
        pointer,
        owner,
        mode,
        severity: 'error',
        code: entry.kind === 'handlebars' ? 'template-cannot-compile' : 'rule-cannot-compile',
        message: 'The ' + kind + ' in “' + field + '”' + reason,
      });
    }
  }
  return findings;
}
