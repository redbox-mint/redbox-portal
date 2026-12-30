import { ChangeDetectorRef, DestroyRef, Directive, inject, Input } from '@angular/core';
import { FormConfigApiService } from './form-config-api.service';
import type { StructureEdit } from './form-config-arrangement.types';
import { parseDraft } from './form-config-draft';
import type { FormConfigEditorComponent } from './form-config-editor.component';
import { addedDraftError } from './form-config-specialised-edit';

export interface ReviewedEdit {
  candidate: unknown;
  edit: StructureEdit;
  summary: string[];
  previousPointer?: (pointer: string) => string | undefined;
}

@Directive()
export abstract class FormConfigReviewedEdit {
  @Input({ required: true }) editor!: FormConfigEditorComponent;
  @Input({ required: true }) controlId!: string;

  private readonly api = inject(FormConfigApiService);
  private readonly destroy = inject(DestroyRef);
  private readonly cdr = inject(ChangeDetectorRef);
  private generation = -1;
  working = false;
  issue = '';
  review?: ReviewedEdit;
  reviewFocused = false;

  protected begin(): void {
    this.generation = this.editor.draftGeneration;
    this.resetReview();
  }

  resetReview(): void {
    this.review = undefined;
    this.reviewFocused = false;
    this.issue = '';
  }

  protected async check(proposal: ReviewedEdit | string): Promise<void> {
    if (this.working || this.editor.workbenchDisabled) return;
    this.resetReview();
    if (this.stale()) return;
    if (typeof proposal === 'string') return this.reject(proposal);
    if (!parseDraft(proposal.candidate)) return this.reject('These settings do not match the form structure.');
    this.working = true;
    try {
      const result = await this.api.validate(this.editor.formName, proposal.candidate);
      if (this.destroy.destroyed || this.stale()) return;
      const baseline = result.findings.some(finding => finding.severity === 'error')
        ? await this.api.validate(this.editor.formName, this.editor.configuration)
        : { findings: [], translations: {} };
      if (this.destroy.destroyed || this.stale()) return;
      const error = addedDraftError(result, baseline, proposal.previousPointer);
      if (error) return this.reject(this.editor.lintMessage(error));
      this.review = proposal;
      this.editor.focusElement(this.controlId + '-review', {
        defer: true,
        location: true,
        onFocus: () => {
          this.reviewFocused = true;
          this.cdr.markForCheck();
        },
      });
    } catch {
      if (!this.destroy.destroyed) this.reject('ReDBox could not check the proposed settings. Try again.');
    } finally {
      this.working = false;
      if (!this.destroy.destroyed) this.cdr.markForCheck();
    }
  }

  apply(): void {
    if (!this.review || this.working || this.editor.workbenchDisabled || this.stale()) return;
    const { edit } = this.review;
    this.resetReview();
    this.afterApply();
    this.editor.commitStructure(edit, false);
    this.editor.focusElement(edit.undoControl!, { defer: true, location: true });
  }

  protected abstract afterApply(): void;

  private stale(): boolean {
    if (this.generation === this.editor.draftGeneration) return false;
    this.review = undefined;
    this.reject('The draft changed. Close these settings and reopen them to continue.');
    return true;
  }

  private reject(message: string): void {
    this.issue = message;
    this.editor.focusElement(this.controlId + '-issue', { defer: true, location: true });
  }
}
