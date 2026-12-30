import {
  Component,
  CSP_NONCE,
  inject,
  Input,
  OnDestroy,
  DoCheck,
  ElementRef,
  ViewChild,
  PendingTasks,
  ChangeDetectionStrategy,
} from '@angular/core';
import type { Editor, AnyExtension } from '@tiptap/core';
import type * as RichTextRuntime from './rich-text-editor.runtime';
import { Subscription } from 'rxjs';
import {
  FormFieldBaseComponent,
  FormFieldCompMapEntry,
  FormFieldModel,
  ModifyOptions,
} from '@researchdatabox/portal-ng-common';
import {
  escapeHtmlText,
  RichTextEditorComponentName,
  RichTextEditorFieldComponentConfig,
  RichTextEditorModelName,
  type RichTextEditorOutputFormatType,
} from '@researchdatabox/sails-ng-common';

export class RichTextEditorModel extends FormFieldModel<string> {
  protected override logName = RichTextEditorModelName;
}

type RichTextEditorChain = {
  toggleBold: () => RichTextEditorChain;
  toggleItalic: () => RichTextEditorChain;
  toggleHeading: (attrs: { level: number }) => RichTextEditorChain;
  toggleBulletList: () => RichTextEditorChain;
  toggleOrderedList: () => RichTextEditorChain;
  toggleBlockquote: () => RichTextEditorChain;
  insertTable: (attrs: { rows: number; cols: number; withHeaderRow: boolean }) => RichTextEditorChain;
  undo: () => RichTextEditorChain;
  redo: () => RichTextEditorChain;
  addRowAfter: () => RichTextEditorChain;
  addColumnAfter: () => RichTextEditorChain;
  deleteRow: () => RichTextEditorChain;
  deleteColumn: () => RichTextEditorChain;
  unsetLink: () => RichTextEditorChain;
  toggleLink: (attrs: { href: string }) => RichTextEditorChain;
  run: () => boolean;
};

@Component({
  selector: 'redbox-rich-text-editor',
  template: `
    @if (isVisible) {
      <ng-container *ngTemplateOutlet="getTemplateRef('before')" />
      @if (isReadonly) {
        <div
          class="redbox-rich-text-view form-control"
          [style.minHeight]="minHeight"
          [innerHTML]="renderedViewHtml"
        ></div>
      } @else {
        <div class="redbox-rich-text-editor" [style.--redbox-rich-text-min-height]="minHeight">
          @if (showSourceToggle) {
            <div class="redbox-rich-text-toolbar">
              <button
                type="button"
                class="btn btn-outline-secondary btn-sm"
                data-source-toggle-button="true"
                [disabled]="isDisabled"
                (click)="toggleSourceMode()"
              >
                {{ getSourceToggleLabelKey() | i18next }}
              </button>
            </div>
          }
          @if (toolbar.length) {
            <div class="redbox-rich-text-toolbar">
              @for (action of toolbar; track action) {
                <button
                  type="button"
                  class="btn btn-outline-secondary btn-sm"
                  [disabled]="isDisabled || !editor"
                  (click)="onToolbarAction(action)"
                >
                  {{ getToolbarLabelKey(action) | i18next }}
                </button>
              }
            </div>
          }
          @if (editor && editor.isActive('table')) {
            <div class="redbox-rich-text-toolbar redbox-rich-text-toolbar-table">
              <button
                type="button"
                class="btn btn-outline-secondary btn-sm"
                [disabled]="isDisabled"
                (click)="addTableRow()"
              >
                {{ '@rich-text-editor-toolbar-table-add-row' | i18next }}
              </button>
              <button
                type="button"
                class="btn btn-outline-secondary btn-sm"
                [disabled]="isDisabled"
                (click)="addTableColumn()"
              >
                {{ '@rich-text-editor-toolbar-table-add-column' | i18next }}
              </button>
              <button
                type="button"
                class="btn btn-outline-secondary btn-sm"
                [disabled]="isDisabled"
                (click)="removeTableRow()"
              >
                {{ '@rich-text-editor-toolbar-table-remove-row' | i18next }}
              </button>
              <button
                type="button"
                class="btn btn-outline-secondary btn-sm"
                [disabled]="isDisabled"
                (click)="removeTableColumn()"
              >
                {{ '@rich-text-editor-toolbar-table-remove-column' | i18next }}
              </button>
            </div>
          }
          @if (isSourceMode) {
            <textarea
              class="form-control redbox-rich-text-source"
              [style.minHeight]="minHeight"
              [value]="sourceValue"
              [attr.aria-label]="'Raw ' + getSourceLabel() + ' editor'"
              [disabled]="isDisabled"
              (input)="onSourceValueChange($any($event.target).value)"
            ></textarea>
          } @else if (editor) {
            <div #editorSurface class="redbox-rich-text-editor-surface"></div>
          }
        </div>
      }
      @if (editorLoading) {
        <span role="status">{{ 'loading-alt-text' | i18next }}</span>
      }
      @if (editorLoadFailed) {
        <div role="alert">
          {{ 'Unable to load rich text. Save your changes and reload this page.' | i18next }}
        </div>
      }
      <ng-container *ngTemplateOutlet="getTemplateRef('after')" />
    }
  `,
  styles: [
    `
      .redbox-rich-text-toolbar {
        display: flex;
        flex-wrap: wrap;
        gap: 0.25rem;
        margin-bottom: 0.5rem;
      }

      .redbox-rich-text-toolbar-table {
        margin-top: -0.25rem;
      }

      :host ::ng-deep .redbox-rich-text-editor .ProseMirror {
        min-height: var(--redbox-rich-text-min-height, 200px);
        max-height: 60vh;
        overflow-y: auto;
        overscroll-behavior: contain;
        border: 1px solid #ced4da;
        border-radius: 0.25rem;
        padding: 0.75rem;
        background: #fff;
        outline: none;
      }

      :host ::ng-deep .redbox-rich-text-editor .ProseMirror table,
      :host ::ng-deep .redbox-rich-text-view table {
        width: 100%;
        border-collapse: collapse;
        table-layout: fixed;
        border: 1px solid #adb5bd;
      }

      :host ::ng-deep .redbox-rich-text-editor .ProseMirror th,
      :host ::ng-deep .redbox-rich-text-editor .ProseMirror td,
      :host ::ng-deep .redbox-rich-text-view th,
      :host ::ng-deep .redbox-rich-text-view td {
        border: 1px solid #adb5bd;
        padding: 0.4rem 0.5rem;
        vertical-align: top;
      }

      :host ::ng-deep .redbox-rich-text-editor .ProseMirror th,
      :host ::ng-deep .redbox-rich-text-view th {
        background: #f8f9fa;
        font-weight: 600;
      }

      :host ::ng-deep .redbox-rich-text-editor .ProseMirror .selectedCell {
        background: #e7f1ff;
      }

      .redbox-rich-text-source {
        font-family: monospace;
        resize: vertical;
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class RichTextEditorComponent extends FormFieldBaseComponent<string> implements DoCheck, OnDestroy {
  protected override logName = RichTextEditorComponentName;

  public editor: Editor | null = null;
  public renderedViewHtml = '';

  public outputFormat: RichTextEditorOutputFormatType = 'html';
  public showSourceToggle = false;
  public toolbar: string[] = [];
  public minHeight = '200px';
  public placeholder = '';
  public isSourceMode = false;
  public sourceValue = '';

  public editorLoading = false;
  public editorLoadFailed = false;
  private runtime?: typeof RichTextRuntime;
  private destroyed = false;
  private configured = false;
  private readonly pendingTasks = inject(PendingTasks);
  private editorTaskCleanup?: () => void;
  private valueSyncSub?: Subscription;

  @ViewChild('editorSurface')
  protected set editorSurface(surface: ElementRef<HTMLElement> | undefined) {
    if (!surface || !this.editor) {
      return;
    }
    // Move the existing editor DOM when returning from source mode or a hidden tab.
    const element = this.editor.options.element;
    if (element instanceof HTMLElement) {
      surface.nativeElement.append(...Array.from(element.childNodes));
    }
    this.editor.setOptions({ element: surface.nativeElement });
  }

  ngDoCheck(): void {
    if (
      this.runtime &&
      this.isVisible &&
      !this.editor &&
      !this.isReadonly &&
      !this.editorLoadFailed &&
      !this.destroyed
    ) {
      this.createEditor(this.formControl.value ?? '');
    }
    if (this.editor) {
      const editable = !this.isReadonly && !this.isDisabled;
      if (this.editor.isEditable !== editable) {
        this.editor.setEditable(editable, false);
      }
    }
    if (
      this.configured &&
      this.isVisible &&
      (!this.isReadonly || this.outputFormat === 'markdown') &&
      !this.runtime &&
      !this.editorLoading &&
      !this.editorLoadFailed &&
      !this.destroyed
    ) {
      this.editorTaskCleanup = this.pendingTasks.add();
      void this.loadEditor();
    }
  }

  protected loadRuntime(): Promise<typeof RichTextRuntime> {
    return import('./rich-text-editor.runtime');
  }

  private async loadEditor(): Promise<void> {
    this.editorLoading = true;
    this.requestRender();
    try {
      const runtime = await this.loadRuntime();
      if (this.destroyed) {
        return;
      }
      this.runtime = runtime;
      // Model/expression updates may have arrived while the chunk was loading.
      const value = this.formControl.value ?? '';
      this.applyViewValue(value);
      if (this.isVisible && !this.isReadonly) {
        this.createEditor(value);
      }
    } catch (error) {
      if (!this.destroyed) {
        this.editorLoadFailed = true;
        this.loggerService.error(`${this.logName}: Failed to load editor.`, error);
      }
    } finally {
      this.editorLoading = false;
      this.requestRender();
      this.editorTaskCleanup?.();
      this.editorTaskCleanup = undefined;
    }
  }
  private markdownViewEditor: Editor | null = null;
  private skipNextSync = false;
  private readonly cspNonce = inject(CSP_NONCE, { optional: true });

  @Input() public override model?: RichTextEditorModel;

  protected override setPropertiesFromComponentMapEntry(formFieldCompMapEntry: FormFieldCompMapEntry): void {
    super.setPropertiesFromComponentMapEntry(formFieldCompMapEntry);
    const componentConfig = this.componentDefinition?.config as RichTextEditorFieldComponentConfig | undefined;
    const defaults = new RichTextEditorFieldComponentConfig();

    this.outputFormat = componentConfig?.outputFormat ?? defaults.outputFormat;
    this.showSourceToggle = componentConfig?.showSourceToggle ?? defaults.showSourceToggle;
    this.toolbar = componentConfig?.toolbar ?? defaults.toolbar;
    this.minHeight = componentConfig?.minHeight ?? defaults.minHeight;
    this.placeholder = componentConfig?.placeholder ?? defaults.placeholder;

    const initialValue = this.formControl.value ?? '';
    this.sourceValue = initialValue;
    this.renderedViewHtml = this.toViewHtml(initialValue);
    this.configured = true;
  }

  protected override async initEventHandlers() {
    this.valueSyncSub?.unsubscribe();
    this.valueSyncSub = this.formControl.valueChanges.subscribe(value => {
      const nextValue = value ?? '';
      this.applyViewValue(nextValue);
      if (this.skipNextSync) {
        // This change originated from the editor itself, so pushing it back would loop.
        this.skipNextSync = false;
        return;
      }
      this.applyEditorValue(nextValue);
    });
  }

  /**
   * Invoked by the framework after expression-driven `model.value` updates so
   * the write can await the editor, and after silent writes that bypass the
   * valueChanges subscription.
   *
   * Without this, a "populate from related record" expression updates the model
   * but leaves the editor rendering its stale (usually empty) document.
   */
  public async syncDisplayFromModel(): Promise<void> {
    const control = this.model?.formControl;
    if (!control) {
      return;
    }
    const nextValue = control.value ?? '';
    this.applyViewValue(nextValue);
    this.applyEditorValue(nextValue);
  }

  private applyViewValue(value: string): void {
    this.sourceValue = value;
    this.renderedViewHtml = this.toViewHtml(value);
    this.requestRender();
  }

  private applyEditorValue(value: string): void {
    if (!this.editor) {
      return;
    }
    if (value === this.getEditorValue(this.editor)) {
      return;
    }
    // Display synchronisation must not wait for an update event: Tiptap omits
    // that event when the new value parses to the document it already holds.
    this.setEditorValue(value);
  }

  public override setDisabled(disabled: boolean, opts?: ModifyOptions): void {
    super.setDisabled(disabled, opts);
    if (this.editor) {
      this.editor.setEditable(!this.isReadonly && !this.isDisabled, false);
    }
  }

  public onToolbarAction(action: string): void {
    if (!this.editor || this.isDisabled) {
      return;
    }
    const chain = this.editor.chain().focus() as RichTextEditorChain;
    switch (action) {
      case 'bold':
        chain.toggleBold().run();
        break;
      case 'italic':
        chain.toggleItalic().run();
        break;
      case 'heading':
        chain.toggleHeading({ level: 2 }).run();
        break;
      case 'link':
        this.toggleLink();
        break;
      case 'bulletList':
        chain.toggleBulletList().run();
        break;
      case 'orderedList':
        chain.toggleOrderedList().run();
        break;
      case 'blockquote':
        chain.toggleBlockquote().run();
        break;
      case 'table':
        chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
        break;
      case 'undo':
        chain.undo().run();
        break;
      case 'redo':
        chain.redo().run();
        break;
      default:
        this.loggerService.warn(
          `${this.logName}: Unknown toolbar action '${action}' on '${this.formFieldConfigName()}'.`
        );
        break;
    }
  }

  public getToolbarLabelKey(action: string): string {
    const labelKeys: Record<string, string> = {
      heading: '@rich-text-editor-toolbar-heading',
      bold: '@rich-text-editor-toolbar-bold',
      italic: '@rich-text-editor-toolbar-italic',
      link: '@rich-text-editor-toolbar-link',
      bulletList: '@rich-text-editor-toolbar-bullet-list',
      orderedList: '@rich-text-editor-toolbar-ordered-list',
      blockquote: '@rich-text-editor-toolbar-blockquote',
      table: '@rich-text-editor-toolbar-table',
      undo: '@rich-text-editor-toolbar-undo',
      redo: '@rich-text-editor-toolbar-redo',
    };
    return labelKeys[action] ?? action;
  }

  public toggleSourceMode(): void {
    this.isSourceMode = !this.isSourceMode;
  }

  public onSourceValueChange(value: string): void {
    this.sourceValue = value;
    if (value === (this.formControl.value ?? '')) {
      return;
    }
    this.formControl.setValue(value);
    this.formControl.markAsDirty();
    this.formControl.markAsTouched();
  }

  public getSourceToggleLabelKey(): string {
    if (this.isSourceMode) {
      return '@rich-text-editor-source-toggle-rich-text';
    }
    if (this.outputFormat === 'markdown') {
      return '@rich-text-editor-source-toggle-markdown';
    }
    return '@rich-text-editor-source-toggle-html';
  }

  public getSourceLabel(): string {
    return this.outputFormat === 'markdown' ? 'Markdown' : 'HTML';
  }

  public addTableRow(): void {
    this.editor?.chain().focus().addRowAfter().run();
  }

  public addTableColumn(): void {
    this.editor?.chain().focus().addColumnAfter().run();
  }

  public removeTableRow(): void {
    this.editor?.chain().focus().deleteRow().run();
  }

  public removeTableColumn(): void {
    this.editor?.chain().focus().deleteColumn().run();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.editorTaskCleanup?.();
    this.editorTaskCleanup = undefined;
    this.valueSyncSub?.unsubscribe();
    this.editor?.destroy();
    this.editor = null;
    this.markdownViewEditor?.destroy();
    this.markdownViewEditor = null;
  }

  private createEditor(initialValue: string): void {
    this.editor?.destroy();
    this.editor = null;
    try {
      this.editor = new this.runtime!.Editor({
        extensions: this.buildExtensions(),
        injectNonce: this.resolveCspNonce(),
        contentType: this.outputFormat === 'markdown' ? 'markdown' : 'html',
        content: initialValue,
        editable: !this.isReadonly && !this.isDisabled,
        editorProps: {
          attributes: {
            'aria-label': this.placeholder || 'Rich text editor',
            class: 'redbox-rich-text-prosemirror',
          },
        },
        onSelectionUpdate: () => this.requestRender(),
        onTransaction: () => this.requestRender(),
        onUpdate: ({ editor }) => {
          const value = this.getEditorValue(editor);
          this.renderedViewHtml = this.toViewHtml(value);
          if (this.skipNextSync) {
            this.skipNextSync = false;
            return;
          }
          if (value === (this.formControl.value ?? '')) {
            return;
          }
          this.skipNextSync = true;
          this.formControl.setValue(value);
          this.formControl.markAsDirty();
          this.formControl.markAsTouched();
        },
      });
    } catch (error) {
      this.loggerService.error(`${this.logName}: Failed to create editor instance.`, error);
      this.editor = null;
      this.editorLoadFailed = true;
    }
  }

  private buildExtensions(): AnyExtension[] {
    return this.runtime!.buildExtensions(this.outputFormat);
  }

  private getEditorValue(editor: Editor): string {
    if (this.outputFormat === 'markdown') {
      try {
        if (typeof (editor as Editor & { getMarkdown?: () => string }).getMarkdown === 'function') {
          return this.normalizeEditorValue((editor as Editor & { getMarkdown: () => string }).getMarkdown());
        }
      } catch {}
    }
    return this.normalizeEditorValue(editor.getHTML());
  }

  private setEditorValue(value: string): void {
    if (!this.editor) {
      return;
    }
    this.editor.commands.setContent(value, {
      contentType: this.outputFormat === 'markdown' ? 'markdown' : 'html',
      emitUpdate: false,
    });
  }

  private toggleLink(): void {
    if (!this.editor) {
      return;
    }
    const activeHref = this.editor.getAttributes('link')?.['href'] as string | undefined;
    const enteredHref = globalThis?.prompt?.('Enter URL', activeHref || 'https://');
    if (enteredHref === null) {
      return;
    }
    if (enteredHref === '') {
      this.editor.chain().focus().unsetLink().run();
      return;
    }
    this.editor.chain().focus().toggleLink({ href: enteredHref }).run();
  }

  private toViewHtml(value: string): string {
    if (!value) {
      return '';
    }
    if (this.outputFormat !== 'markdown') {
      return value;
    }
    if (!this.runtime) {
      return `<pre>${escapeHtmlText(value)}</pre>`;
    }
    try {
      const mdEditor = this.getOrCreateMarkdownViewEditor();
      mdEditor.commands.setContent(value, { contentType: 'markdown' });
      return mdEditor.getHTML();
    } catch (error) {
      this.loggerService.error(`${this.logName}: Failed to parse markdown for view mode.`, error);
      return `<pre>${escapeHtmlText(value)}</pre>`;
    }
  }

  private getOrCreateMarkdownViewEditor(): Editor {
    if (!this.markdownViewEditor) {
      this.markdownViewEditor = new this.runtime!.Editor({
        extensions: this.buildExtensions(),
        injectNonce: this.resolveCspNonce(),
        contentType: 'markdown',
        content: '',
        editable: false,
      });
    }
    return this.markdownViewEditor;
  }

  private normalizeEditorValue(value: string): string {
    if (value === '<p></p>') {
      return '';
    }
    return value;
  }

  private resolveCspNonce(): string | undefined {
    const injectedNonce = this.cspNonce?.trim();
    if (injectedNonce) {
      return injectedNonce;
    }
    return undefined;
  }
}
