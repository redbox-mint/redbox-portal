import { Component, DestroyRef, ElementRef, Input, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  FormFieldBaseComponent,
  FormFieldCompMapEntry,
  FormFieldModel,
  HandlebarsTemplateService,
} from '@researchdatabox/portal-ng-common';
import {
  CheckboxTreeComponentName,
  CheckboxTreeFieldComponentConfig,
  CheckboxTreeModelName,
  CheckboxTreeModelValueType,
  CheckboxTreeNode,
  CheckboxTreeSelectedItem,
  DynamicScriptResponse,
  handlebarsTemplate,
  checkboxTreeStoredCode,
  checkboxTreeSelectionKeys,
} from '@researchdatabox/sails-ng-common';
import { trackRetiredChoices } from './option-input-base.component';
import { FormComponent } from '../form.component';
import { VocabTreeService, VocabTreeApiNode } from '../service/vocab-tree.service';

type CheckboxTreeRenderNode = CheckboxTreeNode & { children?: CheckboxTreeRenderNode[]; displayLabel: string };

export class CheckboxTreeModel extends FormFieldModel<CheckboxTreeModelValueType> {
  protected override logName = CheckboxTreeModelName;
}

@Component({
  selector: 'redbox-checkbox-tree',
  template: `
    @if (isVisible) {
      <ng-container *ngTemplateOutlet="getTemplateRef('before')" />
      <div
        class="redbox-checkbox-tree"
        role="tree"
        aria-multiselectable="true"
        [attr.aria-labelledby]="layoutLabelId"
        [attr.aria-describedby]="layoutErrorDescription"
        [attr.aria-label]="layoutLabelId ? null : (accessibleFieldLabel | i18next | plainTextLabel)"
        (keydown)="onTreeKeydown($event)"
      >
        @if (rootLoading) {
          <div class="rb-tree-status rb-tree-status-muted">Loading vocabulary tree...</div>
        }
        <ng-container *ngTemplateOutlet="treeNodes; context: { $implicit: rootNodes, level: 1 }"></ng-container>
      </div>
      @if (rootError) {
        <div class="rb-tree-status rb-tree-status-error">{{ rootError }}</div>
      }
      <ng-container *ngTemplateOutlet="getTemplateRef('after')" />
    }

    <ng-template #treeNodes let-nodes let-level="level">
      @for (node of nodes; track node.id; let position = $index) {
        <div
          class="rb-tree-node"
          role="treeitem"
          #treeItem
          [id]="getCheckboxId(node) + '-item'"
          [attr.aria-level]="level"
          [attr.aria-posinset]="position + 1"
          [attr.aria-setsize]="nodes.length"
          [attr.aria-describedby]="layoutErrorDescription"
          [attr.aria-labelledby]="getCheckboxId(node) + '-label'"
          [attr.aria-expanded]="canExpand(node, level) ? isExpanded(node) : null"
          [attr.aria-checked]="isSelectable(node) || isIndeterminate(node) ? getAriaChecked(node) : null"
          [attr.aria-disabled]="isNodeDisabled(node) && !canExpand(node, level) ? 'true' : null"
          [attr.tabindex]="getTabIndex(node)"
          [class.rb-tree-focused]="focusedNodeId === node.id"
          [style.--rb-tree-indent]="(level - 1) * 1.15 + 'rem'"
          (focus)="focusedNodeId = node.id"
          (click)="treeItem.focus()"
        >
          <div class="rb-tree-row">
            @if (canExpand(node, level)) {
              <span class="rb-expander" aria-hidden="true" (click)="toggleExpand(node, level)">
                {{ isExpanded(node) ? '▼' : '▶' }}
              </span>
            } @else {
              <span class="rb-expander-placeholder" aria-hidden="true"></span>
            }

            @if (isSelectable(node)) {
              <input
                #checkbox
                type="checkbox"
                class="rb-tree-checkbox"
                tabindex="-1"
                aria-hidden="true"
                [checked]="isSelected(node)"
                [indeterminate]="isIndeterminate(node)"
                [disabled]="isNodeDisabled(node)"
                [attr.aria-labelledby]="getCheckboxId(node) + '-label'"
                [id]="getCheckboxId(node)"
                (mousedown)="$event.preventDefault()"
                (change)="onNodeChecked(node, checkbox.checked)"
              />
            }
            <label
              class="rb-tree-label"
              [id]="getCheckboxId(node) + '-label'"
              [class.rb-tree-label-root]="level === 1"
              [attr.for]="isSelectable(node) && !canExpand(node, level) ? getCheckboxId(node) : null"
              (click)="onLabelClick(node, level)"
              >{{ node.displayLabel | i18next }}</label
            >
          </div>
        </div>
        @if (loadErrors.has(node.id)) {
          <div class="rb-tree-status rb-tree-status-error rb-tree-status-nested">{{ loadErrors.get(node.id) }}</div>
        }
        @if (isNodeLoading(node.id)) {
          <div class="rb-tree-status rb-tree-status-muted rb-tree-status-nested">Loading...</div>
        }
        @if (isExpanded(node) && node.children?.length) {
          <ng-container
            *ngTemplateOutlet="treeNodes; context: { $implicit: node.children, level: level + 1 }"
          ></ng-container>
        }
      }
    </ng-template>
  `,
  styles: [
    `
      .redbox-checkbox-tree {
        --rb-tree-border: #c9d3df;
        --rb-tree-bg: #f7f9fc;
        --rb-tree-bg-soft: #eef2f7;
        --rb-tree-text: #1d1f24;
        --rb-tree-muted: #5f6774;
        --rb-tree-accent: #0f3a66;
        --rb-focus-color: #0f3a66;
        border-radius: 0.6rem;
        padding: 0.55rem 0.5rem;
        font-size: inherit;
        background:
          linear-gradient(180deg, rgba(255, 255, 255, 0.95) 0%, rgba(247, 249, 252, 0.97) 80%),
          linear-gradient(90deg, var(--rb-tree-bg-soft) 0%, var(--rb-tree-bg) 100%);
        box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.8);
      }

      .rb-tree-node {
        border-radius: 0.45rem;
        margin: 0.1rem 0;
        padding-inline-start: min(var(--rb-tree-indent), 25%);
      }

      .rb-tree-node[tabindex='0']:focus-visible {
        outline: 2px solid var(--rb-focus-color);
        outline-offset: 2px;
        border-radius: 0.45rem;
      }

      .rb-tree-node[tabindex='0']:focus:not(:focus-visible) {
        outline: none;
      }

      .rb-tree-row {
        min-height: 2rem;
        border-radius: 0.45rem;
        display: flex;
        align-items: center;
        gap: 0.45rem;
        padding: 0.05rem 0.35rem 0.05rem 0.05rem;
        color: var(--rb-tree-text);
        transition:
          background-color 120ms ease,
          color 120ms ease;
      }

      .rb-tree-focused {
        background-color: rgba(15, 58, 102, 0.08);
      }

      .rb-expander,
      .rb-expander-placeholder {
        width: 1.05rem;
        height: 1.05rem;
        flex: 0 0 1.05rem;
      }

      .rb-expander {
        border: none;
        background: transparent;
        color: #0b0c0f;
        padding: 0;
        border-radius: 0.2rem;
        line-height: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
      }

      .rb-expander:hover {
        background-color: rgba(15, 58, 102, 0.12);
        color: var(--rb-tree-accent);
      }

      .rb-tree-checkbox {
        width: 1rem;
        height: 1rem;
        margin: 0;
        flex: 0 0 1rem;
        accent-color: #12497f;
        cursor: pointer;
      }

      .rb-tree-label {
        margin: 0;
        overflow-wrap: anywhere;
        line-height: 1.25;
        font-size: inherit;
        font-weight: 500;
        letter-spacing: 0.005em;
        color: #272b31;
        cursor: pointer;
      }

      .rb-tree-checkbox:disabled,
      .rb-tree-node[aria-disabled='true'] .rb-tree-label {
        cursor: default;
      }

      .rb-tree-label-root {
        font-weight: 700;
        letter-spacing: 0.01em;
      }

      .rb-tree-status {
        font-size: 0.8rem;
        line-height: 1.3;
        margin-top: 0.35rem;
      }

      .rb-tree-status-muted {
        color: var(--rb-tree-muted);
      }

      .rb-tree-status-error {
        color: #ad2a2a;
      }

      .rb-tree-status-nested {
        margin-left: 1.8rem;
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class CheckboxTreeComponent extends FormFieldBaseComponent<CheckboxTreeModelValueType> {
  protected override logName = CheckboxTreeComponentName;

  public rootNodes: CheckboxTreeRenderNode[] = [];
  public rootError: string | null = null;
  public rootLoading = false;
  public loadErrors = new Map<string, string>();
  public focusedNodeId: string | null = null;

  private readonly treeHost = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly vocabTreeService = inject(VocabTreeService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly handlebarsTemplateService = inject(HandlebarsTemplateService);
  private readonly selectedByNotation = new Map<string, CheckboxTreeSelectedItem>();
  private readonly selectedNotationIndex = new Set<string>();
  private readonly nodeById = new Map<string, CheckboxTreeRenderNode>();
  private readonly parentById = new Map<string, string | null>();
  private readonly expandedNodeIds = new Set<string>();
  private readonly loadingNodeIds = new Set<string>();
  private readonly loadedNodeIds = new Set<string>();
  private readonly pathHydratedNodeIds = new Set<string>();
  // Concurrent callers of loadChildren for the same node await the same promise
  // rather than racing — needed since expandToSelectedNodes runs chains in parallel
  // and sibling chains can hit the same shared ancestor at the same time.
  private readonly inFlightChildLoads = new Map<string, Promise<void>>();
  private modelSubscriptionInitialised = false;
  private displaySyncInFlight?: Promise<void>;
  private displaySyncQueued = false;

  private leafOnly = true;
  private inlineVocab = false;
  private vocabRef = '';
  private maxDepth?: number;
  private labelTemplate = '';
  private labelTemplatePath: (string | number)[] = [];
  private compiledItems?: DynamicScriptResponse;

  @Input() public override model?: CheckboxTreeModel;
  public readonly selectedItem = signal<CheckboxTreeSelectedItem | null>(null);

  protected get getFormComponent(): FormComponent {
    return this.formComponent;
  }

  protected override setPropertiesFromComponentMapEntry(formFieldCompMapEntry: FormFieldCompMapEntry): void {
    super.setPropertiesFromComponentMapEntry(formFieldCompMapEntry);
    const cfg =
      (this.componentDefinition?.config as CheckboxTreeFieldComponentConfig) ?? new CheckboxTreeFieldComponentConfig();
    this.leafOnly = cfg.leafOnly ?? true;
    this.inlineVocab = cfg.inlineVocab ?? false;
    this.vocabRef = String(cfg.vocabRef ?? '').trim();
    this.maxDepth = typeof cfg.maxDepth === 'number' ? cfg.maxDepth : undefined;
    this.labelTemplate = String(cfg.labelTemplate ?? '').trim();
    this.labelTemplatePath = [
      ...(this.formFieldCompMapEntry?.lineagePaths?.formConfig ?? []),
      'component',
      'config',
      'labelTemplate',
    ];
    this.compiledItems = undefined;
    this.rootNodes = this.normalizeNodes(cfg.treeData ?? []);
    this.syncSelectionFromModel();
    this.bindModelValueSync();
  }

  protected override async initData(): Promise<void> {
    trackRetiredChoices(this.formControl, () => this.rootNodes, true);
    await this.prepareLabelTemplate();
    this.applyDisplayLabels(this.rootNodes);
    this.rebuildIndexes(this.rootNodes, null);
    if (!this.inlineVocab && this.rootNodes.length === 0 && this.vocabRef) {
      await this.loadRootNodes();
    }
    this.syncSelectionFromModel();
    await this.expandToSelectedNodes();
    this.formControl?.updateValueAndValidity({ emitEvent: false });
    this.focusedNodeId = this.rootNodes[0]?.id ?? null;
  }

  public isExpanded(node: CheckboxTreeRenderNode): boolean {
    return this.expandedNodeIds.has(node.id);
  }

  public isSelected(node: CheckboxTreeRenderNode): boolean {
    if (this.selectedNotationIndex.size === 0) {
      return false;
    }
    return this.getNodeSelectionKeys(node).some(key => this.selectedNotationIndex.has(key));
  }

  public isSelectable(node: CheckboxTreeRenderNode): boolean {
    if (!this.leafOnly) {
      return true;
    }
    return !node.hasChildren;
  }

  public isIndeterminate(node: CheckboxTreeRenderNode): boolean {
    if (this.isSelected(node)) {
      return false;
    }
    return this.hasSelectedDescendant(node);
  }

  public getAriaChecked(node: CheckboxTreeRenderNode): 'true' | 'false' | 'mixed' {
    if (this.isSelected(node)) {
      return 'true';
    }
    if (this.isIndeterminate(node)) {
      return 'mixed';
    }
    return 'false';
  }

  public canExpand(node: CheckboxTreeRenderNode, level: number): boolean {
    if (!(node.hasChildren || (node.children?.length ?? 0) > 0)) {
      return false;
    }
    if (typeof this.maxDepth === 'number' && this.maxDepth > 0 && level >= this.maxDepth) {
      return false;
    }
    return true;
  }

  public isNodeLoading(nodeId: string): boolean {
    return this.loadingNodeIds.has(nodeId);
  }

  public getCheckboxId(node: CheckboxTreeRenderNode): string {
    const path = this.formFieldCompMapEntry?.lineagePaths?.angularComponentsJsonPointer;
    return `${path ? 'rb-tree-' + encodeURIComponent(path) : (this.name ?? 'checkbox-tree')}-${encodeURIComponent(node.id)}`;
  }

  public getTabIndex(node: CheckboxTreeRenderNode): number {
    const focusId = this.focusedNodeId ?? this.rootNodes[0]?.id ?? null;
    return node.id === focusId ? 0 : -1;
  }

  public async toggleExpand(node: CheckboxTreeRenderNode, level: number): Promise<void> {
    if (!this.canExpand(node, level)) {
      return;
    }
    if (this.isExpanded(node)) {
      this.expandedNodeIds.delete(node.id);
      return;
    }
    this.expandedNodeIds.add(node.id);
    if (this.vocabRef && !this.inlineVocab && node.hasChildren && !this.loadedNodeIds.has(node.id)) {
      if (this.pathHydratedNodeIds.has(node.id)) {
        this.vocabTreeService.clearChildrenCacheEntry(this.vocabRef, node.id);
      }
      await this.loadChildren(node);
    }
  }

  public onLabelClick(node: CheckboxTreeRenderNode, level: number): void {
    if (this.canExpand(node, level)) void this.toggleExpand(node, level);
  }

  public onNodeChecked(node: CheckboxTreeRenderNode, checked: boolean): void {
    if (this.isNodeDisabled(node)) {
      return;
    }
    const notation = this.getNotation(node);
    if (!notation) {
      return;
    }
    if (checked) {
      this.selectedByNotation.set(notation, {
        notation,
        label: node.displayLabel,
        name: notation && node.displayLabel ? `${notation} - ${node.displayLabel}` : node.displayLabel || notation,
        genealogy: this.getGenealogy(node),
      });
      this.rebuildSelectedNotationIndex();
      this.selectedItem.set(this.selectedByNotation.get(notation) ?? null);
    } else {
      const keys = this.getNodeSelectionKeys(node);
      for (const selected of this.selectedByNotation.keys()) {
        if (checkboxTreeSelectionKeys(selected).some(key => keys.includes(key)))
          this.selectedByNotation.delete(selected);
      }
      this.rebuildSelectedNotationIndex();
      this.selectedItem.set(null);
    }
    this.syncModelFromSelection();
  }

  public isNodeDisabled(node: CheckboxTreeRenderNode): boolean {
    return !this.getFormComponent.editMode() || this.isDisabled || this.isReadonly || node.disabled === true;
  }

  public onTreeKeydown(event: KeyboardEvent): void {
    const visible = this.getVisibleNodes();
    if (visible.length === 0) {
      return;
    }
    const focusedId = this.focusedNodeId ?? visible[0].id;
    const currentIndex = Math.max(
      0,
      visible.findIndex(node => node.id === focusedId)
    );
    const currentNode = visible[currentIndex];
    const currentLevel = this.getNodeLevel(currentNode.id);

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        this.focusedNodeId = visible[Math.min(currentIndex + 1, visible.length - 1)].id;
        break;
      case 'ArrowUp':
        event.preventDefault();
        this.focusedNodeId = visible[Math.max(currentIndex - 1, 0)].id;
        break;
      case 'Home':
      case 'End':
        event.preventDefault();
        this.focusedNodeId = (event.key === 'Home' ? visible[0] : visible[visible.length - 1]).id;
        break;
      case 'ArrowRight':
        event.preventDefault();
        if (this.canExpand(currentNode, currentLevel)) {
          if (!this.isExpanded(currentNode)) {
            void this.toggleExpand(currentNode, currentLevel);
          } else if ((currentNode.children?.length ?? 0) > 0) {
            this.focusedNodeId = currentNode.children![0].id;
          }
        }
        break;
      case 'ArrowLeft':
        event.preventDefault();
        if (this.isExpanded(currentNode)) {
          this.expandedNodeIds.delete(currentNode.id);
        } else {
          const parentId = this.parentById.get(currentNode.id);
          if (parentId) {
            this.focusedNodeId = parentId;
          }
        }
        break;
      case ' ':
      case 'Enter':
        event.preventDefault();
        if (this.isSelectable(currentNode) && !this.isNodeDisabled(currentNode)) {
          this.onNodeChecked(currentNode, !this.isSelected(currentNode));
        } else if (event.key === 'Enter' && this.canExpand(currentNode, currentLevel)) {
          void this.toggleExpand(currentNode, currentLevel);
        }
        break;
      default:
        return;
    }
    const focused = this.focusedNodeId && this.nodeById.get(this.focusedNodeId);
    if (focused)
      this.treeHost.nativeElement.ownerDocument.getElementById(this.getCheckboxId(focused) + '-item')?.focus();
  }

  private async loadRootNodes(): Promise<void> {
    this.rootLoading = true;
    try {
      const response = await this.vocabTreeService.getChildren(this.vocabRef);
      this.rootNodes = this.toRenderNodes(response.data);
      this.rebuildIndexes(this.rootNodes, null);
    } catch (error) {
      this.rootError = this.describeLoadError(error);
    } finally {
      this.rootLoading = false;
    }
  }

  private loadChildren(parent: CheckboxTreeRenderNode): Promise<void> {
    const existing = this.inFlightChildLoads.get(parent.id);
    if (existing) {
      return existing;
    }
    this.loadingNodeIds.add(parent.id);
    this.loadErrors.delete(parent.id);
    const pending = (async () => {
      try {
        const response = await this.vocabTreeService.getChildren(this.vocabRef, parent.id);
        parent.children = this.toRenderNodes(response.data);
        this.loadedNodeIds.add(parent.id);
        this.pathHydratedNodeIds.delete(parent.id);
        this.rebuildIndexes(parent.children, parent.id);
      } catch (error) {
        this.loadErrors.set(parent.id, this.describeLoadError(error));
      } finally {
        this.loadingNodeIds.delete(parent.id);
        this.inFlightChildLoads.delete(parent.id);
        this.requestRender();
      }
    })();
    this.inFlightChildLoads.set(parent.id, pending);
    return pending;
  }

  private toRenderNodes(nodes: VocabTreeApiNode[]): CheckboxTreeRenderNode[] {
    const seen = new Set<string>();
    const normalized: CheckboxTreeRenderNode[] = [];
    for (const node of nodes) {
      const renderNode = this.toRenderNode(node);
      if (!renderNode || seen.has(renderNode.id)) {
        continue;
      }
      seen.add(renderNode.id);
      normalized.push(renderNode);
    }
    return normalized;
  }

  private normalizeNodes(nodes: CheckboxTreeNode[], seen = new Set<string>()): CheckboxTreeRenderNode[] {
    const normalized: CheckboxTreeRenderNode[] = [];
    for (const node of nodes ?? []) {
      const id = String(node.id ?? '').trim();
      if (!id || seen.has(id)) {
        continue;
      }
      seen.add(id);
      const renderNode = this.toRenderNode(node);
      if (!renderNode) {
        continue;
      }
      renderNode.hasChildren = Boolean(node.hasChildren || (node.children?.length ?? 0) > 0);
      renderNode.children = this.normalizeNodes(node.children ?? [], seen);
      normalized.push(renderNode);
    }
    return normalized;
  }

  private toRenderNode(node: VocabTreeApiNode | CheckboxTreeNode): CheckboxTreeRenderNode | null {
    const id = String(node.id ?? '').trim();
    if (!id) {
      return null;
    }
    const renderNode: CheckboxTreeRenderNode = {
      id,
      label: String(node.label ?? ''),
      displayLabel: '',
      value: String(node.value ?? ''),
      notation: String(node.notation ?? node.value ?? ''),
      parent: String(node.parent ?? '').trim() || null,
      hasChildren: Boolean(node.hasChildren),
      disabled: node.disabled === true,
      children: [],
    };
    renderNode.displayLabel = this.renderDisplayLabel(renderNode);
    return renderNode;
  }

  private async prepareLabelTemplate(): Promise<void> {
    if (!this.labelTemplate) {
      return;
    }
    try {
      await this.handlebarsTemplateService.prepareTemplates(this.labelTemplate);
      this.compiledItems = await this.getFormComponent.getRecordCompiledItems();
    } catch (error) {
      this.loggerService.warn(`${this.logName}: Unable to load compiled label template, using node labels.`, error);
      this.compiledItems = undefined;
    }
  }

  private applyDisplayLabels(nodes: CheckboxTreeRenderNode[]): void {
    for (const node of nodes) {
      node.displayLabel = this.renderDisplayLabel(node);
      if ((node.children?.length ?? 0) > 0) {
        this.applyDisplayLabels(node.children ?? []);
      }
    }
  }

  private renderDisplayLabel(node: CheckboxTreeRenderNode): string {
    if (!this.labelTemplate || !this.compiledItems || this.labelTemplatePath.length === 0) {
      return node.label;
    }
    const notation = this.getNotation(node);
    try {
      const context = {
        node,
        id: node.id,
        label: node.label,
        value: node.value,
        notation,
        identifier: notation,
      };
      const extra = { libraries: { handlebars: handlebarsTemplate } };
      const rendered = this.compiledItems.evaluate(this.labelTemplatePath, context, extra);
      const output = String(rendered ?? '').trim();
      return output || node.label;
    } catch (error) {
      this.loggerService.warn(
        `${this.logName}: Failed to evaluate checkbox tree label template for node '${node.id}'.`,
        error
      );
      return node.label;
    }
  }

  private rebuildIndexes(nodes: CheckboxTreeRenderNode[], parentId: string | null): void {
    if (parentId === null) {
      this.nodeById.clear();
      this.parentById.clear();
    }
    for (const node of nodes) {
      if (!node.id) {
        continue;
      }
      this.nodeById.set(node.id, node);
      this.parentById.set(node.id, parentId);
      if ((node.children?.length ?? 0) > 0) {
        this.rebuildIndexes(node.children ?? [], node.id);
      }
    }
  }

  private getVisibleNodes(): CheckboxTreeRenderNode[] {
    const result: CheckboxTreeRenderNode[] = [];
    const walk = (nodes: CheckboxTreeRenderNode[]) => {
      for (const node of nodes) {
        result.push(node);
        if (this.expandedNodeIds.has(node.id) && (node.children?.length ?? 0) > 0) {
          walk(node.children ?? []);
        }
      }
    };
    walk(this.rootNodes);
    return result;
  }

  private getNodeLevel(nodeId: string): number {
    let level = 1;
    let cursor = this.parentById.get(nodeId) ?? null;
    while (cursor) {
      level += 1;
      cursor = this.parentById.get(cursor) ?? null;
    }
    return level;
  }

  private getNotation(node: CheckboxTreeRenderNode): string {
    return checkboxTreeStoredCode(node);
  }

  private nodeMatchesNotation(node: CheckboxTreeRenderNode, notation: string): boolean {
    const candidate = String(notation ?? '').trim();
    if (!candidate) {
      return false;
    }

    return this.getNodeSelectionKeys(node).includes(candidate);
  }

  private getNodeSelectionKeys(node: CheckboxTreeRenderNode): string[] {
    return checkboxTreeSelectionKeys(node.notation, node.value, this.getNotation(node));
  }

  private rebuildSelectedNotationIndex(): void {
    this.selectedNotationIndex.clear();
    for (const notation of this.selectedByNotation.keys()) {
      for (const key of checkboxTreeSelectionKeys(notation)) this.selectedNotationIndex.add(key);
    }
  }

  private hasSelectedDescendant(node: CheckboxTreeRenderNode): boolean {
    const children = node.children ?? [];
    for (const child of children) {
      if (this.isSelected(child) || this.hasSelectedDescendant(child)) {
        return true;
      }
    }
    return false;
  }

  private async expandToSelectedNodes(): Promise<void> {
    if (this.selectedByNotation.size === 0) {
      return;
    }

    if (this.inlineVocab || !this.vocabRef) {
      const expandAncestors = (nodes: CheckboxTreeRenderNode[]): boolean => {
        let treeHasSelected = false;
        for (const node of nodes) {
          const childHasSelected = expandAncestors(node.children ?? []);
          const nodeIsSelected = this.isSelected(node);
          if (childHasSelected || nodeIsSelected) {
            this.expandedNodeIds.add(node.id);
            treeHasSelected = true;
          }
        }
        return treeHasSelected;
      };
      expandAncestors(this.rootNodes);
    } else {
      const notations = Array.from(this.selectedByNotation.keys());
      const canHydrateFromLoadedChildren = Array.from(this.selectedByNotation.values()).every(
        selected => Array.isArray(selected.genealogy) && selected.genealogy.length > 0
      );
      if (canHydrateFromLoadedChildren) {
        await this.expandToSelectedNodesLegacy();
        this.rootError = null;
        return;
      }
      try {
        const response = await this.vocabTreeService.expandPath(this.vocabRef, notations);
        const chains = Object.values(response.data ?? {});
        for (const chain of chains) {
          this.attachExpandedPath(chain);
        }
        this.rootError = null;
        this.applyDisplayLabels(this.rootNodes);
        this.rebuildIndexes(this.rootNodes, null);
      } catch (error) {
        if (this.isNotFoundError(error)) {
          await this.expandToSelectedNodesLegacy();
          this.rootError = null;
          return;
        }
        this.rootError = this.describeLoadError(error);
      }
    }
  }

  private async expandToSelectedNodesLegacy(): Promise<void> {
    // Each genealogy is sequential (the next parentId depends on the previous response),
    // but the chains for different selections are independent and can run in parallel.
    // The vocab service dedupes concurrent identical (vocabRef, parentId) requests, so
    // selections that share ancestors only trigger one network call per shared parent.
    const expansions = Array.from(this.selectedByNotation.values()).map(async selected => {
      const genealogy = selected.genealogy ?? [];
      let currentNodes = this.rootNodes;

      for (const notation of genealogy) {
        const node = currentNodes.find(n => this.nodeMatchesNotation(n, notation));
        if (!node) {
          break;
        }

        this.expandedNodeIds.add(node.id);
        if (node.hasChildren && (node.children?.length ?? 0) === 0 && !this.loadedNodeIds.has(node.id)) {
          await this.loadChildren(node);
        }
        currentNodes = node.children ?? [];
      }
    });
    await Promise.all(expansions);
  }

  private attachExpandedPath(chain: VocabTreeApiNode[]): void {
    if (!Array.isArray(chain) || chain.length === 0) {
      return;
    }

    const rootNode = this.attachExpandedSubtree(chain[0]);
    if (!rootNode) {
      return;
    }

    const rootIndex = this.rootNodes.findIndex(root => root.id === rootNode.id);
    if (rootIndex === -1) {
      this.rootNodes.push(rootNode);
    } else {
      this.rootNodes[rootIndex] = this.mergeRenderNodes(this.rootNodes[rootIndex], rootNode);
    }

    for (let index = 0; index < chain.length - 1; index += 1) {
      const nodeId = String(chain[index]?.id ?? '').trim();
      if (nodeId) {
        this.expandedNodeIds.add(nodeId);
      }
    }
    this.pathHydratedNodeIds.add(rootNode.id);
    if ((rootNode.children?.length ?? 0) > 0) {
      this.loadedNodeIds.add(rootNode.id);
    }
  }

  private attachExpandedSubtree(node: VocabTreeApiNode, seen = new Set<string>()): CheckboxTreeRenderNode | null {
    const renderNode = this.toRenderNode(node);
    if (!renderNode) {
      return null;
    }

    if (seen.has(renderNode.id)) {
      return this.nodeById.get(renderNode.id) ?? renderNode;
    }
    seen.add(renderNode.id);

    const existing = this.nodeById.get(renderNode.id);
    const currentNode = existing ?? renderNode;
    if (existing) {
      existing.label = renderNode.label;
      existing.value = renderNode.value;
      existing.notation = renderNode.notation;
      existing.parent = renderNode.parent;
      existing.hasChildren = Boolean(existing.hasChildren || renderNode.hasChildren);
      existing.disabled = renderNode.disabled;
      existing.displayLabel = this.renderDisplayLabel(existing);
    } else {
      this.nodeById.set(currentNode.id, currentNode);
    }

    const childNodes: CheckboxTreeRenderNode[] = [];
    for (const child of node.children ?? []) {
      const attachedChild = this.attachExpandedSubtree(child, seen);
      if (attachedChild) {
        childNodes.push(attachedChild);
      }
    }

    if (childNodes.length > 0) {
      currentNode.children = this.mergeChildNodes(currentNode.children ?? [], childNodes);
      currentNode.hasChildren = true;
      this.loadedNodeIds.add(currentNode.id);
      this.pathHydratedNodeIds.add(currentNode.id);
    }

    currentNode.displayLabel = this.renderDisplayLabel(currentNode);
    return currentNode;
  }

  private mergeChildNodes(
    existingChildren: CheckboxTreeRenderNode[],
    incomingChildren: CheckboxTreeRenderNode[]
  ): CheckboxTreeRenderNode[] {
    const merged = [...existingChildren];
    for (const incoming of incomingChildren) {
      const incomingId = String(incoming.id ?? '').trim();
      if (!incomingId) {
        continue;
      }
      const existing = merged.find(child => child.id === incomingId);
      if (existing) {
        this.mergeRenderNodes(existing, incoming);
      } else {
        merged.push(incoming);
      }
    }
    return merged;
  }

  private mergeRenderNodes(target: CheckboxTreeRenderNode, source: CheckboxTreeRenderNode): CheckboxTreeRenderNode {
    target.label = source.label;
    target.value = source.value;
    target.notation = source.notation;
    target.parent = source.parent;
    target.hasChildren = Boolean(target.hasChildren || source.hasChildren || (source.children?.length ?? 0) > 0);
    target.disabled = source.disabled;
    target.displayLabel = this.renderDisplayLabel(target);
    target.children = this.mergeChildNodes(target.children ?? [], source.children ?? []);
    if ((target.children?.length ?? 0) > 0) {
      this.loadedNodeIds.add(target.id);
      this.pathHydratedNodeIds.add(target.id);
    }
    return target;
  }

  private getGenealogy(node: CheckboxTreeRenderNode): string[] {
    const genealogy: string[] = [];
    let cursor = this.parentById.get(node.id) ?? null;
    while (cursor) {
      const ancestor = this.nodeById.get(cursor);
      const notation = ancestor ? this.getNotation(ancestor) : '';
      if (notation) {
        genealogy.unshift(notation);
      }
      cursor = this.parentById.get(cursor) ?? null;
    }
    return genealogy;
  }

  private syncSelectionFromModel(): void {
    this.selectedByNotation.clear();
    const values = Array.isArray(this.formControl?.value) ? this.formControl.value : [];
    for (const selected of values) {
      const notation = String((selected as CheckboxTreeSelectedItem)?.notation ?? '').trim();
      if (!notation) {
        continue;
      }
      const label = String((selected as CheckboxTreeSelectedItem)?.label ?? '');
      const name = String(
        (selected as CheckboxTreeSelectedItem)?.name ?? (label ? `${notation} - ${label}` : notation)
      );
      const genealogy = Array.isArray((selected as CheckboxTreeSelectedItem)?.genealogy)
        ? (selected as CheckboxTreeSelectedItem).genealogy?.map((item: string) => String(item))
        : undefined;
      this.selectedByNotation.set(notation, { notation, label, name, genealogy });
    }
    this.rebuildSelectedNotationIndex();
    this.selectedItem.set(values.length > 0 ? (values[values.length - 1] as CheckboxTreeSelectedItem) : null);
  }

  private syncModelFromSelection(): void {
    const value = Array.from(this.selectedByNotation.values());
    this.model?.setValue(value);
    this.formControl.markAsDirty();
    this.formControl.markAsTouched();
  }

  private bindModelValueSync(): void {
    if (this.modelSubscriptionInitialised || !this.formControl) {
      return;
    }
    this.modelSubscriptionInitialised = true;
    this.formControl.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.syncSelectionFromModel());
  }

  // Invoked by the framework after expression-driven model.value updates so the
  // write can await the display sync; concurrent calls share one queued sync.
  public async syncDisplayFromModel(): Promise<void> {
    if (this.displaySyncInFlight) {
      this.displaySyncQueued = true;
      return this.displaySyncInFlight;
    }
    this.displaySyncInFlight = this.runDisplaySyncFromModel();
    return this.displaySyncInFlight;
  }

  private async runDisplaySyncFromModel(): Promise<void> {
    try {
      do {
        this.displaySyncQueued = false;
        this.syncSelectionFromModel();
        await this.expandToSelectedNodes();
      } while (this.displaySyncQueued);
    } finally {
      this.displaySyncInFlight = undefined;
      this.requestRender();
    }
  }

  private describeLoadError(error: unknown): string {
    return (error as Error)?.message || 'Unable to load vocabulary tree.';
  }

  private isNotFoundError(error: unknown): boolean {
    const candidate = error as { status?: number; response?: { status?: number } } | null;
    return candidate?.status === 404 || candidate?.response?.status === 404;
  }
}
