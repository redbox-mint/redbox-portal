import { RedboxPortalAdminModule } from '@researchdatabox/portal-ng-common';
import { A11yModule } from '@angular/cdk/a11y';
import { NgModule } from '@angular/core';
import { BrowserModule } from '@angular/platform-browser';
import { BrowserAnimationsModule } from '@angular/platform-browser/animations';
import { FormsModule } from '@angular/forms';
// import { NKDatetimeModule } from 'ng2-datetime/ng2-datetime';
import { APP_BASE_HREF, PlatformLocation } from '@angular/common';
import { BsDatepickerModule } from 'ngx-bootstrap/datepicker';
import {
  RedboxPortalCoreServicesModule,
  RedboxPortalRecordsModule,
  trimLastSlashFromUrl,
} from '@researchdatabox/portal-ng-common';
import { ExportComponent } from './export.component';
import { ExportService } from './export.service';

@NgModule({
  declarations: [ExportComponent],
  imports: [
    RedboxPortalAdminModule,
    BrowserModule,
    A11yModule,
    FormsModule,
    BrowserAnimationsModule,
    RedboxPortalCoreServicesModule,
    RedboxPortalRecordsModule,
    BsDatepickerModule,
  ],
  providers: [
    ExportService,
    {
      provide: APP_BASE_HREF,
      useFactory: (s: PlatformLocation) => trimLastSlashFromUrl(s.getBaseHrefFromDOM()),
      deps: [PlatformLocation],
    },
  ],
  bootstrap: [ExportComponent],
})
export class ExportModule {}
