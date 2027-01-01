import { APP_BASE_HREF, PlatformLocation } from '@angular/common';
import { importProvidersFrom } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { RedboxPortalCoreServicesModule, trimLastSlashFromUrl } from '@researchdatabox/portal-ng-common';
import { FormConfigEditorComponent } from './app/form-config-editor.component';

bootstrapApplication(FormConfigEditorComponent, {
  providers: [
    importProvidersFrom(RedboxPortalCoreServicesModule),
    {
      provide: APP_BASE_HREF,
      useFactory: (location: PlatformLocation) => trimLastSlashFromUrl(location.getBaseHrefFromDOM()),
      deps: [PlatformLocation],
    },
  ],
}).catch(error => console.error(error));
