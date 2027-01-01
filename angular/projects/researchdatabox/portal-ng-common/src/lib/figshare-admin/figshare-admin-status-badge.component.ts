import { Component, computed, input } from '@angular/core';
import { I18NextPipe } from '../i18next.pipe';
import { FigshareAdminRecordSummary, FigshareReceipt } from './figshare-admin.models';

type Status = FigshareAdminRecordSummary['status'] | FigshareReceipt['state'] | 'interrupted_upload';

export function figshareStatusStyle(status: Status) {
  switch (status) {
    case 'failed':
    case 'repair_required':
    case 'configuration_error':
      return { tone: 'danger', icon: 'exclamation-triangle' };
    case 'interrupted_upload':
      return { tone: 'warning', icon: 'exclamation-triangle' };
    case 'waiting':
    case 'retrying':
    case 'deleting':
      return { tone: 'warning', icon: 'clock' };
    case 'running':
    case 'uploading':
    case 'completing':
      return { tone: 'info', icon: 'spinner fa-spin' };
    case 'queued':
    case 'initialising':
      return { tone: 'info', icon: 'hourglass-half' };
    case 'synced':
    case 'available':
      return { tone: 'success', icon: 'check-circle' };
    default:
      return { tone: 'neutral', icon: 'minus-circle' };
  }
}

@Component({
  selector: 'rb-figshare-admin-status-badge',
  standalone: true,
  imports: [I18NextPipe],
  template: `
    <span [class]="'badge rb-admin-badge-' + style().tone">
      <i [class]="'fa fa-fw fa-' + style().icon" aria-hidden="true"></i>
      {{ 'figshare-admin-status-' + status() | i18next }}
    </span>
  `,
  styles: `
    .badge {
      white-space: normal;
      border: 1px solid currentColor;
      text-align: start;
      line-height: 1.4;
    }
    .rb-admin-badge-danger {
      color: #7c1f28;
      background: #fcf2f3;
    }
    .rb-admin-badge-warning {
      color: #5c4b14;
      background: #fffdf2;
    }
    .rb-admin-badge-info {
      color: #165260;
      background: #edf9fc;
    }
    .rb-admin-badge-success {
      color: #1f593f;
      background: #effaf2;
    }
    .rb-admin-badge-neutral {
      color: var(--admin-muted, #555);
      background: var(--admin-surface, #f5f5f5);
    }
    @media (prefers-reduced-motion: reduce) {
      .fa-spin {
        animation: none;
      }
    }
  `,
})
export class FigshareAdminStatusBadgeComponent {
  readonly status = input.required<Status>();
  protected readonly style = computed(() => figshareStatusStyle(this.status()));
}
