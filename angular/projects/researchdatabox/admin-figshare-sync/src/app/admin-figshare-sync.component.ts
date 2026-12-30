import { Component, inject } from '@angular/core';
import { BaseComponent, I18NextPipe, TranslationService } from '@researchdatabox/portal-ng-common';

import { QueueTabComponent } from './queue-tab.component';

@Component({
  selector: 'admin-figshare-sync',
  standalone: true,
  imports: [I18NextPipe, QueueTabComponent],
  templateUrl: './admin-figshare-sync.component.html',
})
export class AdminFigshareSyncComponent extends BaseComponent {
  private readonly translations = inject(TranslationService);

  protected override async initComponent(): Promise<void> {
    await this.translations.waitForInit();
    this.brandingAndPortalUrl = this.translations.brandingAndPortalUrl;
  }
}
