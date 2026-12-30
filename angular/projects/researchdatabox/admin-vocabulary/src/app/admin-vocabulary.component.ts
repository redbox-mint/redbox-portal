import { Component, Inject, OnDestroy, ChangeDetectionStrategy, signal } from '@angular/core';
import { BaseComponent, LoggerService, TranslationService } from '@researchdatabox/portal-ng-common';
import { VocabularyApiService, VocabularyDetail, VocabularyEntry, VocabularySummary } from './vocabulary-api.service';

type SourceFilter = 'all' | 'local' | 'rva';
type TypeFilter = 'all' | 'flat' | 'tree';
type VocabularyListQueryState = {
  searchTerm: string;
  sourceFilter: SourceFilter;
  typeFilter: TypeFilter;
};

@Component({
  selector: 'admin-vocabulary',
  templateUrl: './admin-vocabulary.component.html',
  styleUrls: ['./admin-vocabulary.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class AdminVocabularyComponent extends BaseComponent implements OnDestroy {
  vocabularies: VocabularySummary[] = [];
  totalVocabularyCount = 0;
  listLimit = 25;
  listOffset = 0;
  listQuery: VocabularyListQueryState = {
    searchTerm: '',
    sourceFilter: 'all',
    typeFilter: 'all',
  };
  selectedVocabulary: VocabularyDetail | null = null;
  selectedEntries: VocabularyEntry[] = [];
  message = '';
  error = '';
  importStatusMessage = '';
  importStatusVariant: '' | 'info' | 'success' | 'danger' = '';
  isImportInProgress = false;
  syncStatusMessage = '';
  syncStatusVariant: '' | 'info' | 'success' | 'warning' | 'danger' = '';
  isSyncInProgress = false;
  isSyncConfirmationOpen = false;
  private readonly isDeleteVocabularyModalOpenState = signal(false);
  get isDeleteVocabularyModalOpen(): boolean {
    return this.isDeleteVocabularyModalOpenState();
  }
  set isDeleteVocabularyModalOpen(value: boolean) {
    this.isDeleteVocabularyModalOpenState.set(value);
  }
  isEditModalOpen = false;
  confirmDiscard = false;
  private initialDraft = '';
  private draftSnapshot(): string {
    return JSON.stringify({
      ...this.draft,
      entries: this.draft.entries?.map(({ id: _id, ...entry }) => ({
        ...entry,
        historical: entry.historical === true,
      })),
    });
  }
  get editDirty(): boolean {
    return !this.isSelectedReadOnly && this.draftSnapshot() !== this.initialDraft;
  }
  discardEdit(): void {
    this.confirmDiscard = false;
    this.closeEditModal(true);
  }
  isImportModalOpen = false;
  pendingDeleteVocabularyId: string | null = null;
  pendingDeleteVocabularyName = '';
  private deleteModalTrigger: HTMLElement | null = null;
  private editModalTrigger: HTMLElement | null = null;
  private importModalTrigger: HTMLElement | null = null;
  private syncStatusTimer: ReturnType<typeof setTimeout> | null = null;

  draft: VocabularyDetail = {
    name: '',
    type: 'flat',
    source: 'local',
    entries: [],
  };

  constructor(
    @Inject(LoggerService) private logger: LoggerService,
    @Inject(TranslationService) private translationService: TranslationService,
    @Inject(VocabularyApiService) private vocabularyApi: VocabularyApiService
  ) {
    super();
    this.initDependencies = [this.translationService, this.vocabularyApi];
  }

  catalogueCounts = { total: 0, local: 0, rva: 0 };

  get totalVocabularies(): number {
    return this.catalogueCounts.total;
  }

  get localVocabularies(): number {
    return this.catalogueCounts.local;
  }

  get rvaVocabularies(): number {
    return this.catalogueCounts.rva;
  }

  /**
   * Figshare mirrors are maintained by their own admin screen; the service rejects writes
   * to them, so the generic editor opens them read-only rather than offering a save that
   * is guaranteed to fail.
   */
  get isSelectedReadOnly(): boolean {
    return this.selectedVocabulary?.source === 'external';
  }

  get canSave(): boolean {
    return this.isEditModalOpen && !!this.draft.name?.trim() && !this.isSelectedReadOnly;
  }

  get canSyncSelected(): boolean {
    return (
      this.isEditModalOpen &&
      !!this.selectedVocabulary?.id &&
      this.draft.source === 'rva' &&
      !this.isSyncInProgress &&
      !this.isSyncConfirmationOpen
    );
  }

  protected override async initComponent(): Promise<void> {
    this.brandingAndPortalUrl = this.vocabularyApi.brandingAndPortalUrl;
    await this.refresh();
  }

  override ngOnDestroy(): void {
    super.ngOnDestroy();
    this.clearSyncStatusTimer();
    this.syncStatusTimer = null;
  }

  async refresh(): Promise<void> {
    await Promise.all([this.loadVocabularyPage(), this.loadCatalogueCounts()]);
  }

  private async loadCatalogueCounts(): Promise<void> {
    try {
      const [all, local, rva] = await Promise.all([
        this.vocabularyApi.list({ limit: 1, offset: 0 }),
        this.vocabularyApi.list({ source: 'local', limit: 1, offset: 0 }),
        this.vocabularyApi.list({ source: 'rva', limit: 1, offset: 0 }),
      ]);
      this.catalogueCounts = { total: all.meta.total, local: local.meta.total, rva: rva.meta.total };
    } catch (err) {
      this.logger.error('Could not load vocabulary counts', err);
    }
  }

  async openForSync(id: string): Promise<void> {
    await this.openVocabulary(id);
    if (this.selectedVocabulary?.id === id && this.canSyncSelected) {
      await this.syncSelected();
    }
  }

  async onListQueryChanged(query: VocabularyListQueryState): Promise<void> {
    this.listQuery = {
      ...query,
      searchTerm: String(query.searchTerm ?? ''),
    };
    this.listOffset = 0;
    await this.loadVocabularyPage();
  }

  async onListPageChanged(offset: number): Promise<void> {
    this.listOffset = Math.max(0, Number(offset) || 0);
    await this.loadVocabularyPage();
  }

  private async loadVocabularyPage(): Promise<void> {
    try {
      const response = await this.vocabularyApi.list({
        q: this.listQuery.searchTerm.trim() || undefined,
        source: this.listQuery.sourceFilter === 'all' ? undefined : this.listQuery.sourceFilter,
        type: this.listQuery.typeFilter === 'all' ? undefined : this.listQuery.typeFilter,
        limit: this.listLimit,
        offset: this.listOffset,
      });
      this.vocabularies = response.data;
      this.totalVocabularyCount = Number(response.meta?.total ?? response.data.length);
      this.listLimit = Number(response.meta?.limit ?? this.listLimit);
      this.listOffset = Number(response.meta?.offset ?? this.listOffset);
    } catch (err) {
      this.error = this.t('admin-vocabulary-error-load-vocabularies', 'Failed to load vocabularies: {{error}}', {
        error: this.asErrorMessage(err),
      });
      this.logger.error(this.error);
    }
  }

  async openVocabulary(id: string): Promise<void> {
    this.message = '';
    this.error = '';
    this.rememberEditModalTrigger();
    try {
      const result = await this.vocabularyApi.get(id);
      const flattenedEntries = this.flattenEntries(result.entries);
      this.selectedVocabulary = result.vocabulary;
      this.selectedEntries = flattenedEntries;
      this.draft = {
        ...result.vocabulary,
        entries: flattenedEntries,
      };
      this.clearSyncStatus();
      this.isSyncInProgress = false;
      this.isSyncConfirmationOpen = false;
      this.initialDraft = this.draftSnapshot();
      this.isEditModalOpen = true;
      this.isImportModalOpen = false;
    } catch (err) {
      this.error = this.t('admin-vocabulary-error-load-vocabulary', 'Failed to load vocabulary: {{error}}', {
        error: this.asErrorMessage(err),
      });
      this.logger.error(this.error);
    }
  }

  newVocabulary(): void {
    this.message = '';
    this.error = '';
    this.rememberEditModalTrigger();
    this.selectedVocabulary = null;
    this.selectedEntries = [];
    this.draft = {
      name: '',
      description: '',
      type: 'flat',
      source: 'local',
      entries: [],
    };
    this.clearSyncStatus();
    this.isSyncInProgress = false;
    this.isSyncConfirmationOpen = false;
    this.initialDraft = this.draftSnapshot();
    this.isEditModalOpen = true;
    this.isImportModalOpen = false;
  }

  showImport(): void {
    this.message = '';
    this.error = '';
    this.rememberImportModalTrigger();
    this.importStatusMessage = '';
    this.importStatusVariant = '';
    this.isImportInProgress = false;
    this.isImportModalOpen = true;
    this.isEditModalOpen = false;
  }

  closeEditModal(force = false): void {
    if (this.confirmDiscard || (!force && this.isSyncInProgress)) return;
    if (!force && this.editDirty) {
      this.confirmDiscard = true;
      return;
    }
    this.isEditModalOpen = false;
    this.restoreEditModalTrigger();
  }

  closeImportModal(): void {
    this.isImportModalOpen = false;
    this.restoreImportModalTrigger();
  }

  requestDeleteVocabulary(id: string): void {
    if (!id) {
      return;
    }
    this.rememberDeleteModalTrigger();
    this.pendingDeleteVocabularyId = id;
    this.pendingDeleteVocabularyName = this.resolveVocabularyName(id);
    this.isDeleteVocabularyModalOpen = true;
  }

  cancelDeleteVocabulary(): void {
    this.closeDeleteVocabularyModal();
  }

  async confirmDeleteVocabulary(): Promise<void> {
    if (!this.pendingDeleteVocabularyId) {
      this.closeDeleteVocabularyModal();
      return;
    }

    const id = this.pendingDeleteVocabularyId;
    this.closeDeleteVocabularyModal(false);
    try {
      await this.deleteVocabulary(id);
    } finally {
      this.restoreDeleteModalTrigger();
    }
  }

  async save(): Promise<void> {
    if (!this.canSave) {
      this.error = this.t('admin-vocabulary-error-name-required', 'Vocabulary name is required');
      return;
    }

    this.message = '';
    this.error = '';
    try {
      if (this.selectedVocabulary?.id) {
        await this.vocabularyApi.update(this.selectedVocabulary.id, this.draft);
        this.message = this.t('admin-vocabulary-message-updated', 'Vocabulary updated');
      } else {
        await this.vocabularyApi.create(this.draft);
        this.message = this.t('admin-vocabulary-message-created', 'Vocabulary created');
      }
      await this.refresh();
      this.closeEditModal(true);
    } catch (err) {
      this.error = this.t('admin-vocabulary-error-save-vocabulary', 'Failed to save vocabulary: {{error}}', {
        error: this.asErrorMessage(err),
      });
      this.logger.error(this.error);
    }
  }

  private async deleteVocabulary(id: string): Promise<void> {
    if (!id) {
      return;
    }

    this.message = '';
    this.error = '';
    try {
      await this.vocabularyApi.delete(id);
      this.message = this.t('admin-vocabulary-message-deleted', 'Vocabulary deleted');
      if (this.selectedVocabulary?.id === id) {
        this.selectedVocabulary = null;
        this.selectedEntries = [];
        this.closeEditModal(true);
      }
      if (this.listOffset > 0 && this.vocabularies.length <= 1) {
        this.listOffset = Math.max(0, this.listOffset - this.listLimit);
      }
      await this.refresh();
    } catch (err) {
      this.error = this.t('admin-vocabulary-error-delete-vocabulary', 'Failed to delete vocabulary: {{error}}', {
        error: this.asErrorMessage(err),
      });
      this.logger.error(this.error);
    }
  }

  async importRva(rvaId: string): Promise<void> {
    this.message = '';
    this.error = '';
    this.importStatusMessage = '';
    this.importStatusVariant = '';
    try {
      const trimmedId = String(rvaId ?? '').trim();
      if (!trimmedId) {
        this.error = this.t('admin-vocabulary-error-rva-id-required', 'RVA ID is required');
        this.importStatusMessage = this.error;
        this.importStatusVariant = 'danger';
        return;
      }

      this.isImportInProgress = true;
      this.importStatusMessage = this.t('admin-vocabulary-import-in-progress', 'Import in progress...');
      this.importStatusVariant = 'info';
      await this.vocabularyApi.importRva(trimmedId);
      this.message = this.t('admin-vocabulary-message-rva-imported', 'RVA vocabulary imported');
      this.importStatusMessage = this.t('admin-vocabulary-import-success', 'RVA vocabulary imported successfully.');
      this.importStatusVariant = 'success';
      await this.refresh();
      this.closeImportModal();
    } catch (err) {
      this.error = this.t('admin-vocabulary-error-import-rva', 'Failed to import RVA vocabulary: {{error}}', {
        error: this.asErrorMessage(err),
      });
      this.importStatusMessage = this.error;
      this.importStatusVariant = 'danger';
      this.logger.error(this.error);
    } finally {
      this.isImportInProgress = false;
    }
  }

  async syncSelected(): Promise<void> {
    this.message = '';
    this.error = '';
    if (!this.selectedVocabulary?.id) {
      this.error = this.t('admin-vocabulary-error-no-selection', 'No vocabulary selected');
      return;
    }

    this.isSyncConfirmationOpen = true;
    this.clearSyncStatusTimer();
    this.syncStatusMessage = this.t(
      'admin-vocabulary-sync-warning',
      'Syncing will replace local changes for this vocabulary.'
    );
    this.syncStatusVariant = 'warning';
  }

  cancelSyncConfirmation(): void {
    if (this.isSyncInProgress) {
      return;
    }
    this.isSyncConfirmationOpen = false;
    this.clearSyncStatus();
  }

  async confirmSyncSelected(): Promise<void> {
    this.message = '';
    this.error = '';
    try {
      if (!this.selectedVocabulary?.id) {
        this.error = this.t('admin-vocabulary-error-no-selection', 'No vocabulary selected');
        return;
      }
      this.isSyncConfirmationOpen = false;
      this.isSyncInProgress = true;
      this.clearSyncStatusTimer();
      this.syncStatusMessage = this.t('admin-vocabulary-sync-in-progress', 'Sync in progress...');
      this.syncStatusVariant = 'info';
      const result = await this.vocabularyApi.sync(this.selectedVocabulary.id);
      this.message = this.t(
        'admin-vocabulary-sync-complete',
        'Sync complete (created={{created}}, updated={{updated}}, skipped={{skipped}})',
        { created: result.created, updated: result.updated, skipped: result.skipped }
      );
      await this.openVocabulary(this.selectedVocabulary.id);
      await this.refresh();
      this.syncStatusMessage = this.t('admin-vocabulary-sync-success', 'Sync completed successfully.');
      this.syncStatusVariant = 'success';
      this.scheduleSyncStatusClear();
    } catch (err) {
      this.error = this.t('admin-vocabulary-error-sync-vocabulary', 'Failed to sync vocabulary: {{error}}', {
        error: this.asErrorMessage(err),
      });
      this.syncStatusMessage = this.error;
      this.syncStatusVariant = 'danger';
      this.logger.error(this.error);
    } finally {
      this.isSyncInProgress = false;
    }
  }

  private asErrorMessage(err: unknown): string {
    const fromPayload = this.extractErrorMessage(err);
    if (fromPayload) {
      return fromPayload;
    }
    if (err instanceof Error) {
      return err.message;
    }
    return String(err);
  }

  private extractErrorMessage(err: unknown): string {
    if (typeof err !== 'object' || err === null) {
      return '';
    }

    type ErrorPayload = {
      message?: string;
      detail?: string;
      userMessage?: string;
      errors?: Array<{ message?: string; detail?: string; title?: string }>;
      error?: unknown;
    };

    const maybe = err as ErrorPayload;
    const candidates: unknown[] = [maybe.error, maybe];

    for (const candidate of candidates) {
      const message = this.extractErrorMessageFromCandidate(candidate);
      if (message) {
        return message;
      }
    }

    return '';
  }

  private extractErrorMessageFromCandidate(candidate: unknown): string {
    if (typeof candidate === 'string') {
      return candidate.trim();
    }
    if (typeof candidate !== 'object' || candidate === null) {
      return '';
    }

    const maybe = candidate as {
      message?: string;
      detail?: string;
      userMessage?: string;
      errors?: Array<{ message?: string; detail?: string; title?: string }>;
    };

    if (typeof maybe.userMessage === 'string' && maybe.userMessage.trim()) {
      return maybe.userMessage;
    }
    if (typeof maybe.detail === 'string' && maybe.detail.trim()) {
      return maybe.detail;
    }

    const firstError = maybe.errors?.[0];
    if (firstError) {
      const firstErrorMessage = firstError.message || firstError.detail || firstError.title || '';
      if (firstErrorMessage) {
        return firstErrorMessage;
      }
    }

    if (typeof maybe.message === 'string' && maybe.message.trim()) {
      return maybe.message;
    }

    return '';
  }

  private flattenEntries(entries: VocabularyEntry[]): VocabularyEntry[] {
    if (!Array.isArray(entries) || entries.length === 0) {
      return [];
    }

    const flattened: VocabularyEntry[] = [];
    const visit = (entry: VocabularyEntry, parentId?: string): void => {
      const normalized: VocabularyEntry = {
        ...entry,
        parent: entry.parent ?? parentId,
        children: [],
      };
      flattened.push(normalized);

      if (Array.isArray(entry.children) && entry.children.length > 0) {
        entry.children.forEach((child: VocabularyEntry) => visit(child, entry.id));
      }
    };

    entries.forEach((entry: VocabularyEntry) => visit(entry));

    return flattened.map((entry: VocabularyEntry, index: number) => ({
      ...entry,
      order: index,
    }));
  }

  private rememberEditModalTrigger(): void {
    const activeElement = document.activeElement;
    this.editModalTrigger = activeElement instanceof HTMLElement ? activeElement : null;
  }

  private rememberDeleteModalTrigger(): void {
    const activeElement = document.activeElement;
    this.deleteModalTrigger =
      activeElement instanceof HTMLElement
        ? (activeElement.closest('details')?.querySelector('summary') ?? activeElement)
        : null;
  }

  private rememberImportModalTrigger(): void {
    const activeElement = document.activeElement;
    this.importModalTrigger = activeElement instanceof HTMLElement ? activeElement : null;
  }

  private restoreEditModalTrigger(): void {
    if (!this.editModalTrigger) {
      return;
    }
    const target = this.editModalTrigger;
    this.editModalTrigger = null;
    setTimeout(() => target.focus(), 0);
  }

  private restoreDeleteModalTrigger(): void {
    if (!this.deleteModalTrigger) {
      return;
    }
    const target = this.deleteModalTrigger;
    this.deleteModalTrigger = null;
    if (!document.contains(target)) {
      return;
    }
    setTimeout(() => target.focus(), 0);
  }

  private restoreImportModalTrigger(): void {
    if (!this.importModalTrigger) {
      return;
    }
    const target = this.importModalTrigger;
    this.importModalTrigger = null;
    if (!document.contains(target)) {
      return;
    }
    setTimeout(() => target.focus(), 0);
  }

  private closeDeleteVocabularyModal(restoreFocus: boolean = true): void {
    this.isDeleteVocabularyModalOpen = false;
    this.pendingDeleteVocabularyId = null;
    this.pendingDeleteVocabularyName = '';
    if (restoreFocus) {
      this.restoreDeleteModalTrigger();
    }
  }

  private resolveVocabularyName(id: string): string {
    const matchingVocabulary = this.vocabularies.find((vocabulary: VocabularySummary) => vocabulary.id === id);
    if (matchingVocabulary?.name) {
      return matchingVocabulary.name;
    }
    if (this.selectedVocabulary?.id === id && this.selectedVocabulary.name) {
      return this.selectedVocabulary.name;
    }
    return '';
  }

  private clearSyncStatus(): void {
    this.clearSyncStatusTimer();
    this.syncStatusMessage = '';
    this.syncStatusVariant = '';
  }

  private clearSyncStatusTimer(): void {
    if (this.syncStatusTimer) {
      clearTimeout(this.syncStatusTimer);
      this.syncStatusTimer = null;
    }
  }

  private scheduleSyncStatusClear(delayMs: number = 5000): void {
    this.clearSyncStatusTimer();
    this.syncStatusTimer = setTimeout(() => {
      this.syncStatusMessage = '';
      this.syncStatusVariant = '';
      this.syncStatusTimer = null;
    }, delayMs);
  }

  private t(key: string, defaultValue: string, options?: Record<string, unknown>): string {
    return String(this.translationService.t(key, defaultValue, options));
  }
}
