import { CheckboxDetailFieldDirective, CheckboxWithDetailsComponent } from './component/checkbox-with-details.component';
// Copyright (c) 2023 Queensland Cyber Infrastructure Foundation (http://www.qcif.edu.au/)
//
// GNU GENERAL PUBLIC LICENSE
//    Version 2, June 1991
//
// This program is free software; you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation; either version 2 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License along
// with this program; if not, write to the Free Software Foundation, Inc.,
// 51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA.
import { NgModule, isDevMode } from '@angular/core';
import { BrowserModule, Title } from '@angular/platform-browser';
import { BrowserAnimationsModule } from '@angular/platform-browser/animations';
import { ReactiveFormsModule } from '@angular/forms';
import {
  FigshareAdminPanelComponent,
  I18NextPipe,
  RedboxPortalCoreModule,
  trimLastSlashFromUrl,
  RecordAuditModule,
} from '@researchdatabox/portal-ng-common';
import { CommonModule, APP_BASE_HREF, PlatformLocation } from '@angular/common';
import { FormComponent } from './form.component';
import { SimpleInputComponent } from './component/simple-input.component';
import { FormService } from './form.service';
import { RepeatableComponent, RepeatableElementLayoutComponent } from './component/repeatable.component';
import { ValidationSummaryFieldComponent } from './component/validation-summary.component';
import { SuggestedValidationSummaryFieldComponent } from './component/suggested-validation-summary.component';
import { GroupFieldComponent } from './component/group.component';
import { DefaultLayoutComponent } from './component/default-layout.component';
import { ActionRowLayoutComponent } from './component/action-row-layout.component';
import { InlineLayoutComponent } from './component/inline-layout.component';
import { FormBaseWrapperComponent } from './component/base-wrapper.component';
import { FormBaseWrapperDirective } from './component/base-wrapper.directive';
import { ContentComponent } from './component/content.component';
import { RelatedObjectDataComponent } from './component/related-object-data.component';
import { SaveButtonComponent } from './component/save-button.component';
import { SaveStatusComponent } from './component/save-status.component';
import { IntegrationStatusComponent } from './component/integration-status.component';
import { VersionedPdfDownloadComponent } from './component/versioned-pdf-download.component';
import { WorkspaceSelectorComponent } from './component/workspace.component';
import { CancelButtonComponent } from './component/cancel-button.component';
import { DeleteButtonComponent } from './component/delete-button.component';
import { TabNavButtonComponent } from './component/tab-nav-button.component';
import { TabComponent, TabComponentLayout, TabContentComponent } from './component/tab.component';
import { AccordionComponent, AccordionPanelComponent } from './component/accordion.component';
import { TextAreaComponent } from './component/text-area.component';
import { DropdownInputComponent } from './component/dropdown-input.component';
import { CheckboxInputComponent } from './component/checkbox-input.component';
import { RadioInputComponent } from './component/radio-input.component';
import { QuestionTreeComponent } from './component/question-tree.component';
import { provideStore } from '@ngrx/store';
import { provideEffects } from '@ngrx/effects';
import { provideFormFeature } from './form-state';
import { FormStateFacade } from './form-state/facade/form-state.facade';
import { FormComponentEventBus } from './form-state/events/form-component-event-bus.service';
import { DateInputComponent } from './component/date-input.component';
import { CheckboxTreeComponent } from './component/checkbox-tree.component';
import { RecordSelectorComponent } from './component/record-selector.component';
import { BsDatepickerModule } from 'ngx-bootstrap/datepicker';
import { TypeaheadModule } from 'ngx-bootstrap/typeahead';
import { provideStoreDevtools } from '@ngrx/store-devtools';
import { TypeaheadInputComponent } from './component/typeahead-input.component';
import { RichTextEditorComponent } from './component/rich-text-editor.component';
import { TiptapEditorDirective } from 'ngx-tiptap';
import { MapComponent } from './component/map.component';
import { FileUploadComponent } from './component/file-upload.component';
import { PDFListComponent } from './component/pdf-list.component';
import { DataLocationComponent } from './component/data-location.component';
import { PublishDataLocationRefreshComponent } from './component/publish-data-location-refresh.component';
import { PublishDataLocationSelectorComponent } from './component/publish-data-location-selector.component';
import { RecordMetadataRetrieverComponent } from './component/record-metadata-retriever.component';
import { A11yModule } from '@angular/cdk/a11y';
import { FieldErrorSummaryComponent } from './component/field-error-summary.component';
import { ConfirmationDialogService } from './confirmation-dialog.service';
import { ConfirmationDialogComponent } from './component/confirmation-dialog.component';
import { FormDebugPanelComponent } from './form-debug/form-debug-panel.component';
import { FormDebugModelTabComponent } from './form-debug/form-debug-model-tab.component';
import { FormDebugConfigTabComponent } from './form-debug/form-debug-config-tab.component';
import { FormDebugEventsTabComponent } from './form-debug/form-debug-events-tab.component';
import { RecordAuditLauncherComponent } from './record-audit/record-audit-launcher.component';
import { FormConflictPresenterComponent } from './component/form-conflict-presenter.component';
import { FormRuntimeActionsComponent } from './generation/form-runtime-actions.component';
import { GenerationSidePanelComponent } from './generation/generation-side-panel.component';
import { GenerationProvenanceBadgeComponent } from './generation/generation-provenance-badge.component';
import { provideGenerationFeature } from './generation/state/providers';

/**
 * Bootstrap-only form application hosted by the server-rendered edit/view
 * pages. Those pages own navigation, so this module deliberately has no
 * Angular Router configuration; native exits are protected by FormComponent's
 * `beforeunload` listener.
 */
@NgModule({
  declarations: [
    FieldErrorSummaryComponent,
    DefaultLayoutComponent,
    ActionRowLayoutComponent,
    InlineLayoutComponent,
    FormBaseWrapperComponent,
    FormBaseWrapperDirective,
    FormComponent,
    SimpleInputComponent,
    ContentComponent,
    RelatedObjectDataComponent,
    TextAreaComponent,
    RepeatableComponent,
    RepeatableElementLayoutComponent,
    ValidationSummaryFieldComponent,
    SuggestedValidationSummaryFieldComponent,
    GroupFieldComponent,
    SaveButtonComponent,
    SaveStatusComponent,
    IntegrationStatusComponent,
    WorkspaceSelectorComponent,
    CancelButtonComponent,
    DeleteButtonComponent,
    TabNavButtonComponent,
    TabComponent,
    TabContentComponent,
    TabComponentLayout,
    AccordionComponent,
    AccordionPanelComponent,
    DropdownInputComponent,
    CheckboxInputComponent,
    CheckboxWithDetailsComponent,
    CheckboxDetailFieldDirective,
    RadioInputComponent,
    DateInputComponent,
    QuestionTreeComponent,
    CheckboxTreeComponent,
    RecordSelectorComponent,
    TypeaheadInputComponent,
    RichTextEditorComponent,
    MapComponent,
    FileUploadComponent,
    PDFListComponent,
    RecordMetadataRetrieverComponent,
    // Dedicated V5 replacement for the legacy publish-data-location refresh button.
    PublishDataLocationRefreshComponent,
    DataLocationComponent,
    PublishDataLocationSelectorComponent,
    FormDebugPanelComponent,
    FormDebugModelTabComponent,
    FormDebugConfigTabComponent,
    FormDebugEventsTabComponent,
    ConfirmationDialogComponent,
    FormConflictPresenterComponent,
    RecordAuditLauncherComponent,
    FormRuntimeActionsComponent,
    GenerationSidePanelComponent,
    GenerationProvenanceBadgeComponent,
  ],
  imports: [
    CommonModule,
    BrowserModule,
    ReactiveFormsModule,
    RedboxPortalCoreModule,
    I18NextPipe,
    VersionedPdfDownloadComponent,
    FigshareAdminPanelComponent,
    BrowserAnimationsModule,
    TiptapEditorDirective,
    BsDatepickerModule.forRoot(),
    TypeaheadModule.forRoot(),
    A11yModule,
    RecordAuditModule,
  ],
  providers: [
    {
      provide: APP_BASE_HREF,
      useFactory: (s: PlatformLocation) => trimLastSlashFromUrl(s.getBaseHrefFromDOM()),
      deps: [PlatformLocation],
    },
    Title,
    FormService,
    FormStateFacade,
    FormComponentEventBus,
    ConfirmationDialogService,
    provideStore(),
    provideEffects(),
    provideFormFeature(),
    provideGenerationFeature(),
    provideStoreDevtools({ maxAge: 25, logOnly: !isDevMode() }),
  ],
  bootstrap: [FormComponent],
})
export class FormModule {}

// Integration contract only: an SPA host must register this on its form route.
export { formConflictCanDeactivateGuard } from './form-conflict-navigation.guard';
export type { ConflictNavigationAwareForm } from './form-conflict-navigation.guard';
