import { Component, computed, DestroyRef, effect, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { SaveButtonComponentName, SaveButtonFieldComponentDefinitionOutline } from '@researchdatabox/sails-ng-common';
import { FormFieldCompMapEntry, ModifyOptions } from '@researchdatabox/portal-ng-common';
import { createFormSaveRequestedEvent } from '../form-state';
import { TabComponent } from './tab.component';
import { ButtonBaseComponent } from './button-base.component';

@Component({
  selector: 'redbox-form-save-button',
  template: `
    @if (isVisible && getFormComponent.editMode()) {
      <ng-container *ngTemplateOutlet="getTemplateRef('before')" />
      <div class="rb-form-save-button">
        <button
          #actionButton
          data-preview-action
          type="button"
          [class]="buttonCssClasses"
          (click)="save(actionButton)"
          [innerHtml]="translate(currentLabel())"
          [disabled]="disabled()"
        ></button>
      </div>
      <ng-container *ngTemplateOutlet="getTemplateRef('after')" />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class SaveButtonComponent extends ButtonBaseComponent {
  public override logName = SaveButtonComponentName;
  public override componentDefinition?: SaveButtonFieldComponentDefinitionOutline;
  protected currentLabel = signal<string | undefined>(this.componentDefinition?.config?.label);
  private readonly previewSaving = signal(false);
  protected hasTargetStep = signal<boolean>(false);
  private readonly configuredDisabled = signal(false);
  private readonly destroyRef = inject(DestroyRef);

  readonly disabled = computed(() => {
    const formComponent = this.getFormComponent;
    if (
      !formComponent.editMode() ||
      this.configuredDisabled() ||
      formComponent.saveBlockedByConflict() ||
      formComponent.saveNavigationPending()
    )
      return true;
    const formStatus = formComponent.formGroupStatus();
    const dataStatus = formComponent.form ? formStatus : undefined;
    if (this.formStateFacade.isSaving() || this.formStateFacade.isValidationPending() || dataStatus?.pending)
      return true;

    const config = this.componentDefinition?.config;
    const needsChanges = config?.disableWhenPristine ?? !this.hasTargetStep();
    if (!dataStatus) return needsChanges;

    this.loggerService.debug('SaveButtonComponent form status:', dataStatus);
    if (needsChanges && !formComponent.hasChangesToSave()) return true;

    // Form-level server failures can depend on the requested action (for
    // example activation versus saving a draft). Submission clears these
    // errors and validates again; local and field-level errors still block.
    // An action may select a different validation group (for example a
    // draft save with ["none"]). saveForm applies those validators before
    // dispatching; the current group's failures cannot disable that action.
    const requestedGroups = config?.enabledValidationGroups;
    const currentGroups = formComponent.enabledValidationGroups;
    const changesValidationGroups =
      requestedGroups !== undefined &&
      (requestedGroups.length !== currentGroups.length ||
        requestedGroups.some(group => !currentGroups.includes(group)));
    return (
      config?.disableWhenInvalid !== false &&
      !changesValidationGroups &&
      !dataStatus.valid &&
      !formComponent.canRetryFormLevelServerErrors()
    );
  });

  protected override fallbackVariantClass: string = 'btn-primary';

  constructor() {
    super();
    effect(() => {
      const isSaving = this.formStateFacade.isSaving() || this.previewSaving();
      const defaultLabel = this.componentDefinition?.config?.label;
      const savingLabel = this.componentDefinition?.config?.labelSaving ?? defaultLabel;
      this.currentLabel.set(isSaving ? savingLabel : defaultLabel);
    });
  }

  protected override setPropertiesFromComponentMapEntry(formFieldCompMapEntry: FormFieldCompMapEntry): void {
    super.setPropertiesFromComponentMapEntry(formFieldCompMapEntry);
    this.hasTargetStep.set(String(this.componentDefinition?.config?.targetStep ?? '').trim().length > 0);
  }

  public override setDisabled(disabled: boolean, opts?: ModifyOptions): void {
    super.setDisabled(disabled, opts);
    this.configuredDisabled.set(this.isDisabled);
  }

  public async save(button?: HTMLButtonElement) {
    if (this.getFormComponent.previewMode) {
      if (this.previewSaving()) return;
      this.getFormComponent.showPreviewActionNotice(button, true);
      if (this.componentDefinition?.config?.labelSaving) {
        this.previewSaving.set(true);
        try {
          await new Promise<void>(resolve => setTimeout(resolve, 600));
        } finally {
          this.previewSaving.set(false);
        }
      }
      return;
    }
    const form = this.getFormComponent.form;
    const oid = this.getFormComponent.trimmedParams.oid();
    const stillCurrent = () =>
      !this.destroyRef.destroyed &&
      this.getFormComponent.form === form &&
      this.getFormComponent.trimmedParams.oid() === oid;
    if (stillCurrent() && !this.disabled()) {
      if (!(await this.confirmSave()) || !stillCurrent() || this.disabled()) return;
      // Publish a typed event to request save; NgRx effects will orchestrate execution
      const redirectLocation = String(this.componentDefinition?.config?.redirectLocation ?? '').trim();
      const resolvedRedirectLocation = await this.resolveRedirectLocation(redirectLocation);
      // Redirect template resolution yields even without a configured redirect.
      // Recheck the action boundary before publishing into the save pipeline.
      if (!stillCurrent() || this.disabled()) return;
      const tabContainer = this.componentDefinition?.config?.keepTabOnCreate;
      const tab = tabContainer && !oid ? this.getFormComponent.getComponentDefByName(tabContainer)?.component : null;
      this.eventBus.publish(
        createFormSaveRequestedEvent({
          ...(tab instanceof TabComponent && tab.activeTabId ? { focusTabOnCreate: tab.activeTabId } : {}),
          force: this.componentDefinition?.config?.forceSave || this.hasTargetStep(),
          operation: this.componentDefinition?.config?.operation,
          targetStep: this.componentDefinition?.config?.targetStep,
          closeOnSave: this.componentDefinition?.config?.closeOnSave,
          redirectLocation: resolvedRedirectLocation,
          redirectDelaySeconds: this.componentDefinition?.config?.redirectDelaySeconds,
          enabledValidationGroups:
            this.componentDefinition?.config?.enabledValidationGroups ?? this.getFormComponent.enabledValidationGroups,
          sourceId: this.name ?? undefined,
        })
      );
    } else {
      this.loggerService.debug(`Save button is disabled; save action not triggered.`);
    }
  }

  private async confirmSave(): Promise<boolean> {
    const confirmationMessage = this.componentDefinition?.config?.confirmationMessage?.trim();
    if (!confirmationMessage) return true;
    return this.confirmationDialogService.confirm({
      title: this.componentDefinition?.config?.confirmationTitle,
      message: confirmationMessage,
      confirmLabel: this.componentDefinition?.config?.confirmButtonMessage,
      cancelLabel: this.componentDefinition?.config?.cancelButtonMessage,
      confirmButtonClass: this.resolveButtonCssClasses(this.buttonCssClasses, this.fallbackVariantClass),
    });
  }
}
