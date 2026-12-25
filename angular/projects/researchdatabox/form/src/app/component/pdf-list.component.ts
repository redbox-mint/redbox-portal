import { Component, HostListener, Injector, Input, inject, signal, LOCALE_ID, ChangeDetectionStrategy } from "@angular/core";
import { FormFieldBaseComponent, FormFieldCompMapEntry, FormFieldModel, HandlebarsTemplateService } from "@researchdatabox/portal-ng-common";
import {
  DynamicScriptResponse, handlebarsTemplate,
  PDFListComponentName,
  PDFListFieldComponentConfig,
  PDFListFieldComponentConfigOutline,
  PDFListModelName,
  PDFListModelValueType,
  RecordAttachment
} from "@researchdatabox/sails-ng-common";
import { FormComponent } from "../form.component";
import { FormService } from "../form.service";
import { escapeRegExp as _escapeRegExp, isArray as _isArray, isEmpty as _isEmpty, toNumber as _toNumber } from "lodash-es";
import { DateTime } from "luxon";

interface PDFListAttachmentView extends RecordAttachment {
    formattedDateUpdated: string;
    timestampMs: number;
}

export class PDFListModel extends FormFieldModel<PDFListModelValueType> {
    protected override logName = PDFListModelName;
}

@Component({
    selector: "redbox-pdf-list",
    templateUrl: "./pdf-list.component.html",
    styleUrls: ["./pdf-list.component.scss"],
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false
})
export class PDFListComponent extends FormFieldBaseComponent<PDFListModelValueType> {
    protected override logName = PDFListComponentName;

    @Input() public override model?: PDFListModel;

    private readonly attachmentsLoadWarningValue = signal(false);
    public get attachmentsLoadWarning(): boolean { return this.attachmentsLoadWarningValue(); }
    public set attachmentsLoadWarning(value: boolean) { this.attachmentsLoadWarningValue.set(value); }
    private readonly attachmentsLoadingValue = signal(false);
    public get attachmentsLoading(): boolean { return this.attachmentsLoadingValue(); }
    public set attachmentsLoading(value: boolean) { this.attachmentsLoadingValue.set(value); }
    private attachmentsRequest = 0;
    private attachmentsContext = '';

    public ngOnDestroy(): void {
        ++this.attachmentsRequest;
        this.attachmentsLoading = false;
    }

    public startsWith = "rdmp-pdf";
    public recentPdfLimit = 5;
    public showVersionCounter = false;
    public showVersionColumn = false;
    public versionColumnValueField = "";
    public versionColumnLabelKey = "";
    public useVersionLabelForFileName = false;
    public downloadBtnLabel = "Download a PDF of this plan";
    public downloadPreviousBtnLabel = "Download a previous version";
    public downloadPrefix = "rdmp";
    public fileNameTemplate = "";
    public pdfAttachments: PDFListAttachmentView[] = [];
    public latestPdf: PDFListAttachmentView | null = null;
    private readonly historyModalVisible = signal(false);
    public get showHistoryModal(): boolean { return this.historyModalVisible(); }
    public set showHistoryModal(value: boolean) { this.historyModalVisible.set(value); }
    private readonly historyMenuVisible = signal(false);
    public get showHistoryMenu(): boolean { return this.historyMenuVisible(); }
    public set showHistoryMenu(value: boolean) { this.historyMenuVisible.set(value); }

    private readonly injector = inject(Injector);
    private readonly formService = inject(FormService);
    private readonly locale = inject(LOCALE_ID);
    private readonly handlebarsTemplateService = inject(HandlebarsTemplateService);
    private compiledItems?: DynamicScriptResponse;
    private fileNameTemplatePath: Array<string | number> = [];

    protected get getFormComponent(): FormComponent {
        return this.injector.get(FormComponent);
    }

    protected override setPropertiesFromComponentMapEntry(formFieldCompMapEntry: FormFieldCompMapEntry): void {
        super.setPropertiesFromComponentMapEntry(formFieldCompMapEntry);
        const cfg = (this.componentDefinition?.config as PDFListFieldComponentConfigOutline) ?? new PDFListFieldComponentConfig();

        this.startsWith = String(cfg.startsWith ?? "rdmp-pdf");
        this.recentPdfLimit = Number.isFinite(cfg.recentPdfLimit) ? Math.max(1, Number(cfg.recentPdfLimit)) : 5;
        this.showVersionCounter = cfg.showVersionCounter === true;
        this.showVersionColumn = cfg.showVersionColumn === true;
        this.versionColumnValueField = String(cfg.versionColumnValueField ?? "");
        this.versionColumnLabelKey = String(cfg.versionColumnLabelKey ?? "");
        this.useVersionLabelForFileName = cfg.useVersionLabelForFileName ?? this.showVersionColumn;
        this.downloadBtnLabel = String(cfg.downloadBtnLabel ?? "@pdf-download");
        this.downloadPreviousBtnLabel = String(cfg.downloadPreviousBtnLabel ?? "@pdf-download-previous");
        this.downloadPrefix = this.translate(String(cfg.downloadPrefix ?? "rdmp"));
        this.fileNameTemplate = String(cfg.fileNameTemplate ?? "");
        this.fileNameTemplatePath = [...(formFieldCompMapEntry?.lineagePaths?.formConfig ?? []), "component", "config", "fileNameTemplate"];
    }

    protected override async initData(): Promise<void> {
        await Promise.all([this.prepareFileNameTemplate(), this.loadAttachments()]);
    }

    public get previousPdfAttachments(): PDFListAttachmentView[] {
        return this.pdfAttachments.slice(1);
    }

    public get recentPdfAttachments(): PDFListAttachmentView[] {
        return this.pdfAttachments.slice(0, this.recentPdfLimit);
    }

    public get hasHistory(): boolean {
        return this.previousPdfAttachments.length > 0;
    }

    public get hasMoreThanRecent(): boolean {
        return this.pdfAttachments.length > this.recentPdfLimit;
    }

    public async loadAttachments(): Promise<void> {
        const request = ++this.attachmentsRequest;
        const oid = String(this.getFormComponent.trimmedParams.oid() ?? "").trim();
        const prefix = this.startsWith;
        const context = JSON.stringify([oid, prefix]);
        if (context !== this.attachmentsContext) {
            this.attachmentsContext = context;
            this.pdfAttachments = [];
            this.latestPdf = null;
            this.attachmentsLoadWarning = false;
        }
        const isCurrent = () => request === this.attachmentsRequest &&
            oid === String(this.getFormComponent.trimmedParams.oid() ?? "").trim() && prefix === this.startsWith;
        this.attachmentsLoading = false;
        if (!oid) {
            this.attachmentsLoadWarning = false;
            this.applyAttachments([]);
            return;
        }

        const matchingExpression = this.getGeneratedPdfLabelExpression();
        this.attachmentsLoading = true;
        try {
            const allAttachments = await this.getFormComponent.recordService.getAttachments(oid);
            const pdfAttachments = (allAttachments ?? [])
                .filter((attachment: RecordAttachment) => matchingExpression.test(String(attachment?.label ?? "")))
                .map((attachment: RecordAttachment) => this.toAttachmentView(attachment, matchingExpression))
                .sort((a: PDFListAttachmentView, b: PDFListAttachmentView) => b.timestampMs - a.timestampMs);

            if (!isCurrent()) return;
            this.applyAttachments(pdfAttachments);
            this.attachmentsLoadWarning = false;
        } catch (error) {
            this.loggerService.error(`${this.logName}: failed to load PDF attachments for oid '${oid}'.`, error);
            if (isCurrent()) this.attachmentsLoadWarning = true;
        } finally {
            if (request === this.attachmentsRequest) this.attachmentsLoading = false;
        }
    }

    public getDownloadUrl(attachment: RecordAttachment, generateFileName = false, index = 0): string {
        const oid = String(this.getFormComponent.trimmedParams.oid() ?? "").trim();
        const base = String(this.getFormComponent.recordService.brandingAndPortalUrl ?? "").trim();
        const url = `${base}/record/${oid}/datastream?datastreamId=${encodeURIComponent(String(attachment?.label ?? ""))}`;

        if (!this.shouldGenerateFileName(generateFileName)) {
            return url;
        }

        return `${url}&fileName=${encodeURIComponent(this.buildFileName(attachment, index))}`;
    }

    public getVersionLabel(_attachment: RecordAttachment, index: number): string {
        if (!this.versionColumnValueField) {
            return "";
        }

        const versionValue = this.getFormComponent.form?.get(this.versionColumnValueField)?.value;
        let version: unknown = null;
        if (_isArray(versionValue)) {
            version = versionValue[versionValue.length - (index + 1)];
        } else if (versionValue !== null && versionValue !== undefined && versionValue !== "") {
            const numericCandidate = _toNumber(versionValue);
            if (!Number.isFinite(numericCandidate)) {
                return "";
            }
            version = numericCandidate - index;
        }

        if (version === null || version === undefined || version === "") {
            return "";
        }

        return `${this.translate(this.versionColumnLabelKey)}${version}`;
    }

    public getAttachmentSummary(attachment: RecordAttachment, index: number): string {
        const versionLabel = this.getVersionLabel(attachment, index);
        const displayDate = String((attachment as PDFListAttachmentView).formattedDateUpdated ?? attachment.dateUpdated ?? "");
        return _isEmpty(versionLabel)
            ? displayDate
            : `${versionLabel} -- ${displayDate}`;
    }

    public getDropdownAttachmentLabel(attachment: RecordAttachment, index: number): string {
        const versionLabel = this.getVersionLabel(attachment, index);
        const displayDate = String((attachment as PDFListAttachmentView).formattedDateUpdated ?? attachment.dateUpdated ?? "");
        return _isEmpty(versionLabel)
            ? displayDate
            : `${displayDate} -- ${versionLabel}`;
    }

    public getDownloadAriaLabel(attachment: PDFListAttachmentView, index: number): string {
        const actionLabel = this.getDownloadActionLabel(index);
        const summary = this.getAttachmentSummary(attachment, index);
        if (_isEmpty(summary)) {
            return actionLabel;
        }
        return `${actionLabel}: ${summary}`;
    }

    public getDownloadActionLabel(index: number): string {
        const label = index === 0 ? this.downloadBtnLabel : this.downloadPreviousBtnLabel;
        return this.translate(label);
    }

    public openHistoryModal(): void {
        this.showHistoryMenu = false;
        this.showHistoryModal = true;
    }

    public hideHistoryModal(): void {
        this.showHistoryModal = false;
    }

    public toggleHistoryMenu(event?: Event): void {
        event?.stopPropagation();
        this.showHistoryMenu = !this.showHistoryMenu;
    }

    public hideHistoryMenu(): void {
        this.showHistoryMenu = false;
    }

    @HostListener("document:click")
    public onDocumentClick(): void {
        this.hideHistoryMenu();
    }

    @HostListener("document:keydown.escape")
    public onEscape(): void {
        this.hideHistoryMenu();
        this.hideHistoryModal();
    }

    private applyAttachments(attachments: PDFListAttachmentView[]): void {
        this.pdfAttachments = attachments;
        this.requestRender();
        this.latestPdf = attachments[0] ?? null;
        this.formControl.setValue(attachments, { emitEvent: true });
        this.formControl.markAsPristine();
        this.formControl.markAsUntouched();
    }

    private getGeneratedPdfLabelExpression(): RegExp {
        return new RegExp(`^${_escapeRegExp(this.startsWith)}-[0-9a-fA-F]{32}-([0-9]+)(?:-[a-f0-9-]{36})?\\.pdf$`);
    }

    private toAttachmentView(attachment: RecordAttachment, matchingExpression: RegExp = this.getGeneratedPdfLabelExpression()): PDFListAttachmentView {
        const timestampMs = this.getAttachmentTimestampMs(attachment, matchingExpression);
        const rawDate = String(attachment?.dateUpdated ?? "");
        const parsed = this.parseAttachmentDate(rawDate);
        const parsedTimestamp = timestampMs > 0 ? DateTime.fromMillis(timestampMs) : null;
        const displayDate = parsed.isValid ? parsed : parsedTimestamp;
        return {
            ...attachment,
            formattedDateUpdated: displayDate?.isValid ? displayDate.toFormat("DDD t", { locale: this.locale }) : rawDate,
            timestampMs,
        };
    }

    private getAttachmentTimestampMs(attachment: RecordAttachment, matchingExpression: RegExp): number {
        const label = String(attachment?.label ?? "");
        const labelTimestampMs = Number(matchingExpression.exec(label)?.[1] ?? 0);
        if (Number.isFinite(labelTimestampMs) && labelTimestampMs >= 946684800000) {
            return labelTimestampMs;
        }

        const parsed = this.parseAttachmentDate(String(attachment?.dateUpdated ?? ""));
        return parsed.isValid ? parsed.toMillis() : 0;
    }

    private parseAttachmentDate(value: string): DateTime {
        // ISO offsets are converted to local time, as with the previous Moment display.
        const iso = DateTime.fromISO(value);
        if (iso.isValid || !value) {
            return iso;
        }
        const sql = DateTime.fromSQL(value);
        if (sql.isValid) {
            return sql;
        }
        if (/^\d{4}-\d{2}-\d{2}/.test(value)) {
            return iso;
        }
        const rfc = DateTime.fromRFC2822(value);
        if (rfc.isValid) {
            return rfc;
        }
        // Retain legacy Date.toString()/HTTP dates without normalising invalid ISO dates.
        return DateTime.fromJSDate(new Date(value));
    }

    private buildFileName(attachment: RecordAttachment, index: number): string {
        const versionLabel = this.useVersionLabelForFileName ? this.getVersionLabel(attachment, index) : "";
        const fallbackFileName = _isEmpty(versionLabel) ? `${this.downloadPrefix}.pdf` : `${this.downloadPrefix}-${versionLabel}.pdf`;

        if (_isEmpty(this.fileNameTemplate)) {
            return fallbackFileName;
        }

        try {
            const rendered = this.compiledItems?.evaluate(
                this.fileNameTemplatePath,
                {
                    attachment,
                    downloadPrefix: this.downloadPrefix,
                    index,
                    versionLabel,
                },
                { libraries: {handlebars: handlebarsTemplate} }
            );
            const output = String(rendered ?? "").trim();
            return output || fallbackFileName;
        } catch (error) {
            this.loggerService.warn(`${this.logName}: Failed to evaluate fileNameTemplate. Falling back to the default PDF filename.`, error);
            return fallbackFileName;
        }
    }

    private shouldGenerateFileName(generateFileName: boolean): boolean {
        return generateFileName || !_isEmpty(this.fileNameTemplate);
    }

    private async prepareFileNameTemplate(): Promise<void> {
        if (_isEmpty(this.fileNameTemplate) || this.fileNameTemplatePath.length === 0) {
            this.compiledItems = undefined;
            return;
        }

        try {
            await this.handlebarsTemplateService.prepareTemplates(this.fileNameTemplate);
            this.compiledItems = await this.getFormComponent.getRecordCompiledItems();
        } catch (error) {
            this.loggerService.warn(`${this.logName}: Unable to load compiled PDF filename template. Falling back to the default PDF filename.`, error);
            this.compiledItems = undefined;
        }
    }

    private translate(value?: string): string {
        return this.formService.translate(value);
    }
}
