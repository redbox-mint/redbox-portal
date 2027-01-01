import { Component, inject, signal, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { FormFieldBaseComponent } from '@researchdatabox/portal-ng-common';
import {
  TabNavButtonComponentName,
  TabNavButtonFieldComponentDefinitionOutline,
} from '@researchdatabox/sails-ng-common';
import { TabComponent } from './tab.component';
import { FormService } from '../form.service';
import { FormComponent } from '../form.component';

@Component({
  selector: 'redbox-form-tab-nav-button',
  template: `
    @if (isVisible) {
      <ng-container *ngTemplateOutlet="getTemplateRef('before')" />
      <div class="rb-form-tab-nav-buttons">
        @if (endDisplayMode === 'disabled') {
          <button type="button" class="btn btn-secondary" [disabled]="!canGoPrev()" (click)="stepToTab(-1)">
            {{ prevLabel }}
          </button>
          <button type="button" class="btn btn-primary" [disabled]="!canGoNext()" (click)="stepToTab(1)">
            {{ nextLabel }}
          </button>
        }
        @if (endDisplayMode === 'hidden') {
          @if (canGoPrev()) {
            <button type="button" class="btn btn-secondary" (click)="stepToTab(-1)">{{ prevLabel }}</button>
          }
          @if (canGoNext()) {
            <button type="button" class="btn btn-primary" (click)="stepToTab(1)">{{ nextLabel }}</button>
          }
        }
      </div>
      <ng-container *ngTemplateOutlet="getTemplateRef('after')" />
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class TabNavButtonComponent extends FormFieldBaseComponent<undefined> implements OnInit {
  public override logName = TabNavButtonComponentName;
  public override componentDefinition?: TabNavButtonFieldComponentDefinitionOutline;
  private readonly formService = inject(FormService);

  private tabComponent: TabComponent | null = null;
  private tabIds: string[] = [];
  currentTabIndex = signal<number>(0);

  get prevLabel(): string {
    return this.translateLabel(this.componentDefinition?.config?.prevLabel, '@tab-nav-previous');
  }

  get nextLabel(): string {
    return this.translateLabel(this.componentDefinition?.config?.nextLabel, '@tab-nav-next');
  }

  get endDisplayMode(): string {
    return this.componentDefinition?.config?.endDisplayMode ?? 'disabled';
  }

  get targetTabContainerId(): string {
    return this.componentDefinition?.config?.targetTabContainerId ?? '';
  }

  ngOnInit() {
    this.resolveTabComponent();
  }

  private resolveTabComponent() {
    if (!this.targetTabContainerId) {
      this.loggerService.warn(`${this.logName}: No targetTabContainerId configured.`);
      return;
    }
    const entry = this.getFormComponent.getComponentDefByName(this.targetTabContainerId);
    if (entry?.component instanceof TabComponent) {
      this.tabComponent = entry.component;
      this.tabIds = this.tabComponent?.tabs?.map((tab, index) => tab.name ?? `${index}`) ?? [];
      this.currentTabIndex.set(this.getActiveTabIndex());
    } else {
      this.loggerService.warn(
        `${this.logName}: Target tab container '${this.targetTabContainerId}' not found or not a TabComponent.`
      );
    }
  }

  public canGoPrev(): boolean {
    if (!this.hasTargetTabs) {
      return false;
    }
    return this.getActiveTabIndex() > 0;
  }

  public canGoNext(): boolean {
    if (!this.hasTargetTabs) {
      return false;
    }
    return this.getActiveTabIndex() < this.tabIds.length - 1;
  }

  public stepToTab(step: number) {
    if (!this.hasTargetTabs) {
      return;
    }
    const newIndex = this.getActiveTabIndex() + step;
    if (newIndex >= 0 && newIndex < this.tabIds.length) {
      const tabId = this.tabIds[newIndex];
      if (this.tabComponent) {
        const result = this.tabComponent.selectTab(tabId);
        if (result.changed) {
          this.currentTabIndex.set(newIndex);
          // Replicate legacy behaviour where the viewport scrolls so the user can see the top of the tab
          const nativeElement = this.tabComponent?.formFieldCompMapEntry?.componentRef?.location.nativeElement;
          if (nativeElement) {
            nativeElement.scrollIntoView({
              behavior: this.formService.isDraftPreview ? 'instant' : 'smooth',
              block: 'start',
            });
          }
        } else {
          this.loggerService.warn(`${this.logName}: Tab selection did not change for tabId: ${tabId}`);
        }
      }
    } else {
      this.loggerService.warn(`${this.logName}: Invalid tab index: ${newIndex}`);
    }
  }

  private get hasTargetTabs(): boolean {
    return !!this.tabComponent && this.tabIds.length > 0;
  }

  private getActiveTabIndex(): number {
    const activeId = this.tabComponent?.activeTabId;
    if (activeId != null) {
      const idx = this.tabIds.indexOf(activeId);
      if (idx >= 0) {
        return idx;
      }
    }
    return this.currentTabIndex();
  }

  private translateLabel(label: string | undefined, fallback: string): string {
    return this.formService.translate(label ?? fallback);
  }

  protected get getFormComponent(): FormComponent {
    return this.formComponent;
  }
}
