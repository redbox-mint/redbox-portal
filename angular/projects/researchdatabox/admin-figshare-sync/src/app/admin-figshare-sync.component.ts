import { Component, ElementRef, inject, signal } from '@angular/core';
import { AdminTabsDirective, BaseComponent, I18NextPipe, TranslationService } from '@researchdatabox/portal-ng-common';

import { QueueTabComponent } from './queue-tab.component';

@Component({
  selector: 'admin-figshare-sync',
  standalone: true,
  imports: [AdminTabsDirective, I18NextPipe, QueueTabComponent],
  templateUrl: './admin-figshare-sync.component.html'
})
export class AdminFigshareSyncComponent extends BaseComponent {
  private readonly translations = inject(TranslationService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly activeTab = signal<'queue' | 'migration'>('queue');
  protected migrationEnabled = false;

  protected override async initComponent(): Promise<void> {
    await this.translations.waitForInit();
    this.brandingAndPortalUrl = this.translations.brandingAndPortalUrl;
    this.migrationEnabled = this.host.nativeElement.dataset['migrationEnabled'] === 'true';
  }
}
