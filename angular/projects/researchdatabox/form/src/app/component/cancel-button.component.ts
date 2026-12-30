import { Component, ChangeDetectionStrategy } from '@angular/core';
import {
  CancelButtonComponentName,
  CancelButtonFieldComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import { ButtonBaseComponent } from './button-base.component';
import { createFormRedirectRequestedEvent } from '../form-state';

@Component({
  selector: 'redbox-form-cancel-button',
  template: `
    @if (isVisible) {
      <ng-container *ngTemplateOutlet="getTemplateRef('before')" />
      <div class="rb-form-cancel-button">
        <button
          #actionButton
          data-preview-action
          type="button"
          [class]="buttonCssClasses"
          (click)="cancel(actionButton)"
          [disabled]="isCancelDisabled"
          [innerHtml]="displayLabel"
        ></button>
      </div>
      <ng-container *ngTemplateOutlet="getTemplateRef('after')" />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class CancelButtonComponent extends ButtonBaseComponent {
  public override logName = CancelButtonComponentName;
  public override componentDefinition?: CancelButtonFieldComponentDefinitionOutline;

  protected override fallbackVariantClass: string = 'btn-warning';

  get displayLabel(): string {
    const label = this.translate(this.componentDefinition?.config?.label) ?? '';
    return label.trim() || this.formService.translate('@cancel-button');
  }

  get isSaving(): boolean {
    return this.formStateFacade.isSaving();
  }

  get isCancelDisabled(): boolean {
    return this.isDisabled || this.isSaving;
  }

  private get formIsDirty(): boolean {
    return this.formComponent.form?.dirty ?? false;
  }

  public async cancel(button?: HTMLButtonElement): Promise<void> {
    const preview = this.getFormComponent.previewMode;
    if ((preview || this.formIsDirty) && !(await this.confirmCancel())) return;
    if (preview) {
      this.getFormComponent.showPreviewActionNotice(button);
      return;
    }

    const redirectLocationRaw = String(this.componentDefinition?.config?.redirectLocation ?? '').trim();
    const redirectLocationRendered = await this.resolveRedirectLocation(redirectLocationRaw);
    const oid = String(this.getFormComponent.trimmedParams.oid() ?? '').trim();
    const redirectLocationCandidate = String(redirectLocationRendered || redirectLocationRaw).trim();
    const redirectLocation = this.formComponent.resolveRedirectLocation(redirectLocationCandidate, oid).trim();
    this.eventBus.publish(
      createFormRedirectRequestedEvent({
        // if there is a redirectLocation, use that, otherwise go to the previous page.
        historyDelta: redirectLocation ? undefined : -1,
        redirectLocation: redirectLocation || undefined,
        redirectDelaySeconds: this.componentDefinition?.config?.redirectDelaySeconds,
        sourceId: this.name ?? undefined,
        formScopeId: this.getFormComponent.eventScopeId,
      })
    );
  }

  private async confirmCancel(): Promise<boolean> {
    const confirmationMessage = this.componentDefinition?.config?.confirmationMessage?.trim();
    if (!confirmationMessage) {
      return true;
    }

    return this.confirmationDialogService.confirm({
      title: this.componentDefinition?.config?.confirmationTitle ?? '@form-confirm-dialog-title',
      message: confirmationMessage,
      confirmLabel: this.componentDefinition?.config?.confirmButtonMessage ?? '@form-confirm-dialog-yes',
      cancelLabel: this.componentDefinition?.config?.cancelButtonMessage ?? '@form-confirm-dialog-no',
      confirmButtonClass: this.resolveButtonCssClasses(this.buttonCssClasses, this.fallbackVariantClass),
    });
  }
}
