import { importProvidersFrom } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { RedboxPortalCoreModule } from '@researchdatabox/portal-ng-common';
import { AdminFigshareSyncComponent } from './app/admin-figshare-sync.component';

bootstrapApplication(AdminFigshareSyncComponent, {
  providers: [importProvidersFrom(RedboxPortalCoreModule)],
}).catch(error => console.error(error));
