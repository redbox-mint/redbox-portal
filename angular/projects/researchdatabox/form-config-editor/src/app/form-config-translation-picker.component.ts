import {
  afterNextRender,
  ChangeDetectorRef,
  Component,
  ElementRef,
  inject,
  Injector,
  Input,
  Output,
  EventEmitter,
  AfterViewInit,
  OnChanges,
  OnDestroy,
  SimpleChanges,
  ViewChild,
} from '@angular/core';
import { TranslationService } from '@researchdatabox/portal-ng-common';
import {
  exactTranslationKey,
  invalidateTranslationIndex,
  searchTranslations,
  translationIndex,
  translationInResource,
  translationToken,
  visibleTranslation,
  type TranslationIndex,
} from './form-config-translation-index';

@Component({
  selector: 'form-config-translation-picker',
  standalone: true,
  templateUrl: './form-config-translation-picker.component.html',
  styleUrl: './form-config-translation-picker.component.scss',
})
export class FormConfigTranslationPicker implements AfterViewInit, OnChanges, OnDestroy {
  @Input({ required: true }) controlId = '';
  @Input({ required: true }) label = '';
  @Input() value = '';
  @Input() owner: unknown;
  @Input() translations: Readonly<Record<string, string>> = {};
  @Input() disabled = false;
  @Input() invalid = false;
  @Input() describedBy = '';
  @Input() focusOnMount = false;
  @Input() multiline = false;
  @Input() commitOnChange = false;
  @Output() readonly committed = new EventEmitter<string>();
  @Output() readonly suggestion = new EventEmitter<{ label: string; text: string }>();

  @ViewChild('languages') private languages?: ElementRef<HTMLDetailsElement>;
  @ViewChild('search') private search?: ElementRef<HTMLInputElement | HTMLTextAreaElement>;
  private readonly searchHost = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly i18n = inject(TranslationService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly injector = inject(Injector);
  private readonly updates = this.i18n.translationChanges$?.subscribe(() => {
    invalidateTranslationIndex(this.i18n);
    this.index = undefined;
    this.refreshOtherLanguages();
    if (this.open) void this.load();
    this.cdr.markForCheck();
  });

  buffer = '';
  open = false;
  active = -1;
  loading = false;
  failed = false;
  announcement = '';
  index?: TranslationIndex;
  results = searchTranslations(undefined, '');
  other?: Array<{ code: string; name: string; text?: string }>;
  otherLoading = false;
  otherFailed = false;
  replacedKey?: string;
  restoredKey?: string;
  get replacingKey() {
    return translationToken.test(this.committedValue) &&
      !!this.buffer.trim() &&
      !translationToken.test(this.bufferValue())
      ? this.committedValue
      : undefined;
  }

  private get committedValue() {
    return this.appliedBuffer ?? this.value;
  }
  get exactKey() {
    return this.editedBuffer ? this.results.exact?.token : undefined;
  }

  private appliedBuffer?: string;
  private editedBuffer = false;
  private generation = 0;
  private otherGeneration = 0;
  private announceTimer?: ReturnType<typeof setTimeout>;

  ngAfterViewInit(): void {
    if (this.focusOnMount) this.search?.nativeElement.focus();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['owner'] || changes['value']) {
      if (changes['owner'] || (changes['value'] && this.value !== this.appliedBuffer)) {
        this.replacedKey = this.restoredKey = undefined;
      }
      this.appliedBuffer = undefined;
      this.close();
    }
  }

  ngOnDestroy(): void {
    this.updates?.unsubscribe();
    this.close(false);
  }

  get literal(): string | undefined {
    if (this.buffer === this.committedValue && !this.exactKey) return undefined;
    if (translationToken.test(this.buffer)) return 'Keep key ' + this.buffer;
    if (this.buffer === '') return 'Clear ' + this.label.toLowerCase();
    return 'Use “' + this.buffer + '” as text';
  }

  get activeId(): string | null {
    return this.open && this.active >= 0 ? this.controlId + '-option-' + this.active : null;
  }

  get current() {
    if (!translationToken.test(this.value)) return undefined;
    return this.resolve(this.value);
  }

  get translationsAdminLink(): string | undefined {
    const document = this.searchHost.nativeElement.ownerDocument;
    const url = new URL(this.i18n.brandingAndPortalUrl + '/admin/translation', document.baseURI);
    return Array.from(document.querySelectorAll<HTMLAnchorElement>('.admin-sidebar a')).find(
      link => link.href === url.href
    )?.href;
  }

  get missing(): boolean {
    return translationToken.test(this.value) && !this.current && !this.loading && !this.failed;
  }

  get preview() {
    const entry = this.open ? this.results.entries[this.active] : undefined;
    return entry ?? this.current;
  }

  private resolve(token: string): { token: string; text: string; language: string } | undefined {
    const resolved = this.index?.byToken.get(token);
    if (resolved) return resolved;
    const resource = this.i18n.translationResources?.();
    for (const exact of [true, false]) {
      for (const language of resource?.languages ?? []) {
        const text = translationInResource(resource?.resource(language), token, exact);
        if (text !== undefined) return { token, text: visibleTranslation(text), language };
      }
    }
    if (Object.hasOwn(this.translations, token)) {
      return { token, text: visibleTranslation(this.translations[token]), language: resource?.languages[0] ?? 'en' };
    }
    return undefined;
  }

  languageName(code: string): string {
    try {
      return new Intl.DisplayNames([this.i18n.getCurrentLanguage()], { type: 'language' }).of(code) ?? code;
    } catch {
      return code;
    }
  }

  isFallback(code: string): boolean {
    return code !== (this.i18n.translationResources?.().languages[0] ?? this.i18n.getCurrentLanguage());
  }

  input(value: string): void {
    this.editBuffer(value);
    if (!this.open) this.show();
    else this.filter();
    this.suggest();
  }

  editBuffer(value: string): void {
    this.restoredKey = undefined;
    this.buffer = value;
    this.editedBuffer = true;
    if (this.multiline && !this.open) {
      this.filter();
      if (!this.index && !this.loading) void this.load();
    }
  }

  show(): void {
    if (this.disabled || this.open) return;
    this.open = true;
    this.filter();
    void this.load();
  }

  toggle(): void {
    if (this.open) this.close(true, false);
    else {
      this.show();
      afterNextRender(() => this.search?.nativeElement.focus(), { injector: this.injector });
    }
  }

  private async load(): Promise<void> {
    const generation = ++this.generation;
    this.loading = true;
    this.failed = false;
    try {
      const index = await translationIndex(this.i18n);
      if (generation !== this.generation) return;
      this.index = index;
    } catch {
      if (generation === this.generation) this.failed = true;
    } finally {
      if (generation === this.generation) {
        this.loading = false;
        this.filter(true);
        this.suggest();
        this.cdr.markForCheck();
      }
    }
  }

  retry(): void {
    this.search?.nativeElement.focus();
    this.open = true;
    void this.load();
  }

  private filter(preserveActive = false): void {
    const activeToken = preserveActive ? this.results.entries[this.active]?.token : undefined;
    const activeLiteral = preserveActive && this.active === this.results.entries.length && !!this.literal;
    this.results = searchTranslations(this.index, this.buffer);
    this.active = activeLiteral
      ? this.results.entries.length
      : activeToken
        ? this.results.entries.findIndex(entry => entry.token === activeToken)
        : this.exactKey
          ? 0
          : -1;
    this.refreshOtherLanguages();
    clearTimeout(this.announceTimer);
    this.announceTimer = setTimeout(() => {
      const count = this.results.count;
      this.announcement = !this.open
        ? ''
        : this.failed
          ? 'Translations unavailable.'
          : this.loading
            ? 'Loading translations…'
            : !this.buffer.trim()
              ? ''
              : `${count} matching ${count === 1 ? 'key' : 'keys'}.` +
                (count > 20 ? ' Showing the first 20. Refine your search for more specific results.' : '');
      this.cdr.markForCheck();
    }, 180);
  }

  private clearActive(): void {
    this.active = -1;
    this.refreshOtherLanguages();
  }

  private otherToken?: string;

  private refreshOtherLanguages(): void {
    this.otherToken = undefined;
    this.other = undefined;
    this.otherLoading = this.otherFailed = false;
    this.otherGeneration++;
    if (this.languages?.nativeElement.open) void this.otherLanguages(true);
  }

  private suggest(label = this.buffer): void {
    if (!this.suggestion.observed) return;
    const entry = this.open ? this.results.entries[this.active] : undefined;
    const token = entry?.token ?? this.bufferValue(label);
    this.suggestion.emit({
      label: token,
      text: entry?.text ?? (translationToken.test(token) ? (this.resolve(token)?.text ?? '') : token),
    });
  }

  private bufferValue(value = this.buffer): string {
    if (translationToken.test(value)) return value;
    if (value === this.buffer && this.exactKey) return this.exactKey;
    if (value === this.committedValue) return value;
    const token = '@' + value.trim();
    if (!translationToken.test(token)) return value;
    return this.resolve(token) ? token : value;
  }

  commitBuffer(): void {
    const value = this.bufferValue();
    this.apply(
      this.editedBuffer && value.trim() && !translationToken.test(value)
        ? (this.exactKey ??
            (!this.index ? exactTranslationKey(this.i18n, value, this.translations) : undefined) ??
            value)
        : value
    );
  }

  close(notify = true, restore = true): void {
    const wasOpen = this.open;
    this.generation++;
    this.loading = false;
    this.open = false;
    if (restore) {
      this.buffer = this.committedValue;
      this.editedBuffer = false;
    }
    this.announcement = '';
    clearTimeout(this.announceTimer);
    this.clearActive();
    if (notify && wasOpen) this.suggest();
  }

  focusOut(event: FocusEvent): void {
    if (
      !(event.relatedTarget instanceof Node) ||
      !(event.currentTarget instanceof Node) ||
      !event.currentTarget.contains(event.relatedTarget)
    )
      this.commitBuffer();
  }

  commit(value: string): void {
    this.apply(value);
    if (!this.multiline) this.search?.nativeElement.focus();
    else
      afterNextRender(() => this.searchHost.nativeElement.querySelector<HTMLElement>('textarea')?.focus(), {
        injector: this.injector,
      });
  }

  private apply(value: string): void {
    if (value !== this.committedValue) {
      this.restoredKey = undefined;
      if (translationToken.test(value)) this.replacedKey = undefined;
      else if (translationToken.test(this.committedValue)) this.replacedKey = this.committedValue;
      this.appliedBuffer = value;
      this.committed.emit(value);
    }
    this.close(false);
    this.suggest();
  }

  undoReplacement(): void {
    const key = this.replacedKey;
    if (!key) return;
    this.commit(key);
    this.restoredKey = key;
  }

  escape(event: Event): void {
    if (event instanceof KeyboardEvent && event.isComposing) return;
    if (!this.open && this.buffer === this.committedValue) return;
    event.preventDefault();
    event.stopPropagation();
    const restoreTextareaFocus =
      this.multiline &&
      this.open &&
      this.searchHost.nativeElement.ownerDocument.activeElement === this.search?.nativeElement;
    this.close(true, !this.open);
    if (restoreTextareaFocus)
      afterNextRender(() => this.searchHost.nativeElement.querySelector('textarea')?.focus(), {
        injector: this.injector,
      });
  }

  key(event: KeyboardEvent, multiline = false): void {
    if (event.isComposing) return;
    if (!multiline && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      this.show();
      const length = this.results.entries.length + Number(this.literal !== undefined);
      if (!length) return;
      const down = event.key === 'ArrowDown';
      this.active = this.active < 0 ? (down ? 0 : length - 1) : (this.active + (down ? 1 : -1) + length) % length;
      this.refreshOtherLanguages();
      this.suggest();
      afterNextRender(
        () => {
          const id = this.activeId;
          if (!id) return;
          const option = this.searchHost.nativeElement.ownerDocument.getElementById(id);
          if (!option?.parentElement) return;
          const list = option.parentElement;
          const bounds = list.getBoundingClientRect();
          const row = option.getBoundingClientRect();
          const distance = row.top < bounds.top ? row.top - bounds.top : Math.max(0, row.bottom - bounds.bottom);
          list.scrollBy({ top: distance, behavior: 'instant' });
          list.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        },
        { injector: this.injector }
      );
    } else if (
      event.key === 'Enter' &&
      !event.shiftKey &&
      (this.multiline ? this.open && this.active >= 0 : this.open || this.editedBuffer)
    ) {
      const entry = this.results.entries[this.active];
      event.preventDefault();
      if (this.open && this.active >= 0) this.commit(entry?.token ?? this.buffer);
      else this.commitBuffer();
    }
  }

  async otherLanguages(open: boolean): Promise<void> {
    const token = this.preview?.token;
    if (!open || !token || (token === this.otherToken && (this.other || this.otherLoading))) return;
    this.otherToken = token;
    const generation = ++this.otherGeneration;
    this.otherLoading = true;
    this.otherFailed = false;
    try {
      const source = this.i18n.translationResources();
      const languages = await this.i18n.listLanguages();
      const other = await Promise.all(
        languages
          .filter(({ code }) => code !== source.languages[0])
          .map(async ({ code, displayName }) => {
            const text = translationInResource(
              source.resource(code) ?? (await this.i18n.loadTranslationResource(code)),
              token
            );
            return { code, name: displayName, text: text === undefined ? undefined : visibleTranslation(text) };
          })
      );
      if (generation === this.otherGeneration) this.other = other;
    } catch {
      if (generation === this.otherGeneration) this.otherFailed = true;
    } finally {
      if (generation === this.otherGeneration) this.otherLoading = false;
      this.cdr.markForCheck();
    }
  }
}
