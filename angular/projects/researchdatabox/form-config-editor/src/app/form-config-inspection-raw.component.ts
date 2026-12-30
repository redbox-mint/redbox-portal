import { ChangeDetectorRef, Component, ElementRef, Input, OnChanges, OnDestroy, ViewChild } from '@angular/core';
import type { FormConfigEditorComponent } from './form-config-editor.component';
import { findNodeAtLocation, parseTree, type ParseError } from 'jsonc-parser';
import {
  FormOverride,
  nothingLogger,
  fieldInspectionIssues,
  validatorInspectionIssues,
  validatorTargetMatches,
  validatorTargetPaths,
  type InspectionIssue,
} from '@researchdatabox/sails-ng-common';
import {
  decodePointerKey,
  flatten,
  isObject,
  json,
  outline,
  parseDraft,
  pointerKey,
  readPointer,
} from './form-config-draft';
import { selectJsonValue } from './form-config-json-location';
import { FormConfigRawJson } from './form-config-raw-json.component';
import { validatorFields } from './form-config-validator-target';

@Component({
  selector: 'form-config-inspection-raw',
  standalone: true,
  imports: [FormConfigRawJson],
  template: `
    <details #raw class="fc-inspection-raw" (toggle)="!raw.open && reset()">
      <summary>{{ summary }}</summary>
      <p [id]="controlId + '-help'" class="fc-muted">Apply updates this entry in the draft.</p>
      <form-config-raw-json
        [controlId]="controlId"
        [label]="label"
        [value]="text"
        (valueChange)="text = $event; clearError()"
        [invalid]="!!error"
        [description]="controlId + '-help'"
      />
      <p [id]="controlId + '-error'" class="fc-inline-error" role="alert">{{ error }}</p>
      <button type="button" (click)="apply()">Apply JSON</button>
    </details>
  `,
})
export class FormConfigInspectionRaw implements OnChanges, OnDestroy {
  @Input({ required: true }) editor!: FormConfigEditorComponent;
  @Input({ required: true }) controlId!: string;
  @Input({ required: true }) pointer!: string;
  @Input({ required: true }) label!: string;
  @Input() summary = 'Advanced / Raw JSON';
  @Input() location?: string;
  @Input() draftVersion?: number;
  @ViewChild('raw') private disclosure?: ElementRef<HTMLDetailsElement>;
  text = '';
  error = '';
  private original: unknown;
  private originalJson = '';
  private announceTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly cdr: ChangeDetectorRef) {}

  ngOnChanges(): void {
    // Keep a pending buffer when a different control edits the draft.
    if (this.text === this.originalJson) this.reset();
  }

  reset(): void {
    this.original = readPointer(this.editor.draft, this.pointer);
    this.originalJson = this.text = json(this.original);
    this.clearError();
  }

  ngOnDestroy(): void {
    clearTimeout(this.announceTimer);
  }

  clearError(): void {
    clearTimeout(this.announceTimer);
    this.error = '';
  }

  showFinding(pointer: string): void {
    if (this.disclosure) this.disclosure.nativeElement.open = true;
    this.editor.focusElement(this.controlId, {
      location: true,
      onFocus: element => {
        selectJsonValue(element as HTMLTextAreaElement, pointer.slice(this.pointer.length));
      },
    });
  }

  apply(): void {
    let value: unknown;
    try {
      value = JSON.parse(this.text);
    } catch {
      const errors: ParseError[] = [];
      parseTree(this.text, errors, { disallowComments: true });
      this.reject('Enter valid JSON before applying.', [], errors[0]?.offset ?? this.text.length);
      return;
    }
    if (json(readPointer(this.editor.draft, this.pointer)) !== this.originalJson) {
      this.reject('The draft changed. Close Raw JSON and reopen the current settings.', [], 0);
      return;
    }
    if (json(value) !== this.originalJson) {
      const error = this.shapeError(value);
      if (error) {
        this.reject(error.message, error.path);
        return;
      }
    }
    const problem = this.editor.applyInspectionJson(this.pointer, this.original, value, this.location);
    if (problem) this.reject(problem, [], 0);
    else this.reset();
  }

  private shapeError(value: unknown): InspectionIssue | undefined {
    const isValidator = this.pointer === '/validators' || this.pointer.startsWith('/validators/');
    const draft = this.editor.draft;
    const groupExists = (name: string) =>
      name === 'all' || name === 'none' || Object.hasOwn(draft?.validationGroups ?? {}, name);
    const unresolved: Array<{ target: unknown; path: Path }> = [];
    const check = (rule: unknown, path: Path, previous: unknown): InspectionIssue | undefined => {
      if (json(rule) === json(previous)) return;
      if (!className(rule)) return { path, message: 'Enter a validator object with a class.' };
      if (rule['config'] !== undefined && !isObject(rule['config']))
        return { path: [...path, 'config'], message: 'Validator settings must be a JSON object.' };
      const issue = validatorInspectionIssues(rule, groupExists)[0];
      if (issue) return { ...issue, path: [...path, ...issue.path] };
      if (rule['targetField'] !== undefined)
        unresolved.push({ target: rule['targetField'], path: [...path, 'targetField'] });
      return;
    };
    const issue =
      this.pointer === '/validators'
        ? validatorListError(value, [], this.original, check)
        : isValidator
          ? check(value, [], this.original)
          : fieldError(value, [], this.original, check, this.editor.catalog?.layouts);
    if (issue || !draft) return issue;
    let candidate = draft;
    if (!isValidator) {
      const configuration = structuredClone(draft);
      const split = this.pointer.lastIndexOf('/');
      const parent = readPointer(configuration, this.pointer.slice(0, split));
      if (isObject(parent) || Array.isArray(parent))
        Reflect.set(parent, decodePointerKey(this.pointer.slice(split + 1)), value);
      const parsed = parseDraft(configuration);
      if (!parsed)
        return { path: [], message: 'This JSON does not match the form structure. Check the field settings.' };
      candidate = parsed;
    }
    if (unresolved.length) {
      const fields = [...validatorFields(flatten(outline(candidate.componentDefinitions)), this.editor.sharedFields)];
      for (const { target, path } of unresolved) {
        const paths = validatorTargetPaths(target);
        if (!fields.some(field => validatorTargetMatches(paths, field.paths)))
          return { path, message: 'Choose an error location that refers to a field in this form.' };
      }
    }
    return;
  }

  private reject(message: string, path: Path, offset?: number): void {
    const tree = offset === undefined ? parseTree(this.text) : undefined;
    const node = tree && findNodeAtLocation(tree, path);
    offset ??= node?.offset ?? tree?.offset ?? 0;
    const lines = this.text.slice(0, offset).split(/\r\n|\r|\n/);
    const field = this.disclosure?.nativeElement.querySelector('textarea');
    if (field) {
      const start = node ? node.offset : offset - lines[lines.length - 1].length;
      const end = node ? node.offset + node.length : offset + this.text.slice(offset).split(/\r\n|\r|\n/, 1)[0].length;
      const caret = (position: number) => this.text.slice(0, position).replace(/\r\n?/g, '\n').length;
      field.focus();
      field.setSelectionRange(caret(start), caret(end));
    }
    const next = `Line ${lines.length}, column ${lines[lines.length - 1].length + 1}. ${message}`;
    clearTimeout(this.announceTimer);
    if (next !== this.error) {
      this.error = next;
      return;
    }
    this.error = '';
    this.cdr.detectChanges();
    this.announceTimer = setTimeout(() => {
      this.error = next;
      this.cdr.markForCheck();
    }, 0);
  }
}

function className(value: unknown): value is Record<string, unknown> {
  return isObject(value) && typeof value['class'] === 'string' && !!value['class'].trim();
}

const transform = new FormOverride(nothingLogger);

type Path = (string | number)[];
type ValidatorCheck = (rule: unknown, path: Path, previous: unknown) => InspectionIssue | undefined;

function validatorListError(
  value: unknown,
  path: Path,
  previous: unknown,
  check: ValidatorCheck
): InspectionIssue | undefined {
  if (!Array.isArray(value)) return { path, message: 'Enter a JSON array of validators.' };
  const unchanged = Array.isArray(previous) ? previous.map(json) : [];
  for (const [index, rule] of value.entries()) {
    const match = unchanged.indexOf(json(rule));
    if (match >= 0) {
      unchanged.splice(match, 1);
      continue;
    }
    const error = check(rule, [...path, index], undefined);
    if (error) return error;
  }
  return;
}

function fieldError(
  value: unknown,
  path: Path,
  previous: unknown,
  check: ValidatorCheck,
  layouts?: readonly string[]
): InspectionIssue | undefined {
  if (json(value) === json(previous)) return;
  if (!isObject(value) || (typeof value['name'] !== 'string' && value['name'] !== null))
    return { path, message: 'Enter a field object with a name and component.' };
  const original = isObject(previous) ? previous : {};
  const shape = fieldInspectionIssues(value, layouts).find(issue => {
    const at = '/' + issue.path.map(part => pointerKey(String(part))).join('/');
    if (issue.code === 'invalid-mode-transform')
      return (
        !fieldInspectionIssues(original, layouts).some(
          old => old.code === issue.code && old.path.join('/') === issue.path.join('/')
        ) || json(readPointer(value, at)) !== json(readPointer(original, at))
      );
    return json(readPointer(value, at)) !== json(readPointer(original, at));
  });
  if (shape) return { ...shape, path: [...path, ...shape.path] };
  const source = value['component'];
  if (className(source) && source['class'] !== 'ReusableComponent') {
    for (const mode of ['edit', 'view']) {
      const pointer = '/overrides/formModeClasses/' + mode + '/component';
      const target = readPointer(value, pointer);
      if (
        typeof target === 'string' &&
        (target !== readPointer(original, pointer) || source['class'] !== readPointer(original, '/component/class')) &&
        !transform.canTransform(source['class'] as Parameters<FormOverride['canTransform']>[0], target)
      ) {
        return {
          path: [...path, 'overrides', 'formModeClasses', mode, 'component'],
          message: 'Choose a compatible component for the ' + (mode === 'view' ? 'View' : 'Edit') + ' transform.',
        };
      }
    }
  }
  for (const key of ['component', 'model', 'layout']) {
    const entry = value[key];
    if (entry === undefined && key !== 'component') continue;
    if (!className(entry)) return { path: [...path, key], message: `Enter a ${key} object with a class.` };
    const config = entry['config'];
    if (config === undefined) continue;
    const configPath = [...path, key, 'config'];
    if (!isObject(config)) return { path: configPath, message: 'Settings must be a JSON object.' };
    const oldEntry = original[key];
    const oldConfig = isObject(oldEntry) && isObject(oldEntry['config']) ? oldEntry['config'] : {};
    if (key === 'model' && config['validators'] !== undefined) {
      const error = validatorListError(
        config['validators'],
        [...configPath, 'validators'],
        oldConfig['validators'],
        check
      );
      if (error) return error;
    }
    if (key === 'component') {
      for (const slot of ['componentDefinitions', 'tabs', 'panels', 'elementTemplate']) {
        const children = config[slot];
        const old = oldConfig[slot];
        if (children === undefined) continue;
        const at = [...configPath, slot];
        if (slot === 'elementTemplate') {
          const error = fieldError(children, at, old, check, layouts);
          if (error) return error;
        } else {
          if (!Array.isArray(children)) return { path: at, message: 'Enter a JSON array of fields.' };
          for (const [index, child] of children.entries()) {
            const error = fieldError(
              child,
              [...at, index],
              Array.isArray(old) ? old[index] : undefined,
              check,
              layouts
            );
            if (error) return error;
          }
        }
      }
    }
  }
  return;
}
