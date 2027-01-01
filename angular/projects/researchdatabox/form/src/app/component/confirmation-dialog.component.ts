import { Component, computed, inject, ChangeDetectionStrategy } from '@angular/core';
import { ConfirmationDialogService } from '../confirmation-dialog.service';

@Component({
  selector: 'redbox-confirmation-dialog',
  template: `
    @if (dialog()) {
      <div
        class="modal fade show d-block rb-form-modal-overlay"
        tabindex="-1"
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirmationDialogTitle"
        aria-describedby="confirmationDialogMessage"
        (keydown.escape)="cancel()"
      >
        <div class="modal-dialog" role="document">
          <div class="modal-content" cdkTrapFocus [cdkTrapFocusAutoCapture]="true">
            <div class="modal-header">
              <h2 id="confirmationDialogTitle" class="modal-title h5">{{ title() | i18next }}</h2>
              <button
                type="button"
                class="btn-close"
                (click)="cancel()"
                [attr.aria-label]="'@close-button' | i18next"
              ></button>
            </div>
            <div class="modal-body">
              <p id="confirmationDialogMessage">{{ $safeNavigationMigration(dialog()?.message) | i18next }}</p>
            </div>
            <div class="modal-footer">
              <button type="button" class="btn btn-secondary" (click)="cancel()" cdkFocusInitial>
                {{ cancelLabel() | i18next }}
              </button>
              <button type="button" [class]="confirmButtonClass()" (click)="confirm()">
                {{ confirmLabel() | i18next }}
              </button>
            </div>
          </div>
        </div>
      </div>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class ConfirmationDialogComponent {
  private readonly confirmationDialogService = inject(ConfirmationDialogService);
  protected readonly dialog = this.confirmationDialogService.dialog;
  protected readonly title = computed(() => this.dialog()?.title ?? '@form-confirm-dialog-title');
  protected readonly confirmLabel = computed(() => this.dialog()?.confirmLabel ?? '@form-confirm-dialog-yes');
  protected readonly cancelLabel = computed(() => this.dialog()?.cancelLabel ?? '@form-confirm-dialog-no');
  protected readonly confirmButtonClass = computed(() => this.dialog()?.confirmButtonClass ?? 'btn btn-danger');

  confirm(): void {
    this.confirmationDialogService.resolve(true);
  }

  cancel(): void {
    this.confirmationDialogService.resolve(false);
  }
}
