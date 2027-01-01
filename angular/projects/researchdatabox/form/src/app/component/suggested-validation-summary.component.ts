import { Component, ChangeDetectionStrategy } from '@angular/core';
import {
  FormValidatorSummaryErrors,
  isTypeFieldDefinitionName,
  SuggestedValidationSummaryComponentName,
  SuggestedValidationSummaryFieldComponentConfigFrame,
  SuggestedValidationSummaryFieldComponentDefinitionFrame,
} from '@researchdatabox/sails-ng-common';
import { ValidationSummaryFieldComponent } from './validation-summary.component';

@Component({
  selector: 'redbox-suggested-validation-summary-field',
  template: `
    @let validationList = (validationErrorsDisplay$ | async) ?? [];
    @if (formComponent.editMode() && validationList.length === 0 && showWhenValid) {
      <div class="alert alert-info" role="alert">
        {{ '@dmpt-form-suggested-validation-summary-complete' | i18next }}
      </div>
    }
    @if (formComponent.editMode() && validationList.length > 0) {
      <div class="alert alert-warning suggested-validation-summary mt-3" role="alert">
        <i class="fa-solid fa-circle-info suggested-validation-summary__icon" aria-hidden="true"></i>
        <div class="suggested-validation-summary__content">
          <p class="suggested-validation-summary__header mb-2">{{ header | i18next }}</p>
          <div class="validation-summary-list mb-0">
            @for (summary of validationList; track summary.id ?? summary.message ?? $index) {
              @if (summary.errors.length > 0) {
                <div class="validation-summary-item">
                  @if (summary.id) {
                    <a
                      [attr.data-suggested-validation-summary-id]="summary.id"
                      [attr.data-suggested-validation-summary-message]="summary.message"
                      [attr.href]="'#' + summary.id"
                      (click)="onValidationSummaryClick($event, summary)"
                      >{{ getValidationSummaryLabel(summary) }}</a
                    >
                  } @else if (summary.message) {
                    <span
                      [attr.data-suggested-validation-summary-id]="summary.id"
                      [attr.data-suggested-validation-summary-message]="summary.message"
                      >{{ getValidationSummaryLabel(summary) }}</span
                    >
                  } @else {
                    <span
                      [attr.data-suggested-validation-summary-id]="summary.id"
                      [attr.data-suggested-validation-summary-message]="summary.message"
                      >{{ getValidationSummaryLabel(summary) }}</span
                    >
                  }
                  <ul class="validation-summary-errors mb-0">
                    @for (error of summary.errors; track trackValidationError(error, $index)) {
                      @if (error.message) {
                        <li
                          [attr.data-suggested-validation-error-class]="error.class"
                          [attr.data-suggested-validation-error-message]="error.message"
                        >
                          {{ error.message | i18next: error.params }}
                        </li>
                      }
                    }
                  </ul>
                </div>
              }
            }
          </div>
        </div>
      </div>
    }
  `,
  styles: [
    `
      .suggested-validation-summary {
        display: flex;
        gap: 0.75rem;
        align-items: flex-start;
        border-color: #f3c46a;
        border-left: 0.35rem solid #f59e0b;
        background-color: #fff9eb;
        color: #1f2933;
        padding: 1rem 1.25rem;
      }
      .suggested-validation-summary__icon {
        display: inline-block;
        flex: 0 0 auto;
        margin-top: 0;
        color: #b45309;
        font-size: 18px;
        line-height: 1.1;
      }
      .suggested-validation-summary__content {
        min-width: 0;
      }
      .suggested-validation-summary__header {
        color: #1f2933;
        font-size: 14px;
        font-weight: 700;
        line-height: 1.4;
      }
      .validation-summary-list {
        margin: 0;
      }
      .validation-summary-item + .validation-summary-item {
        margin-top: 0.5rem;
      }
      .validation-summary-errors {
        margin-top: 0.25rem;
        margin-left: 2rem;
        padding-left: 1.25rem;
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class SuggestedValidationSummaryFieldComponent extends ValidationSummaryFieldComponent {
  protected override logName = SuggestedValidationSummaryComponentName;

  public get header(): string {
    return this.suggestedConfig.header ?? '@dmpt-form-suggested-validation-summary-header';
  }

  protected override async refreshValidationErrors(): Promise<void> {
    const summaryErrors: FormValidatorSummaryErrors[] = [];

    // component validation errors
    const mapEntries = this.formComponent.componentDefArr ?? [];
    for (const mapEntry of mapEntries) {
      summaryErrors.push(
        ...(await this.formService.getSuggestedValidatorSummaryErrors(
          mapEntry,
          this.enabledValidationGroups,
          this.formComponent.validationGroups
        ))
      );
    }

    // form validation errors
    if (this.formComponent?.form) {
      const formErrors = await this.formService.getCachedSuggestedValidatorComponentErrors(
        this.formComponent.form,
        this.formService.prepareValidatorConfigs(this.formComponent.formValidators),
        this.enabledValidationGroups,
        this.formComponent.validationGroups
      );
      this.formComponent?.assignFormValidatorErrorsToComponent(summaryErrors, formErrors);
    }

    this.validationErrorsDisplay$.next(summaryErrors);
    this.changeDetectorRef.markForCheck();
  }

  private get enabledValidationGroups(): string[] {
    return this.suggestedConfig.enabledValidationGroups ?? [];
  }

  private get suggestedConfig(): SuggestedValidationSummaryFieldComponentConfigFrame {
    const componentDef = this.formFieldCompMapEntry?.compConfigJson?.component;
    if (
      isTypeFieldDefinitionName<SuggestedValidationSummaryFieldComponentDefinitionFrame>(
        componentDef,
        SuggestedValidationSummaryComponentName
      )
    ) {
      return componentDef.config ?? {};
    }
    return {};
  }
}
