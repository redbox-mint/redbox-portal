import { AfterViewInit, Component, Input, OnDestroy, Injector, inject, ChangeDetectionStrategy, signal } from "@angular/core";
import { ConfigService, FormFieldBaseComponent, FormFieldCompMapEntry, FormFieldModel } from "@researchdatabox/portal-ng-common";
import {
    DataLocationAttachmentValue,
    DataLocationComponentName,
    DataLocationFieldComponentConfig,
    DataLocationFieldComponentConfigOutline,
    DataLocationModelName,
    DataLocationModelValueType,
    DataLocationOption,
    DataLocationValueType,
    FileUploadSourceType
} from "@researchdatabox/sails-ng-common";
import type { default as Uppy, UppyFile } from "@uppy/core";
import type Dashboard from "@uppy/dashboard";
import type Tus from "@uppy/tus";
import { Subscription } from "rxjs";
import { FormComponent } from "../form.component";
import { FormComponentEventBus, FormSaveSuccessEvent } from "../form-state/events";
import {FormService} from "../form.service";
import type { UppyDependencies } from "./file-upload.component";
import { prepareUploadForCreate } from "./prepare-upload-for-create";

const pendingOid = "pending-oid";

type UppyMeta = Record<string, unknown>;
type UppyBody = Record<string, unknown>;

interface UppySuccessResponse {
    uploadURL?: string;
    body?: {
        uploadURL?: string;
    };
}

interface CsrfConfigShape {
    csrfToken?: unknown;
}

interface CompanionAuthProvider {
    login: (args: unknown) => Promise<unknown>;
    setAuthToken: (token: string) => Promise<unknown> | unknown;
    setCompanionHeaders?: (headers: Record<string, string>) => void;
    __redboxAuthFallbackInstalled?: boolean;
}

interface UppyProviderPlugin {
    provider?: CompanionAuthProvider;
}

interface TusPlugin extends Tus<UppyMeta, UppyBody> {
    setOptions(options: unknown): void;
}

interface DraftLocation {
    type: string;
    location: string;
    notes: string;
    isc?: string;
}

export class DataLocationModel extends FormFieldModel<DataLocationModelValueType> {
    protected override logName = DataLocationModelName;
}

@Component({
    selector: "redbox-data-location",
    templateUrl: "./data-location.component.html",
    styleUrls: ["./data-location.component.scss"],
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false
})
export class DataLocationComponent extends FormFieldBaseComponent<DataLocationModelValueType> implements AfterViewInit, OnDestroy {
    protected override logName = DataLocationComponentName;

    @Input() public override model?: DataLocationModel;

    public uppyDashboardNote = "@form-file-upload-max-size";
    public allowUploadWithoutSave = false;
    public restrictions?: Record<string, unknown>;
    public enabledSources: FileUploadSourceType[] = [];
    public companionUrl?: string;
    public tusHeaders: Record<string, string> = {};
    public notesEnabled = true;
    public get iscEnabled(): boolean { return this.getBooleanProperty('iscEnabled', false); }
    public set iscEnabled(value: boolean) { this.setProperty('iscEnabled', value); }
    public iscHeader = "@form-data-location-isc";
    public defaultSelect = "confidential";
    public securityClassificationOptions: DataLocationOption[] = [];
    public locationAddText = "";
    public typeHeader = "@form-data-location-type";
    public locationHeader = "@form-file-upload-location";
    public notesHeader = "@form-file-upload-notes";
    public editNotesButtonText = "@form-data-location-edit";
    public editNotesTitle = "@form-data-location-edit-title";
    public cancelEditNotesButtonText = "@cancel-button";
    public applyEditNotesButtonText = "@form-data-location-apply";
    public editNotesCssClasses = "form-control";
    public dataTypes: DataLocationOption[] = [
        { label: "@form-data-location-type-url", value: "url" },
        { label: "@form-data-location-type-physical", value: "physical" },
        { label: "@form-data-location-type-file", value: "file" },
        { label: "@form-data-location-type-attachment", value: "attachment" }
    ];
    public dataTypePlaceholder = "";
    public dataTypeLookup: Record<string, string> = {
        url: "@form-data-location-type-url",
        physical: "@form-data-location-type-physical",
        file: "@form-data-location-type-file",
        attachment: "@form-data-location-type-attachment"
    };
    public hideNotesForLocationTypes: string[] = [];
    public attachmentText = "@form-file-upload-add-attachment";
    public attachmentTextDisabled = "@form-file-upload-save-before-attach";
    private readonly draft = signal<DraftLocation>(this.createDraftLocation());
    public get draftLocation(): DraftLocation { return this.draft(); }
    public set draftLocation(value: DraftLocation) { this.draft.set(value); }
    public editingNotesIndex = -1;
    public editingNotesValue = "";

    public loadingUploader = false;
    public uploadLoadFailed = false;
    private destroyed = false;
    private uppyInitialisation?: Promise<void>;
    private uppy?: Uppy<UppyMeta, UppyBody>;
    private saveSuccessSub?: Subscription;

    private readonly eventBus = inject(FormComponentEventBus);
    private readonly configService = inject(ConfigService);
    private readonly formService = inject(FormService);

    protected get getFormComponent(): FormComponent {
      return this.formComponent;
    }

    protected override setPropertiesFromComponentMapEntry(formFieldCompMapEntry: FormFieldCompMapEntry): void {
        super.setPropertiesFromComponentMapEntry(formFieldCompMapEntry);
        const cfg = (this.componentDefinition?.config as DataLocationFieldComponentConfigOutline) ?? new DataLocationFieldComponentConfig();
        const cfgRecord = cfg as DataLocationFieldComponentConfigOutline & Record<string, unknown>;
        this.uppyDashboardNote = String(cfg.uppyDashboardNote ?? "@form-file-upload-max-size");
        this.allowUploadWithoutSave = cfg.allowUploadWithoutSave ?? false;
        this.restrictions = cfg.restrictions;
        this.enabledSources = this.normalizedEnabledSources(cfg.enabledSources);
        this.companionUrl = this.resolveCompanionUrl(cfg.companionUrl);
        this.tusHeaders = (cfg.tusHeaders ?? {}) as Record<string, string>;
        this.notesEnabled = cfg.notesEnabled !== false;
        this.iscEnabled = cfg.iscEnabled === true;
        this.iscHeader = String(cfg.iscHeader ?? "@form-data-location-isc");
        this.defaultSelect = String(cfg.defaultSelect ?? "confidential");
        this.securityClassificationOptions = Array.isArray(cfg.securityClassificationOptions) ? cfg.securityClassificationOptions : [];
        this.locationAddText = String(cfg.locationAddText ?? "");
        this.typeHeader = String(cfg.typeHeader ?? "@form-data-location-type");
        this.locationHeader = String(cfg.locationHeader ?? "@form-file-upload-location");
        this.notesHeader = String(cfg.notesHeader ?? "@form-file-upload-notes");
        this.editNotesButtonText = String(cfg.editNotesButtonText ?? "@form-data-location-edit");
        this.editNotesTitle = String(cfg.editNotesTitle ?? "@form-data-location-edit-title");
        this.cancelEditNotesButtonText = String(cfg.cancelEditNotesButtonText ?? "@cancel-button");
        this.applyEditNotesButtonText = String(cfg.applyEditNotesButtonText ?? "@form-data-location-apply");
        this.editNotesCssClasses = String(cfg.editNotesCssClasses ?? "form-control");
        this.dataTypes = Array.isArray(cfg.dataTypes) && cfg.dataTypes.length > 0 ? cfg.dataTypes : this.dataTypes;
        this.dataTypePlaceholder = String(cfg.dataTypePlaceholder ?? "");
        this.dataTypeLookup = cfgRecord["dataTypeLookup"] && typeof cfgRecord["dataTypeLookup"] === "object"
            ? { ...this.dataTypeLookup, ...(cfgRecord["dataTypeLookup"] as Record<string, string>) }
            : this.dataTypeLookup;
        this.hideNotesForLocationTypes = Array.isArray(cfg.hideNotesForLocationTypes) ? cfg.hideNotesForLocationTypes.map(String) : [];
        this.attachmentText = String(cfgRecord["attachmentText"] ?? "@form-file-upload-add-attachment");
        this.attachmentTextDisabled = String(cfgRecord["attachmentTextDisabled"] ?? "@form-file-upload-save-before-attach");
        this.draftLocation = this.createDraftLocation();
    }

    override ngAfterViewInit(): void {
        super.ngAfterViewInit();
        this.saveSuccessSub = this.eventBus.select$("form.save.success").subscribe((event) => this.onSaveSuccess(event));
    }

    ngOnDestroy(): void {
        this.destroyed = true;
        this.saveSuccessSub?.unsubscribe();
        this.saveSuccessSub = undefined;
        this.destroyUppy();
    }

    public get dataLocations(): DataLocationValueType[] {
        return this.normalizeDataLocations(this.formControl.value ?? this.model?.getValue());
    }

    public isEditMode(): boolean {
        return this.getFormComponent.editMode() && !this.isReadonly;
    }

    public isUploadEnabled(): boolean {
        return this.isEditMode() && !this.isDisabled && !this.isReadonly && !this.isUploadBlockedByMissingOid();
    }

    public isNotesHiddenForLocationType(type: string): boolean {
        return this.hideNotesForLocationTypes.includes(String(type ?? ""));
    }

    public hasSelectedDraftType(): boolean {
        return this.isSupportedDraftType(this.draftLocation.type);
    }

    public onDraftTypeChange(nextType: string): void {
        const type = String(nextType ?? "");
        if (!this.isSupportedDraftType(type)) {
            this.draftLocation = {
                ...this.draftLocation,
                type,
                location: "",
                notes: ""
            };
            return;
        }

        this.draftLocation = {
            ...this.draftLocation,
            type,
            location: type === "attachment" ? "" : this.draftLocation.location,
            notes: this.isNotesHiddenForLocationType(type) ? "" : this.draftLocation.notes
        };
    }

    public updateDraftLocation(value: string): void {
        this.draftLocation = { ...this.draftLocation, location: value };
    }

    public updateDraftNotes(value: string): void {
        this.draftLocation = { ...this.draftLocation, notes: value };
    }

    public updateDraftIsc(value: string): void {
        this.draftLocation = { ...this.draftLocation, isc: value };
    }

    public addLocation(): void {
        if (!this.isEditMode() || this.isDisabled || this.isReadonly || !this.isManualDraftType(this.draftLocation.type)) {
            return;
        }
        const location = this.draftLocation.location.trim();
        if (!location) {
            return;
        }
        const newValue: DataLocationValueType = {
            type: this.draftLocation.type,
            location,
            notes: this.notesEnabled && !this.isNotesHiddenForLocationType(this.draftLocation.type)
                ? this.optionalString(this.draftLocation.notes)
                : undefined,
            isc: this.iscEnabled ? this.optionalString(this.draftLocation.isc) : undefined
        };
        this.updateValue([...this.dataLocations, newValue]);
        this.draftLocation = this.createDraftLocation();
    }

    public removeLocation(index: number): void {
        if (!this.isEditMode() || this.isDisabled || this.isReadonly) {
            return;
        }
        const updated = [...this.dataLocations];
        if (index < 0 || index >= updated.length) {
            return;
        }
        updated.splice(index, 1);
        this.updateValue(updated);
        if (this.editingNotesIndex === index) {
            this.cancelEditNotes();
        }
    }

    public prepareForCreate(): string | undefined {
        const editedLocation = this.dataLocations[this.editingNotesIndex];
        if (editedLocation && this.optionalString(this.editingNotesValue) !== editedLocation.notes) {
            return "Use Apply or Cancel to finish editing the data location notes before creating the record.";
        }

        const { type, location, notes, isc } = this.draftLocation;
        const hasDraftNotes = this.notesEnabled && !this.isNotesHiddenForLocationType(type) && notes.trim();
        const hasDraftClassification = this.iscEnabled && this.optionalString(isc) !== this.optionalString(this.defaultSelect);
        if (location.trim() || hasDraftNotes || hasDraftClassification) {
            return type === "attachment"
                ? "Upload the pending attachment or clear its input before creating the record."
                : "Complete the pending data location and use Add, or clear its input before creating the record.";
        }
        return prepareUploadForCreate(this.uppy);
    }

    public async openModal(): Promise<void> {
        if (!this.isUploadEnabled() || this.destroyed) {
            return;
        }
        this.uploadLoadFailed = false;
        this.loadingUploader = true;
        this.requestRender();
        try {
            this.uppyInitialisation ??= this.initialiseUppy();
            await this.uppyInitialisation;
            // The field may have been removed or disabled while the chunk was in flight.
            if (!this.destroyed && this.isVisible && this.isUploadEnabled()) {
                const dashboard = this.uppy?.getPlugin("Dashboard") as Dashboard<UppyMeta, UppyBody>;
                dashboard?.openModal();
            }
        } catch (error) {
            this.destroyUppy();
            if (!this.destroyed) {
                this.uploadLoadFailed = true;
                this.loggerService.error(`${this.logName}: Failed to load uploader.`, error);
            }
        } finally {
            this.uppyInitialisation = undefined;
            this.loadingUploader = false;
            this.requestRender();
        }
    }

    public get attachmentButtonText(): string {
        return this.isUploadBlockedByMissingOid() ? this.attachmentTextDisabled : this.attachmentText;
    }

    public isAttachmentButtonDisabled(): boolean {
        return !this.isUploadEnabled() || this.loadingUploader;
    }

    public startEditNotes(index: number): void {
        const item = this.dataLocations[index];
        if (!item || !this.isEditMode()) {
            return;
        }
        this.editingNotesIndex = index;
        this.editingNotesValue = String(item.notes ?? "");
    }

    public cancelEditNotes(): void {
        this.editingNotesIndex = -1;
        this.editingNotesValue = "";
    }

    public applyEditNotes(): void {
        if (this.editingNotesIndex < 0) {
            return;
        }
        const updated = [...this.dataLocations];
        const current = updated[this.editingNotesIndex];
        if (!current) {
            this.cancelEditNotes();
            return;
        }
        updated[this.editingNotesIndex] = {
            ...current,
            notes: this.optionalString(this.editingNotesValue)
        };
        this.updateValue(updated);
        this.cancelEditNotes();
    }

    public getLocationTypeLabel(item: DataLocationValueType): string {
        return this.translateText(this.dataTypeLookup[String(item?.type ?? "")] ?? String(item?.type ?? ""));
    }

    public getLocationDisplayText(item: DataLocationValueType): string {
        if (item.type === "attachment") {
            return String(item.name ?? item.fileId ?? item.location ?? "");
        }
        return String(item.location ?? "");
    }

    public getLocationHref(item: DataLocationValueType): string {
        if (item.type === "url") {
            return String(item.location ?? "");
        }
        if (item.type === "attachment") {
            const location = String(item.location ?? "").trim();
            if (!location) {
                return "";
            }
            if (/^https?:\/\//i.test(location)) {
                return location;
            }
            const base = String(this.getFormComponent.recordService.brandingAndPortalUrl ?? "").trim();
            if (base) {
                return `${base}${location.startsWith("/") ? "" : "/"}${location}`;
            }
            return `${window.location.origin}${location.startsWith("/") ? "" : "/"}${location}`;
        }
        return "";
    }

    public isLinkLocation(item: DataLocationValueType): boolean {
        if (item.type === "attachment") {
            return !item.pending;
        }
        return item.type === "url";
    }

    private async initialiseUppy(): Promise<void> {
        if (this.uppy || !this.isEditMode()) {
            return;
        }
        if (this.isUploadBlockedByMissingOid()) {
            return;
        }

        const deps = await this.getUppyDependencies();
        if (this.destroyed || !this.isVisible || !this.isUploadEnabled()) {
            return;
        }
        const currentOid = this.resolveOidForUpload();
        const endpoint = this.buildTusEndpoint(currentOid);

        this.uppy = new deps.UppyCtor({
            autoProceed: false,
            restrictions: this.restrictions
        });

        this.uppy.use(deps.DashboardPlugin, {
            inline: false,
            animateOpenClose: currentOid !== pendingOid,
            hideProgressAfterFinish: true,
            proudlyDisplayPoweredByUppy: false,
            note: this.translateText(this.uppyDashboardNote),
            metaFields: this.notesEnabled
                ? [{
                    id: "notes",
                    name: this.translateText("@form-file-upload-notes"),
                    placeholder: this.translateText("@form-file-upload-notes-placeholder")
                }]
                : []
        });

        this.uppy.use(deps.TusPlugin, {
            endpoint,
            headers: this.buildTusHeaders()
        });

        // Kick off an async attempt to populate CSRF headers if available.
        // Also ensure headers are set before uploads by awaiting during file-added.
        void this.ensureTusHeadersContainCsrf();

        this.uppy.on("file-added", async () => {
            await this.ensureTusHeadersContainCsrf();
        });

        this.uppy.on("upload", (_uploadID: string, files: UppyFile<UppyMeta, UppyBody>[]) => {
            this.configureTusEndpointForUpload(files);
        });

        if (this.companionUrl) {
            if (this.enabledSources.includes("dropbox") && deps.DropboxPlugin) {
                this.uppy.use(deps.DropboxPlugin, { companionUrl: this.companionUrl, companionHeaders: this.buildCompanionHeaders() });
            }
            if (this.enabledSources.includes("googleDrive") && deps.GoogleDrivePlugin) {
                this.uppy.use(deps.GoogleDrivePlugin, { companionUrl: this.companionUrl, companionHeaders: this.buildCompanionHeaders() });
                this.installProviderAuthFallback("GoogleDrive", ["companion-GoogleDrive-auth-token"], ["uppyAuthToken--googledrive", "uppyAuthToken--drive"]);
            }
            if (this.enabledSources.includes("onedrive") && deps.OneDrivePlugin) {
                this.uppy.use(deps.OneDrivePlugin, { companionUrl: this.companionUrl, companionHeaders: this.buildCompanionHeaders() });
                this.installProviderAuthFallback("OneDrive", ["companion-OneDrive-auth-token"], ["uppyAuthToken--onedrive"]);
            }
        }

        this.uppy.on("upload-success", (file: UppyFile<UppyMeta, UppyBody> | undefined, response: UppySuccessResponse) => {
            if (this.destroyed) {
                return;
            }
            const uploadUrl = this.resolveUploadUrl(response);
            const fileId = this.extractFileId(uploadUrl);
            const oidForUpload = this.resolveOidForUpload();
            const attachment: DataLocationAttachmentValue = {
                type: "attachment",
                pending: oidForUpload === pendingOid,
                location: this.toRelativeAttachmentLocation(uploadUrl, oidForUpload, fileId),
                uploadUrl,
                fileId,
                name: String(file?.meta?.name ?? file?.name ?? ""),
                mimeType: String(file?.type ?? "") || undefined,
                notes: this.notesEnabled ? this.optionalString(String(file?.meta?.["notes"] ?? this.draftLocation.notes ?? "")) : undefined,
                size: file?.size && Number.isFinite(file.size) ? Number(file.size) : undefined,
                isc: this.iscEnabled ? this.optionalString(this.draftLocation.isc) : undefined
            };
            this.updateValue([...this.dataLocations, attachment]);
            this.draftLocation = this.createDraftLocation();
        });
    }

    private destroyUppy(): void {
        this.uppy?.destroy?.();
        this.uppy = undefined;
    }

    private onSaveSuccess(event: FormSaveSuccessEvent): void {
        const finalOid = String(event?.oid ?? this.getFormComponent.trimmedParams.oid() ?? "").trim();
        if (!finalOid || finalOid === pendingOid) {
            return;
        }

        const current = this.dataLocations;
        const pendingMarker = `/record/${pendingOid}/`;
        const finalMarker = `/record/${finalOid}/`;
        const rewritten = current.map((item) => {
            if (item.type !== "attachment") {
                return item;
            }
            return {
                ...item,
                location: String(item.location ?? "").split(pendingMarker).join(finalMarker),
                uploadUrl: String(item.uploadUrl ?? "").split(pendingMarker).join(finalMarker),
                pending: false
            };
        });
        this.updateValue(rewritten, false);

        if (this.uppy) {
            const endpoint = this.buildTusEndpoint(finalOid);
            const tusPlugin = this.uppy.getPlugin("Tus") as unknown as TusPlugin;
            tusPlugin?.setOptions?.({ endpoint });
            if (tusPlugin?.opts) {
                tusPlugin.opts["endpoint"] = endpoint;
            }
        }
    }

    private updateValue(nextValue: DataLocationValueType[], markDirty = true): void {
        this.formControl.setValue(nextValue);
        if (markDirty) {
            this.formControl.markAsDirty();
        }
        this.formControl.markAsTouched();
    }

    private createDraftLocation(): DraftLocation {
        return {
            type: this.dataTypePlaceholder ? "" : this.defaultDraftType(),
            location: "",
            notes: "",
            isc: this.iscEnabled ? this.defaultSelect : undefined
        };
    }

    private defaultDraftType(): string {
        return this.dataTypes[0]?.value ?? "url";
    }

    private translateText(value: string): string {
        return this.formService.translate(value);
    }

    private isUploadBlockedByMissingOid(): boolean {
        const oid = this.getFormComponent.trimmedParams.oid();
        return !oid && !this.allowUploadWithoutSave;
    }

    private resolveOidForUpload(): string {
        return this.getFormComponent.trimmedParams.oid() || (this.allowUploadWithoutSave ? pendingOid : "");
    }

    private buildTusEndpoint(oid: string, useCompanionRoute = false): string {
        const base = String(this.getFormComponent.recordService.brandingAndPortalUrl ?? "").trim();
        if (useCompanionRoute) {
            return `${base}/companion/record/${oid}/attach`;
        }
        return `${base}/record/${oid}/attach`;
    }

    private configureTusEndpointForUpload(files?: UppyFile<UppyMeta, UppyBody>[]): void {
        if (!this.uppy) {
            return;
        }
        const hasRemoteSource = (files ?? []).some((file) => file?.isRemote === true);
        const endpoint = this.buildTusEndpoint(this.resolveOidForUpload(), hasRemoteSource);
        const tusPlugin = this.uppy.getPlugin("Tus") as unknown as TusPlugin;
        tusPlugin?.setOptions?.({ endpoint });
        const tusOpts = (tusPlugin as unknown as { opts?: Record<string, unknown> })?.opts;
        if (tusOpts) {
            tusOpts["endpoint"] = endpoint;
        }
    }

    private resolveUploadUrl(response: UppySuccessResponse): string {
        return String(response?.uploadURL ?? response?.body?.uploadURL ?? "").trim();
    }

    private extractFileId(uploadUrl: string): string {
        const raw = uploadUrl.split("?")[0];
        const parts = raw.split("/").filter(Boolean);
        return parts[parts.length - 1] ?? "";
    }

    private toRelativeAttachmentLocation(uploadUrl: string, oid: string, fileId: string): string {
        if (!uploadUrl) {
            return `/record/${oid}/attach/${fileId}`;
        }
        const noQuery = uploadUrl.split("?")[0];
        try {
            return this.extractRelativePath(new URL(noQuery).pathname, oid, fileId);
        } catch {
            return this.extractRelativePath(noQuery, oid, fileId);
        }
    }

    private extractRelativePath(path: string, oid: string, fileId: string): string {
        const marker = "/record/";
        const markerIndex = String(path ?? "").indexOf(marker);
        if (markerIndex >= 0) {
            return String(path).slice(markerIndex);
        }
        return `/record/${oid}/attach/${fileId}`;
    }

    private normalizedEnabledSources(enabledSources?: FileUploadSourceType[]): FileUploadSourceType[] {
        const valid: FileUploadSourceType[] = ["dropbox", "googleDrive", "onedrive"];
        const sourceSet = new Set<FileUploadSourceType>();
        for (const source of enabledSources ?? []) {
            if (valid.includes(source)) {
                sourceSet.add(source);
            }
        }
        return Array.from(sourceSet);
    }

    private normalizeDataLocations(value: unknown): DataLocationValueType[] {
        if (!Array.isArray(value)) {
            return [];
        }
        return value
            .filter((item) => item && typeof item === "object")
            .map((item) => item as Partial<DataLocationValueType & DataLocationAttachmentValue>)
            .map((item) => {
                const type = String(item.type ?? "url");
                if (type === "attachment") {
                    return {
                        type: "attachment",
                        attachmentId: this.optionalString(item.attachmentId),
                        location: String(item.location ?? ""),
                        uploadUrl: String(item.uploadUrl ?? ""),
                        fileId: String(item.fileId ?? ""),
                        name: String(item.name ?? ""),
                        mimeType: item.mimeType ? String(item.mimeType) : undefined,
                        notes: this.optionalString(item.notes),
                        isc: this.optionalString(item.isc),
                        size: Number.isFinite(item.size) ? Number(item.size) : undefined,
                        pending: item.pending === true
                    } satisfies DataLocationAttachmentValue;
                }

                return {
                    type: this.isManualDraftType(type) ? type : "url",
                    attachmentId: this.optionalString(item.attachmentId),
                    location: String(item.location ?? ""),
                    notes: this.optionalString(item.notes),
                    isc: this.optionalString(item.isc)
                } as DataLocationValueType;
            });
    }

    private buildTusHeaders(csrfToken?: string): Record<string, string> {
        const headers = { ...this.tusHeaders };
        const resolvedCsrfToken = String(csrfToken ?? this.resolveImmediateCsrfToken() ?? "").trim();
        if (resolvedCsrfToken && !headers["X-CSRF-Token"]) {
            headers["X-CSRF-Token"] = resolvedCsrfToken;
        }
        return headers;
    }

    private resolveImmediateCsrfToken(): string {
        const directToken = String(this.configService.csrfToken ?? "").trim();
        if (directToken) {
            return directToken;
        }
        const cfg = this.configService.getConfig();
        if (cfg && typeof cfg.then !== "function") {
            return String(this.readCsrfToken(cfg) ?? "").trim();
        }
        return "";
    }

    private buildCompanionHeaders(token?: string): Record<string, string> {
        const csrfToken = this.buildTusHeaders(token)["X-CSRF-Token"];
        return csrfToken ? { "X-CSRF-Token": csrfToken } : {};
    }

    private async ensureTusHeadersContainCsrf(): Promise<void> {
        if (this.tusHeaders["X-CSRF-Token"]) {
            return;
        }
        const cfgPromise = this.configService.getConfig();
        if (!cfgPromise || typeof cfgPromise.then !== "function") {
            return;
        }
        try {
            const cfg = await cfgPromise;
            const token = String(this.readCsrfToken(cfg) ?? this.configService.csrfToken ?? "").trim();
            if (!token || !this.uppy) {
                return;
            }
            const headers = this.buildTusHeaders(token);
            this.tusHeaders = headers;
            const tusPlugin = this.uppy.getPlugin("Tus") as unknown as TusPlugin;
            tusPlugin?.setOptions?.({ headers });
            if (tusPlugin?.opts) {
                tusPlugin.opts["headers"] = headers;
            }
            for (const id of ["Dropbox", "GoogleDrive", "OneDrive"]) {
                const plugin = this.uppy.getPlugin(id);
                if (this.isProviderPlugin(plugin)) {
                    plugin.provider?.setCompanionHeaders?.(this.buildCompanionHeaders(token));
                }
            }
        } catch (err) {
            this.loggerService.error("ensureTusHeadersContainCsrf: failed to load config for CSRF token", err);
        }
    }

    private readCsrfToken(config: unknown): string | undefined {
        if (!config || typeof config !== "object") {
            return undefined;
        }
        return String((config as CsrfConfigShape).csrfToken ?? "").trim() || undefined;
    }

    private installProviderAuthFallback(pluginId: string, tokenStorageKeys: string[], cookieNames: string[]): void {
        if (!this.uppy) {
            return;
        }
        const plugin = this.uppy.getPlugin(pluginId);
        if (!this.isProviderPlugin(plugin)) {
            return;
        }
        const provider = plugin.provider;
        if (!provider || typeof provider.login !== "function" || typeof provider.setAuthToken !== "function") {
            return;
        }
        if (provider.__redboxAuthFallbackInstalled) {
            return;
        }

        const originalLogin = provider.login.bind(provider);
        provider.login = async (args: unknown) => {
            try {
                return await originalLogin(args);
            } catch (err: unknown) {
                const message = String((err as { message?: unknown })?.message ?? "");
                if (message.includes("Auth window was closed by the user")) {
                    const token = this.findCompanionToken(tokenStorageKeys, cookieNames);
                    if (token) {
                        await provider.setAuthToken(token);
                        return;
                    }
                }
                throw err;
            }
        };
        provider.__redboxAuthFallbackInstalled = true;
    }

    private isProviderPlugin(plugin: unknown): plugin is UppyProviderPlugin {
        return !!plugin && typeof plugin === "object" && "provider" in plugin;
    }

    private findCompanionToken(tokenStorageKeys: string[], cookieNames: string[]): string | undefined {
        for (const key of tokenStorageKeys) {
            const token = String(localStorage.getItem(key) ?? "").trim();
            if (token) {
                return token;
            }
        }
        const rawCookie = String(document.cookie ?? "");
        if (!rawCookie) {
            return undefined;
        }
        const segments = rawCookie.split(";");
        for (const name of cookieNames) {
            for (const rawSegment of segments) {
                const segment = rawSegment.trim();
                if (!segment.startsWith(`${name}=`)) {
                    continue;
                }
                const value = segment.substring(name.length + 1).trim();
                if (!value) {
                    continue;
                }
                try {
                    return decodeURIComponent(value);
                } catch {
                    return value;
                }
            }
        }
        return undefined;
    }

    private resolveCompanionUrl(companionUrl?: string): string | undefined {
        const raw = this.optionalString(companionUrl);
        const base = this.optionalString(this.getFormComponent.recordService.brandingAndPortalUrl);

        let resolved: string | undefined;

        if (raw) {
            // Absolute HTTP(S) URL or protocol-relative URL: use as-is (later trim trailing slash).
            if (/^https?:\/\//i.test(raw) || raw.startsWith("//")) {
                resolved = raw;
            } else if (raw.startsWith("/")) {
                // Path relative to branding/portal base.
                if (base) {
                    const normalizedBase = base.replace(/\/+$/, "");
                    resolved = normalizedBase + raw;
                } else {
                    resolved = raw;
                }
            } else {
                // Relative segment: append to base if available, otherwise return as-is.
                if (base) {
                    const normalizedBase = base.replace(/\/+$/, "");
                    const normalizedSegment = raw.replace(/^\/+/, "");
                    resolved = `${normalizedBase}/${normalizedSegment}`;
                } else {
                    resolved = raw;
                }
            }
        } else if (base) {
            // No explicit companionUrl: default to `${base}/companion`.
            const normalizedBase = base.replace(/\/+$/, "");
            resolved = `${normalizedBase}/companion`;
        }

        if (!resolved) {
            return undefined;
        }

        // Strip trailing slashes for consistency (but preserve protocol-relative `//` prefix).
        const matchProtocolRelative = resolved.match(/^(\/\/[^/]+)(\/.*)?$/);
        if (matchProtocolRelative) {
            const hostPart = matchProtocolRelative[1];
            const pathPart = matchProtocolRelative[2] ?? "";
            const normalizedPath = pathPart.replace(/\/+$/, "");
            return hostPart + normalizedPath;
        }

        return resolved.replace(/\/+$/, "");
    }

    protected async getUppyDependencies(): Promise<UppyDependencies> {
        const testDeps = (globalThis as Record<string, unknown>)["__redboxFileUploadUppyDeps"];
        if (testDeps && typeof testDeps === "object") {
            const deps = testDeps as UppyDependencies;
            if (deps.UppyCtor && deps.DashboardPlugin && deps.TusPlugin) {
                return deps;
            }
        }
        const { loadUppyDependencies } = await import('./file-upload.runtime');
        return loadUppyDependencies(this.companionUrl ? this.enabledSources : []);
    }

    private optionalString(value: unknown): string | undefined {
        const trimmed = String(value ?? "").trim();
        return trimmed || undefined;
    }

    private isSupportedDraftType(type: string): type is DataLocationValueType["type"] {
        return type === "url" || type === "physical" || type === "file" || type === "attachment";
    }

    private isManualDraftType(type: string): type is "url" | "physical" | "file" {
        return type === "url" || type === "physical" || type === "file";
    }
}
