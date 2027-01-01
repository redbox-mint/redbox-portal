import { Component, inject, type OnChanges, type SimpleChanges } from '@angular/core';
import { TranslationService } from '@researchdatabox/portal-ng-common';
import { translationHtmlSanitizerConfig } from '@researchdatabox/sails-ng-common';
import DOMPurify from 'dompurify';
import { FormConfigSettingsBase } from './form-config-settings-base';
import { FormConfigComponentControls } from './form-config-component-controls.component';
import type { Definition } from './form-config-draft';
import { FormConfigTranslationPicker } from './form-config-translation-picker.component';

type ContentFormat = 'plain' | 'html';

const pendingHtml = new WeakMap<Definition['component'], { source: string; rendered: string; removals: string[] }>();

const proseTags = [
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'br',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'blockquote',
  'ul',
  'ol',
  'li',
  'a',
  'hr',
  'code',
  'pre',
];
const proseAttrs = ['href', 'title'];
const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeText = (value: string) => value.replace(/[&<>"']/g, match => entities[match]).replace(/\r?\n/g, '<br>');

function inspectHtml(raw: string) {
  const fragment = document.createElement('template');
  fragment.innerHTML = raw;
  const clean = DOMPurify.sanitize(fragment.content, {
    ...translationHtmlSanitizerConfig,
    ALLOWED_TAGS: proseTags,
    ALLOWED_ATTR: proseAttrs,
    ADD_TAGS: ['body'],
    RETURN_DOM_FRAGMENT: true,
  });
  const removed = DOMPurify.removed.map(item =>
    'attribute' in item
      ? item.attribute?.name + ' on <' + item.from.nodeName.toLowerCase() + '>'
      : '<' + item.element.nodeName.toLowerCase() + '>'
  );
  fragment.content.replaceChildren(clean ?? '');
  return { html: fragment.innerHTML, removed: [...new Set(removed)] };
}

function plainSource(html: string): string | undefined {
  const lines = html.replaceAll('<br>', '\n');
  if (lines.includes('<')) return undefined;
  const text = lines.replace(
    /&(amp|lt|gt|quot|#39);/g,
    entity => Object.keys(entities).find(key => entities[key] === entity) ?? entity
  );
  return escapeText(text) === html ? text : undefined;
}

@Component({
  selector: 'form-config-content-settings',
  standalone: true,
  imports: [FormConfigComponentControls, FormConfigTranslationPicker],
  templateUrl: './form-config-content-settings.component.html',
})
export class FormConfigContentSettings extends FormConfigSettingsBase implements OnChanges {
  private readonly i18n = inject(TranslationService);
  readonly tools = [
    ['heading', 'Heading'],
    ['bold', 'Bold'],
    ['italic', 'Italic'],
    ['link', 'Link'],
    ['bulletList', 'Bulleted list'],
    ['orderedList', 'Numbered list'],
    ['blockquote', 'Quote'],
    ['table', 'Table'],
    ['undo', 'Undo'],
    ['redo', 'Redo'],
  ];
  format: ContentFormat = 'plain';
  source = '';
  rendered = '';
  removals: string[] = [];
  htmlApplied = false;
  formatReview?: string;
  staticReview = false;

  ngOnChanges(changes: SimpleChanges): void {
    if (
      (!changes['node'] || changes['node'].previousValue?.definition === this.definition) &&
      (!changes['item'] || changes['item'].previousValue === changes['item'].currentValue)
    )
      return;
    const stored = this.content;
    const plain = plainSource(stored);
    this.format = this.translated
      ? this.config['translationContentFormat'] === 'html'
        ? 'html'
        : 'plain'
      : plain === undefined
        ? 'html'
        : 'plain';
    this.source = this.translated || this.format === 'html' ? stored : (plain ?? '');
    const pending = pendingHtml.get(this.definition.component);
    if (pending && !this.translated) {
      this.format = 'html';
      this.source = pending.source;
    }
    this.removals = pending?.removals ?? [];
    this.rendered = pending?.rendered ?? '';
    this.formatReview = undefined;
    this.staticReview = false;
    this.htmlApplied = false;
  }

  get rich() {
    return this.item.componentClass === 'RichTextEditorComponent';
  }
  get translated() {
    return this.config['contentIsTranslationCode'] === true;
  }
  get templated() {
    return !!this.config['template'];
  }
  get content() {
    return typeof this.config['content'] === 'string' ? this.config['content'] : '';
  }
  private get translatedText(): string {
    return this.translations[this.content] ?? this.i18n.t(this.content);
  }
  get preview() {
    if (!this.translated) return this.removals.length ? this.rendered : this.content;
    const value = this.translatedText;
    return this.format === 'plain' ? escapeText(value) : inspectHtml(value).html;
  }
  get toolbar() {
    return Array.isArray(this.config['toolbar'])
      ? (this.config['toolbar'] as string[])
      : this.tools.map(([key]) => key);
  }
  get extraToolbar() {
    return this.toolbar.filter(item => !this.tools.some(([key]) => key === item));
  }
  get defaultText() {
    return typeof this.answer === 'string' ? this.answer : '';
  }
  get richConfig() {
    return this.formatReview === undefined
      ? this.config
      : { ...this.config, outputFormat: this.formatReview || undefined };
  }

  setting(key: string, value: unknown): void {
    if (key === 'outputFormat' && (value ?? 'html') !== (this.config['outputFormat'] ?? 'html')) {
      this.formatReview = typeof value === 'string' ? value : '';
      return;
    }
    this.component(key, value);
  }

  confirmFormat(): void {
    const value = this.formatReview || undefined;
    this.formatReview = undefined;
    this.component('outputFormat', value);
  }

  toggleTool(tool: string, checked: boolean): void {
    this.component('toolbar', checked ? [...this.toolbar, tool] : this.toolbar.filter(key => key !== tool));
  }

  changeMode(mode: string): void {
    if (mode !== 'plain' && mode !== 'html') return;
    this.format = mode;
    if (this.translated) this.component('translationContentFormat', mode);
    else if (mode === 'plain') {
      const html = inspectHtml(this.source).html.replace(/<br>|<\/p>/gi, '\n');
      this.editSource(
        plainSource(this.source) ?? new DOMParser().parseFromString(html, 'text/html').body.textContent?.trimEnd() ?? ''
      );
    } else this.editSource(escapeText(this.source));
  }

  editSource(value: string): void {
    this.htmlApplied = false;
    this.source = value;
    if (this.format === 'plain') {
      pendingHtml.delete(this.definition.component);
      this.component('content', escapeText(value) || undefined);
      this.removals = [];
      return;
    }
    const { html, removed } = inspectHtml(value);
    this.rendered = html;
    this.removals = removed;
    if (!removed.length) {
      pendingHtml.delete(this.definition.component);
      this.component('content', html || undefined);
    } else {
      pendingHtml.set(this.definition.component, { source: value, rendered: html, removals: removed });
      this.validation.emit({ key: 'content', message: 'Review the removed HTML before saving.' });
    }
  }

  acceptHtml(source: HTMLTextAreaElement): void {
    this.source = this.rendered;
    this.removals = [];
    pendingHtml.delete(this.definition.component);
    this.component('content', this.source || undefined);
    this.htmlApplied = true;
    source.focus();
  }

  useStaticContent(): void {
    this.staticReview = false;
    this.source = this.translatedText;
    const component = this.definition.component;
    this.write(component, 'contentIsTranslationCode', undefined);
    this.write(component, 'translationContentFormat', undefined);
    this.write(component, 'content', this.format === 'plain' ? escapeText(this.source) : inspectHtml(this.source).html);
    this.changed.emit();
  }

  changeContentKey(value: string): void {
    if (value && !/^@[\w.:-]+$/.test(value)) {
      this.validation.emit({ key: 'content', message: 'Choose a translation key or switch to static content.' });
      return;
    }
    this.component('content', value || undefined);
  }
}
