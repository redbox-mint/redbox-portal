import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  type ComponentRef,
  ElementRef,
  inject,
  Input,
  OnChanges,
  ViewContainerRef,
} from '@angular/core';
import { readPointer, type Definition, type Draft, type Node } from './form-config-draft';
import { FormConfigApiService } from './form-config-api.service';
import type { FormConfigEditorComponent } from './form-config-editor.component';
import { QuestionTreeOutcomeInfoKey } from '@researchdatabox/sails-ng-common';
import {
  inspectQuestionTree,
  issueCount,
  questionLabel,
  questionTreeBindings,
  type TreeInspection,
} from './form-config-question-tree';

@Component({
  selector: 'form-config-question-tree',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './form-config-question-tree.component.html',
  styleUrl: './form-config-question-tree.component.scss',
})
export class FormConfigQuestionTree implements OnChanges {
  @Input({ required: true }) node!: Node;
  @Input({ required: true }) editor!: FormConfigEditorComponent;
  @Input() generation = 0;
  @Input() translations: unknown;
  private readonly modalHost = inject(ViewContainerRef);
  private readonly api = inject(FormConfigApiService);

  private readonly cdr = inject(ChangeDetectorRef);
  private readonly host = inject(ElementRef<HTMLElement>);
  tree!: TreeInspection;
  bindings: ReturnType<typeof questionTreeBindings> = [];
  readonly issueCount = issueCount;
  readonly questionLabel = questionLabel;
  readonly rows = 5;
  page = 0;
  search = '';
  loading = false;
  error = '';

  ngOnChanges(): void {
    this.tree = inspectQuestionTree(
      this.node.definition.component.config ?? {},
      this.node.definition.name ?? '',
      (key, fallback) => this.editor.translate(key, fallback)
    );
    this.bindings = questionTreeBindings(this.node, this.editor.draft?.validators, this.tree, (key, fallback) =>
      this.editor.translate(key, fallback)
    );
    this.page = Math.min(this.page, Math.max(0, Math.ceil(this.matches.length / this.rows) - 1));
  }

  get matches() {
    const query = this.search.trim().toLocaleLowerCase();
    return this.tree.questions.filter(question =>
      [
        questionLabel(question),
        question.definition.id,
        question.rule,
        ...question.answers.map(answer => answer.summary),
      ].some(value => value.toLocaleLowerCase().includes(query))
    );
  }

  filter(value: string): void {
    this.search = value;
    this.page = 0;
  }

  bindingLabel(binding: (typeof this.bindings)[number]): string {
    if (binding.pointer.startsWith('/validators/')) return binding.label;
    const field = this.editor.findNode(binding.pointer);
    if (field?.definition.component.config?.['visible'] === false) {
      const caption = this.editor.fieldLabel(field.definition);
      if (!caption || this.editor.translate(caption) === binding.name) return 'Hidden field';
    }
    return field ? this.editor.arrangementLabel(field) : binding.label;
  }

  bindingQuestions(binding: (typeof this.bindings)[number]) {
    return this.tree.questions.filter(question => binding.matches.includes(question.definition.id));
  }

  readsOutcome(binding: (typeof this.bindings)[number]): boolean {
    return binding.matches.includes(QuestionTreeOutcomeInfoKey);
  }

  showLocation(binding: (typeof this.bindings)[number]): void {
    this.editor.jump({ code: 'question-tree-binding', severity: 'warning', message: '', pointer: binding.pointer });
  }

  repair(): void {
    this.editor.openFormValue(this.node.pointer + '/component/config');
  }

  async open(event: Event, tab: 'flow' | 'simulate' | 'outcomes', selected?: number): Promise<void> {
    if (this.loading) return;
    const trigger = event.currentTarget as HTMLElement;
    this.loading = true;
    this.error = '';
    let ref: ComponentRef<unknown> | undefined;
    try {
      const { FormConfigQuestionTreeDialog } = await import('./form-config-question-tree-dialog.component');
      if (!trigger.isConnected) return;
      const generation = this.editor.draftGeneration;
      const { node, editor } = this;
      const dialog = this.modalHost.createComponent(FormConfigQuestionTreeDialog);
      ref = dialog;
      dialog.instance.show(
        this.tree,
        this.editor.arrangementLabel(this.node),
        tab,
        selected,
        repair => {
          dialog.destroy();
          (trigger.isConnected ? trigger : this.host.nativeElement.querySelector('button'))?.focus({
            preventScroll: true,
          });
          if (repair) this.repair();
        },
        editor.draft && {
          draft: editor.draft,
          node,
          translate: (key, fallback) => editor.translate(key, fallback),
          label: location => editor.arrangementLabel(location),
          apply: async (config, references, actions) => {
            const { applyTreeConfiguration } = await import('./form-config-question-tree-references');
            const { addedDraftError } = await import('./form-config-specialised-edit');
            const stale = () => generation !== editor.draftGeneration || editor.workbenchDisabled;
            if (stale()) return 'The form draft changed. Reopen the builder to continue.';
            const candidate = structuredClone(editor.configuration) as Draft;
            const definition = readPointer(candidate, node.pointer) as Definition | undefined;
            if (!definition) return 'The question tree field is no longer available.';
            applyTreeConfiguration(candidate, definition, config, references, actions);
            const result = await this.api.validate(editor.formName, candidate);
            const baseline = result.findings.some(finding => finding.severity === 'error')
              ? await this.api.validate(editor.formName, editor.configuration)
              : { findings: [], translations: {} };
            if (stale()) return 'The form draft changed. Reopen the builder to continue.';
            const error = addedDraftError(result, baseline);
            if (error) return editor.lintMessage(error);
            editor.commitStructure(
              {
                kind: 'settings change',
                focus: node.definition,
                undoFocus: node.definition,
                undoControl: 'qt-open-builder',
                apply: () => applyTreeConfiguration(editor.draft!, node.definition, config, references, actions),
                message: 'Question tree changes applied to the form draft.',
                undoMessage: 'Question tree changes undone.',
              },
              false
            );
            return undefined;
          },
        }
      );
    } catch {
      ref?.destroy();
      this.error = 'The question tree could not open. Try again.';
    } finally {
      this.loading = false;
      this.cdr.markForCheck();
    }
  }
}
