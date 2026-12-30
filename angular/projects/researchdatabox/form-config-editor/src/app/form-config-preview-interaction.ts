import type { ValidationTest } from './form-config-api.service';
import type { FormConfigEditorComponent } from './form-config-editor.component';
import { validatorEditableDefinition } from '@researchdatabox/sails-ng-common';
import { isObject, pointerKey, readPointer, type Node } from './form-config-draft';

function lineage(node: Node): Node[] {
  const result: Node[] = [];
  for (let part: Node | undefined = node; part; part = part.parent) result.push(part);
  return result;
}

function triggers(question: Node, nodes: Node[]): Node[] {
  const visited = new Set<Node>([question]);
  const ordered: Node[] = [];
  const visit = (node: Node) => {
    const pointers = new Set(
      lineage(node).flatMap(item =>
        (item.definition.expressions ?? []).flatMap(expression => {
          const config = expression['config'];
          if (
            !isObject(config) ||
            (config['conditionKind'] && config['conditionKind'] !== 'jsonpointer') ||
            typeof config['condition'] !== 'string' ||
            typeof config['target'] !== 'string' ||
            !/^(?:field\.(?:visible|disabled)|(?:component|layout)\.(?:visible|disabled|readonly)|model\.disabled)$/.test(
              config['target']
            )
          )
            return [];
          return [config['condition'].split('::')[0]];
        })
      )
    );
    for (const item of nodes) {
      if (
        visited.has(item) ||
        !item.definition.model ||
        !lineage(item).every(part => validatorEditableDefinition(part.definition))
      )
        continue;
      const path =
        '/' +
        lineage(item)
          .reverse()
          .flatMap(part => (part.definition.name ? [pointerKey(part.definition.name)] : []))
          .join('/');
      if (!pointers.has(path)) continue;
      visited.add(item);
      visit(item);
      ordered.push(item);
    }
  };
  visit(question);
  return ordered;
}

export function triggerPrompt(question: Node, nodes: Node[], label: (node: Node) => string) {
  const controls = triggers(question, nodes);
  return {
    controls,
    guidance(
      control: string,
      sample: unknown,
      answerPath: (node: Node) => string,
      message: (params: { control: string; question: string }) => string
    ) {
      return {
        text: message({ control, question: label(question) }),
        answers: new Map(
          controls.map(node => {
            const path = answerPath(node);
            return [path, readPointer(sample, path)];
          })
        ),
      };
    },
  };
}

export function revealGuidedTarget<Field>(
  frame: HTMLIFrameElement,
  target: HTMLElement,
  guidance: { questionLink?: Field },
  field: Field,
  current: () => boolean,
  render: () => void
): boolean {
  const document = frame.ownerDocument;
  const help = document.getElementById('fc-preview-visibility-help');
  const innerWindow = frame.contentWindow;
  if (!help || !innerWindow) return false;
  const viewportHeight = document.documentElement.clientHeight;
  const inner = target.ownerDocument.documentElement;
  const frameTop = frame.getBoundingClientRect().top + frame.clientTop;
  const bounds = target.getBoundingClientRect();
  // Keep room for the focus outline and subpixel rounding at the viewport edges.
  const margin = 4;
  const innerDelta =
    bounds.top < margin ? bounds.top - margin : Math.max(0, bounds.bottom + margin - inner.clientHeight);
  if (innerDelta) innerWindow.scrollBy({ top: innerDelta, behavior: 'instant' });
  const helpTop = help.getBoundingClientRect().top - margin;
  const bottom = frameTop + target.getBoundingClientRect().bottom + margin;
  if (bottom - helpTop > viewportHeight) {
    guidance.questionLink = field;
    render();
    document.defaultView?.requestAnimationFrame(() => {
      if (!current()) return;
      help.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      help.focus({ preventScroll: true });
    });
    return true;
  }
  const delta = helpTop < 0 ? helpTop : Math.max(0, bottom - viewportHeight);
  if (delta) document.defaultView?.scrollBy({ top: delta, behavior: 'instant' });
  return false;
}

type SimulationFinding = ValidationTest['blockingErrors'][number];

export function validationFieldLabel(
  editor: FormConfigEditorComponent,
  issue: ValidationTest['blockingErrors'][number]
): string {
  const configPath = issue.lineagePaths?.formConfig;
  if (configPath?.length) {
    const node = editor.findNode('/' + configPath.map(part => pointerKey(String(part))).join('/'));
    if (node) {
      const row = node.pointer.includes('/elementTemplate')
        ? issue.lineagePaths?.dataModel
            ?.slice()
            .reverse()
            .find(part => /^\d+$/.test(String(part)))
        : undefined;
      return editor.arrangementLabel(node) + (row === undefined ? '' : ' · Row ' + (Number(row) + 1));
    }
  }

  const node = issue.pointer ? editor.findNode(issue.pointer) : undefined;
  const name = node?.definition.name || issue.field;
  if (!name) return '';

  const field = node ?? editor.allNodes.find(item => item.definition.name === name);
  return field ? editor.arrangementLabel(field) : editor.previewAnswerLabel(name);
}

export function simulatorDiagnostic(
  editor: FormConfigEditorComponent,
  issue: ValidationTest['diagnostics'][number]
): string {
  const operation = editor.operation ? editor.operationCaption(editor.operation) : 'Default validation';
  switch (issue.code) {
    case 'record-validation-operation-role-unauthorized': {
      const allowed = editor.draft?.validationOperations?.[editor.operation]?.roles;
      if (Array.isArray(allowed) && !allowed.length) {
        return `“${operation}” allows no roles. Add an allowed role or choose Clear role restriction in the operation’s settings.`;
      }
      const roles = new Intl.ListFormat('en').format([editor.role, ...editor.additionalRoles]);
      return `“${operation}” cannot be used with the selected roles (${roles}). Choose a role allowed by the operation or update its role settings.`;
    }
    case 'record-validation-operation-target-unauthorized':
      return editor.targetConflictMessage(editor.operation, editor.targetStep);
    case 'record-validation-request-parameter-dropped':
      return 'Rules that read request details may behave differently in this test.';
    default:
      return editor.validationMessage(issue);
  }
}

function simulationFieldKey(issue: SimulationFinding, index: number): string | number {
  const path = issue.lineagePaths?.dataModel;
  return path?.length ? JSON.stringify(path) : issue.pointer || issue.field || index;
}

export function summaryDiagnostic(result: ValidationTest) {
  return result.shouldBlock ? result.diagnostics.find(issue => issue.severity === 'error') : undefined;
}

export function simulationSummary(result: ValidationTest, host: FormConfigEditorComponent): string {
  const error = summaryDiagnostic(result);
  const reason = error ? simulatorDiagnostic(host, error) : '';
  if (result.status === 'unresolved') return reason || 'The test could not complete validation.';
  const summary = reason ? [reason] : [];
  const missing = new Set<string | number>();
  const explained = new Set<string>();
  let otherChecks = 0;
  const explain = (issue: SimulationFinding, index: number) => {
    const key = JSON.stringify([simulationFieldKey(issue, index), issue.reason, issue.class]);
    if (explained.has(key)) return;
    explained.add(key);
    const label = validationFieldLabel(host, issue);
    const message = host.validationMessage(issue);
    summary.push(label ? `${label} — ${message}` : message);
  };
  for (const [index, issue] of result.blockingErrors.entries()) {
    if (issue.reason === 'retired-choice' || issue.class === 'requiredTrue') explain(issue, index);
    else if (issue.class === 'required' || issue.code === 'required') missing.add(simulationFieldKey(issue, index));
    else otherChecks++;
  }
  if (missing.size)
    summary.push(missing.size === 1 ? '1 required field is missing.' : `${missing.size} required fields are missing.`);
  if (otherChecks)
    summary.push(otherChecks === 1 ? '1 validation check failed.' : `${otherChecks} validation checks failed.`);
  if (!reason || result.blockingErrors.length)
    summary.push(
      result.shouldBlock
        ? 'The server would block this operation.'
        : result.blockingErrors.length
          ? 'The server is reporting these checks without blocking saves.'
          : 'The server would allow this operation.'
    );
  const suggestions = result.advisoryErrors.length;
  if (suggestions) {
    summary.push(suggestions === 1 ? '1 suggestion.' : `${suggestions} suggestions.`);
    for (const [index, issue] of result.advisoryErrors.entries()) {
      if (issue.reason === 'retired-choice') explain(issue, result.blockingErrors.length + index);
    }
  }
  return summary.join(' ');
}

export function revealClippedPreviewFocus(frame: HTMLIFrameElement, target: Element): void {
  const bounds = target.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const frameBounds = frame.getBoundingClientRect();
  const top = frameBounds.top + frame.clientTop;
  const left = frameBounds.left + frame.clientLeft;
  const inner = target.ownerDocument.documentElement;
  const outer = frame.ownerDocument.documentElement;
  if (
    bounds.top < Math.max(0, -top) ||
    bounds.bottom > Math.min(inner.clientHeight, outer.clientHeight - top) ||
    bounds.left < Math.max(0, -left) ||
    bounds.right > Math.min(inner.clientWidth, outer.clientWidth - left)
  ) {
    target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  }
}
