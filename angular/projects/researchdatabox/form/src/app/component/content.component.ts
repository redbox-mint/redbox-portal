import {
  afterRenderEffect,
  Component,
  ElementRef,
  inject,
  DestroyRef,
  Input,
  ChangeDetectionStrategy,
  signal,
  viewChild,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { Subscription, merge, switchMap, timer, takeUntil, filter } from 'rxjs';
import { FormComponentEventBus } from '../form-state/events/form-component-event-bus.service';
import { FormComponentEventType } from '../form-state/events/form-component-event.types';
import {
  FormFieldBaseComponent,
  HandlebarsTemplateService,
  TranslationService,
} from '@researchdatabox/portal-ng-common';
import { FormComponent } from '../form.component';
import {
  ContentComponentName,
  ContentFieldComponentConfig,
  FormComponentDefinitionOutline,
  FormFieldComponentStatus,
  formVisibilityBinding,
  guessType,
  handlebarsTemplate,
} from '@researchdatabox/sails-ng-common';

/*
 * *** Migration Notes ***
 * This component may replace legacy components: ContentComponent and HtmlRawComponent.
 * This component allows showing static content or a model value in a read-only way.
 *
 * The 'template' is intended for *very* simple display formatting using Handlebars.
 * If the template becomes more than one or two elements or handlebars directives,
 * then it likely should be a dedicated component instead of a template.
 *
 * There are a number of default component transforms from other components into this component in view-only mode.
 * See 'defaultTransforms in 'sails-ng-common/src/config/form-override.model.ts'.
 *
 * There is no data binding in the ContentComponent.
 * If you find you need to change the value of the ContentComponent, either:
 * - use an expression to change the 'content' to some other static content
 * - use a different component that caters for what you want to do
 *
 * Use Cases:
 * - show value of an editable component (e.g. SimpleInputComponent) in view mode
 * - show a static content value
 */

@Component({
  selector: 'redbox-content',
  template: `
    @if (isVisible) {
      <ng-container *ngTemplateOutlet="getTemplateRef('before')" />
      <span
        #renderedContent
        class="rb-form-content"
        [class.rb-form-rich-text-content]="isRichTextContent"
        [attr.aria-busy]="isContentLoading()"
        [innerHtml]="content"
      ></span>
      <ng-container *ngTemplateOutlet="getTemplateRef('after')" />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class ContentComponent extends FormFieldBaseComponent<string> {
  protected override logName: string = ContentComponentName;
  private readonly contentValue = signal('');
  private readonly renderedContent = viewChild<ElementRef<HTMLElement>>('renderedContent');
  private readonly document = inject(DOCUMENT);
  public get content(): string {
    return this.contentValue();
  }
  public set content(value: string) {
    if (!/<h[1-6]\b/i.test(value)) {
      this.contentValue.set(value);
      return;
    }
    const html = this.document.createElement('template');
    html.innerHTML = value;
    let removed = false;
    for (const heading of html.content.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
      if (
        heading.textContent?.trim() ||
        heading.getAttribute('aria-label')?.trim() ||
        heading.getAttribute('aria-labelledby')?.trim() ||
        [...heading.querySelectorAll('img[alt]')].some(image => image.getAttribute('alt')?.trim())
      )
        continue;
      heading.remove();
      removed = true;
    }
    this.contentValue.set(removed ? html.innerHTML : value);
  }
  public isRichTextContent = false;
  public readonly isContentLoading = signal(false);
  private renderVersion = 0;
  private readonly contentDestroyRef = inject(DestroyRef);
  private contentInitialization?: Promise<void>;
  private renderContent?: () => void;
  private contentDestroyed = false;
  private readonly contentEventBus = inject(FormComponentEventBus);

  protected async refreshContent(): Promise<void> {
    await this.contentInitialization;
    if (!this.contentDestroyed) this.renderContent?.();
  }

  protected formValueChangesSub?: Subscription;
  protected formBindTimeoutId?: ReturnType<typeof setTimeout>;

  /**
   * The model associated with this component.
   */
  @Input() public override model?: never;

  protected handlebarsTemplateService = inject(HandlebarsTemplateService);
  protected translationService = inject(TranslationService);

  protected get getFormComponent(): FormComponent {
    return this.formComponent;
  }

  constructor() {
    super();
    afterRenderEffect(() => {
      const content = this.renderedContent()?.nativeElement;
      const definition = this.formFieldCompMapEntry?.compConfigJson as FormComponentDefinitionOutline | undefined;
      const original = definition?.previewDefinition?.componentClass;
      if (
        !content ||
        !definition ||
        !original ||
        !this.getFormComponent.previewMode ||
        this.getFormComponent.editMode()
      )
        return;
      // The compiled form has already been filtered to View and can omit its mode constraints.
      if (
        original === ContentComponentName &&
        !formVisibilityBinding({ ...definition, constraints: { allowModes: ['view'] } }, [])
      )
        return;

      this.contentValue(); // Recheck focusability whenever the rendered answer changes.
      const selector = '[class*="rb-preview-definition-"]';
      const values = [...content.querySelectorAll<HTMLElement>(selector)].filter(
        value => !value.querySelector(selector)
      );
      const heading = content.querySelector<HTMLElement>(':scope > :is(h1, h2, h3, h4, h5, h6):only-child');
      if ((values.length || heading) && content.hasAttribute('data-preview-read-only-value')) {
        content.removeAttribute('data-preview-read-only-value');
        content.removeAttribute('tabindex');
      }
      for (const value of values.length ? values : [heading ?? content]) {
        if (value.hasAttribute('tabindex') && !value.hasAttribute('data-preview-read-only-value')) continue;
        const hasValue = !!value.textContent?.trim() || !!value.querySelector('img[alt]:not([alt=""])');
        const hasControl = !!value.querySelector(
          'a[href], button:enabled, input:not([type=hidden]):enabled, select:enabled, textarea:enabled, summary, [tabindex="0"]'
        );
        value.toggleAttribute('data-preview-read-only-value', hasValue && !hasControl);
        if (hasValue && !hasControl) value.tabIndex = 0;
        else value.removeAttribute('tabindex');
      }
    });
  }

  protected override async initData(): Promise<void> {
    this.contentInitialization = this.initializeContent();
    await this.contentInitialization;
  }

  private async initializeContent(): Promise<void> {
    const version = ++this.renderVersion;
    this.formValueChangesSub?.unsubscribe();
    if (this.formBindTimeoutId) clearTimeout(this.formBindTimeoutId);
    this.isContentLoading.set(false);

    const config = this.componentDefinition?.config as ContentFieldComponentConfig;

    const template = config?.template ?? '';
    const content = config?.content ?? '';
    this.isRichTextContent = !!config?.outputFormat;
    const contentIsTranslationCode =
      (config as { contentIsTranslationCode?: boolean } | undefined)?.contentIsTranslationCode === true;
    const translationContentFormat =
      (config as { translationContentFormat?: 'plain' | 'html' } | undefined)?.translationContentFormat === 'html'
        ? 'html'
        : 'plain';

    if (this.shouldRenderWithTemplate(config)) {
      // If there is both a content and template, retrieve the template and provide the content as context.
      const name = this.name;
      const templateLineagePath = [
        ...(this.formFieldCompMapEntry?.lineagePaths?.formConfig ?? []),
        'component',
        'config',
        'template',
      ];
      const source = (this.formFieldCompMapEntry?.compConfigJson as FormComponentDefinitionOutline | undefined)
        ?.previewDefinition;
      const reportFailure = () => {
        if (source) this.getFormComponent.reportPreviewFailure(source.templatePointer ?? source.pointer, true);
      };
      this.content = '';
      this.isContentLoading.set(true);
      try {
        await this.handlebarsTemplateService.prepareTemplates(template);
        const compiledItems = await this.getFormComponent.getRecordCompiledItems();
        if (version !== this.renderVersion || this.contentDestroyRef.destroyed) return;
        const renderTemplate = (formData: Record<string, unknown> = {}) => {
          // Build the variables available to the template.
          const context = this.buildTemplateContext(config, formData);
          const extra = { libraries: { handlebars: handlebarsTemplate } };
          this.content = compiledItems.evaluate(templateLineagePath, context, extra)?.toString() ?? '';
        };
        this.renderContent = () => renderTemplate(this.getFormComponent.form?.getRawValue?.() ?? {});
        const initialForm = this.getFormComponent.form;
        renderTemplate(initialForm?.getRawValue?.() ?? initialForm?.value ?? {});

        const bindRenderToForm = (attempt = 0) => {
          if (version !== this.renderVersion || this.contentDestroyRef.destroyed) return;
          const maxAttempts = 100;
          const form = this.getFormComponent.form;
          if (!form) {
            if (attempt < maxAttempts) {
              this.formBindTimeoutId = setTimeout(() => bindRenderToForm(attempt + 1), 50);
            }
            return;
          }

          // Build the variables available to the template.
          const update = () => {
            try {
              renderTemplate(form.getRawValue?.() ?? form.value ?? {});
            } catch (error) {
              reportFailure();
              this.loggerService.error(`${this.logName}: Error updating content component '${name}'`, error);
              this.status.set(FormFieldComponentStatus.ERROR);
            }
          };
          update();
          this.formValueChangesSub?.unsubscribe();
          // Expression/behaviour writes can notify only the leaf control. Their
          // field events still reach us even when root valueChanges stays silent.
          // Batch silent field writes, cancelling their queued refresh when the
          // root emits and renders synchronously instead.
          this.formValueChangesSub = merge(
            form.valueChanges,
            this.contentEventBus.select$(FormComponentEventType.FIELD_VALUE_CHANGED).pipe(
              filter(
                event => event.formScopeId === this.getFormComponent.eventScopeId && event.isCurrent?.() !== false
              ),
              switchMap(() => timer(0).pipe(takeUntil(form.valueChanges)))
            )
          ).subscribe(() => {
            if (!this.contentDestroyed) update();
          });
        };

        bindRenderToForm();
        this.loggerService.debug(
          `${this.logName}: Set content component '${name}' at ${JSON.stringify(templateLineagePath)} from handlebars template ${JSON.stringify({ content, template })}`
        );
      } catch (error) {
        if (version !== this.renderVersion || this.contentDestroyRef.destroyed) return;
        reportFailure();
        this.loggerService.error(
          `${this.logName}: Error loading content component '${name}' at ${JSON.stringify(templateLineagePath)}`,
          error
        );
        this.status.set(FormFieldComponentStatus.ERROR);
        this.content = '';
        throw error;
      } finally {
        if (version === this.renderVersion) this.isContentLoading.set(false);
      }
    } else if (content && !template && guessType(content) === 'string') {
      // If there is content and no template, and the content is a string, display the content.
      if (contentIsTranslationCode) {
        const translatedContent = this.translate(content as string);
        this.content = translationContentFormat === 'html' ? translatedContent : this.escapeHtml(translatedContent);
      } else {
        this.content = content as string;
      }
    } else {
      // If no content or template, display a blank string.
      this.content = '';
    }
  }

  protected shouldRenderWithTemplate(config: ContentFieldComponentConfig): boolean {
    return config?.content !== undefined && config?.content !== null && !!config?.template;
  }

  protected buildTemplateContext(
    config: ContentFieldComponentConfig,
    formData: Record<string, unknown>
  ): Record<string, unknown> {
    const runtimeContext = this.getRuntimeTemplateContext();
    return {
      content: structuredClone(config?.content ?? ''),
      formData: structuredClone(formData),
      translationService: this.translationService,
      branding: runtimeContext.branding,
      portal: runtimeContext.portal,
      oid: runtimeContext.oid,
      runtimeContext: this.getFormComponent.getExpressionRuntimeContext(),
      requestParams: structuredClone(this.getFormComponent.requestParams()),
      workflow: structuredClone(this.formComponent.formConfigMeta['workflow'] ?? {}),
      outputFormat: config?.outputFormat,
    };
  }

  private translate(value: string): string {
    const translated = this.translationService.t(value);
    return translated === undefined || translated === null ? value : translated.toString();
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  protected getRuntimeTemplateContext(): { branding: string; portal: string; oid: string } {
    const oid = String(this.getFormComponent.trimmedParams.oid() ?? '').trim();
    const branding = String(this.getFormComponent.trimmedParams.branding() ?? '').trim();
    const portal = String(this.getFormComponent.trimmedParams.portal() ?? '').trim();
    return { branding, portal, oid };
  }

  ngOnDestroy(): void {
    this.renderVersion++;
    this.contentDestroyed = true;
    this.renderContent = undefined;
    if (this.formBindTimeoutId) {
      clearTimeout(this.formBindTimeoutId);
    }
    this.formValueChangesSub?.unsubscribe();
  }
}
