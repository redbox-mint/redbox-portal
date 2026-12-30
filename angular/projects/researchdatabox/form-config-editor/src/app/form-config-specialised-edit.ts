import {
  ChangeDetectorRef,
  DestroyRef,
  Directive,
  EventEmitter,
  Input,
  Output,
  inject,
  type OnInit,
} from '@angular/core';
import { FormConfigApiService, type Finding, type FormCheck } from './form-config-api.service';
import { isObject, json, readPointer, type Definition, type Node } from './form-config-draft';
import type { FormConfigEditorComponent } from './form-config-editor.component';

interface ProposedSettings {
  config: Record<string, unknown>;
  attachmentFields?: string[];
  summary: string[];
  warnings?: string[];
}

export function addedDraftError(
  next: FormCheck,
  previous: FormCheck,
  previousPointer: (pointer: string) => string | undefined = pointer => pointer
): Finding | undefined {
  return next.findings.find(
    finding =>
      finding.severity === 'error' &&
      !previous.findings.some(
        existing =>
          existing.severity === 'error' &&
          existing.pointer === previousPointer(finding.pointer) &&
          existing.code === finding.code &&
          existing.mode === finding.mode &&
          existing.message === finding.message
      )
  );
}

@Directive()
export abstract class FormConfigSpecialisedEdit implements OnInit {
  @Input({ required: true }) editor!: FormConfigEditorComponent;
  @Input({ required: true }) node!: Node;
  @Input({ required: true }) controlId!: string;
  @Output() readonly closed = new EventEmitter<void>();

  protected readonly api = inject(FormConfigApiService);
  protected readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  protected original: Record<string, unknown> = {};
  private generation = -1;
  working = false;
  issue = '';
  issueFinding?: Finding;
  review?: ProposedSettings;

  ngOnInit(): void {
    this.original = structuredClone(this.node.definition.component.config ?? {});
    this.generation = this.editor.draftGeneration;
    this.initialise();
    this.editor.focusElement(this.controlId + '-' + this.initialFocus, { defer: true, location: true });
  }

  protected abstract initialise(): void;
  protected abstract proposed(): ProposedSettings | string;
  protected abstract get settingLabel(): string;
  protected get initialFocus(): string {
    return 'source';
  }

  get stale(): boolean {
    return this.generation !== this.editor.draftGeneration;
  }

  private preventEdit(): boolean {
    if (this.stale) {
      this.issue = 'The draft changed. Close these settings and reopen them to continue.';
      return true;
    }
    return this.working || this.editor.workbenchDisabled;
  }

  async check(): Promise<void> {
    if (this.preventEdit()) return;
    this.issue = '';
    this.issueFinding = undefined;
    const result = this.proposed();
    if (typeof result === 'string') {
      this.issue = result;
      return;
    }
    const changedConfig = json(result.config) !== json(this.original);
    if (!changedConfig && !result.attachmentFields) {
      this.issue = 'There are no changes to review.';
      return;
    }
    const candidate = structuredClone(this.editor.configuration);
    const component = readPointer(candidate, this.node.pointer + '/component');
    if (!isObject(candidate) || !isObject(component)) return;
    if (changedConfig) component['config'] = result.config;
    if (result.attachmentFields) candidate['attachmentFields'] = result.attachmentFields;
    this.working = true;
    try {
      const next = await this.api.validate(this.editor.formName, candidate);
      if (this.destroy.destroyed) return;
      const baseline = next.findings.some(finding => finding.severity === 'error')
        ? await this.api.validate(this.editor.formName, this.editor.configuration)
        : { findings: [], translations: {} };
      if (this.destroy.destroyed) return;
      if (this.stale) {
        this.issue = 'The draft changed during the check. Close these settings and reopen them to continue.';
        return;
      }
      const error = addedDraftError(next, baseline);
      if (error) {
        this.issue = this.editor.lintMessage(error);
        this.issueFinding = error;
        return;
      }
      const warnings = next.findings
        .filter(
          finding =>
            finding.code === 'invalid-pdf-version-source' && finding.pointer.startsWith(this.node.pointer + '/')
        )
        .map(finding => this.editor.lintMessage(finding));
      this.review = { ...result, warnings };
      this.editor.focusElement(this.controlId + '-review', { defer: true, location: true });
    } catch {
      this.issue = 'ReDBox could not check the proposed settings. Try again.';
    } finally {
      this.working = false;
      this.cdr.markForCheck();
      if (!this.destroy.destroyed && this.issue)
        this.editor.focusElement(this.controlId + '-issue', { defer: true, location: true });
    }
  }

  apply(): void {
    if (this.preventEdit() || !this.review) return;
    const { definition } = this.node;
    const before = definition.component.config;
    const config = this.review.config as Definition['component']['config'];
    const changedConfig = json(config) !== json(this.original);
    const draft = this.editor.draft!;
    const attachments = draft.attachmentFields;
    const { attachmentFields } = this.review;
    this.editor.commitStructure(
      {
        kind: 'settings change',
        focus: definition,
        undoFocus: definition,
        undoControl: this.controlId,
        quietSelection: true,
        apply: () => {
          if (changedConfig) definition.component.config = config;
          if (attachmentFields) {
            draft.attachmentFields = attachmentFields;
            this.editor.findings = this.editor.findings.filter(
              finding => finding.code !== 'unlisted-file-upload' || finding.pointer !== this.node.pointer + '/name'
            );
          }
          return () => {
            if (changedConfig) {
              if (before === undefined) delete definition.component.config;
              else definition.component.config = before;
            }
            if (attachmentFields) {
              if (attachments === undefined) delete draft.attachmentFields;
              else draft.attachmentFields = attachments;
            }
          };
        },
        message: 'Applied ' + this.settingLabel + ' to the draft.',
        undoMessage: 'Restored the previous ' + this.settingLabel + '.',
      },
      false
    );
    this.closed.emit();
  }

  back(): void {
    this.review = undefined;
    this.issue = '';
    this.editor.focusElement(this.controlId + '-source', { defer: true, location: true });
  }

  preview(): void {
    this.editor.showTab('preview');
    this.editor.focusElement('fc-tab-preview', { location: true });
  }
}

export function wholeNumber(text: string, minimum: number): number | undefined {
  const number = Number(text);
  return text.trim() && Number.isSafeInteger(number) && number >= minimum ? number : undefined;
}

export function patchConfig(config: Record<string, unknown>, key: string, value: unknown): void {
  if (value === undefined) delete config[key];
  else config[key] = value;
}
