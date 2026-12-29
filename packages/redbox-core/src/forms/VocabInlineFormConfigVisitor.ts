import {
  AccordionFieldComponentDefinitionOutline,
  AccordionFormComponentDefinitionOutline,
  AccordionPanelFieldComponentDefinitionOutline,
  AccordionPanelFormComponentDefinitionOutline,
  CheckboxInputFormComponentDefinitionOutline,
  CheckboxOption,
  CheckboxTreeFormComponentDefinitionOutline,
  CheckboxTreeNode,
  CheckboxWithDetailsFormComponentDefinitionOutline,
  checkCheckboxWithDetailsOptions,
  DropdownInputFormComponentDefinitionOutline,
  DropdownOption,
  FormComponentDefinitionOutline,
  FormConfigOutline,
  FormConfigVisitor,
  GroupFieldComponentDefinitionOutline,
  GroupFormComponentDefinitionOutline,
  type EditorDiagnostic,
  HistoricalVocabMode,
  ILogger,
  QuestionTreeFieldComponentDefinitionOutline,
  QuestionTreeFormComponentDefinitionOutline,
  RadioInputFormComponentDefinitionOutline,
  RadioOption,
  RepeatableFieldComponentDefinitionOutline,
  RepeatableFormComponentDefinitionOutline,
  TabContentFieldComponentDefinitionOutline,
  TabContentFormComponentDefinitionOutline,
  TabFieldComponentDefinitionOutline,
  TabFormComponentDefinitionOutline,
  TypeaheadInputFormComponentDefinitionOutline,
  hasAvailableOption,
  hasAvailableTreeOption,
  checkboxTreeStoredCode,
} from '@researchdatabox/sails-ng-common';
import type { EntryRow as VocabularyEntryAttributes } from '../persistence/vocabulary/VocabularyRepositories';

import { graphqlDiagnostic } from '../services/named-query/owned-validation';
import type { ReadCaller } from '../record-graphql/read-record';

export interface InlineVocabularyInput {
  defaultPortal?(): string;
  inspectNamedQueryLookup?(
    queryId: string,
    branding: string,
    portal: string,
    config: NonNullable<TypeaheadInputFormComponentDefinitionOutline['component']['config']>,
    caller?: ReadCaller
  ): Promise<EditorDiagnostic[]>;
  getEntries(
    brand: string,
    name: string,
    options?: { limit?: number; offset?: number; includeHistoricalValues?: boolean }
  ): Promise<{
    entries: VocabularyEntryAttributes[];
    meta: { total: number };
  } | null>;
  defaultBrand(): string;
}

type InlineCheckboxTreeNode = CheckboxTreeNode & { disabled?: boolean };

type ComponentConfigWithInlineVocab = {
  options?: DropdownOption[] | RadioOption[] | CheckboxOption[];
  treeData?: CheckboxTreeNode[];
  vocabRef?: string;
  inlineVocab?: boolean;
  historicalVocabMode?: HistoricalVocabMode;
};

type ResolveVocabsOptions = {
  includeHistoricalValues?: boolean;
  lookupCaller?: ReadCaller;
  portal?: string;
  /** Config-tooling pass: inspect lookups without fetching inline vocabulary entries. */
  validateLookupsOnly?: boolean;
  /** View, contract compilation and validated writes also resolve editor-loaded choices. */
  resolveDeferredCheckboxDetails?: boolean;
  checkboxDetailsOnly?: boolean;
  /** Limit checkbox resolution to the requested vocabulary references. */
  checkboxVocabFilter?: (vocabRef: string) => boolean;
  /** Leave failed checkbox reads to normal validation or to stored-answer presentation. */
  checkboxLookupFallback?: {
    onMissingVocabulary?: (field: string) => void;
    onReadFailure?: (field: string) => void;
  };
  resolveReferences?: 'flat' | 'all';
};

class VocabularyEntriesReadError extends Error {}
class VocabularyNotFoundError extends Error {}

export function checkboxPresentationLookupFallback(logger: ILogger): ResolveVocabsOptions['checkboxLookupFallback'] {
  return {
    onMissingVocabulary: field =>
      logger.warn(`The checkbox vocabulary for '${field}' is missing. Showing stored answers for this record.`),
  };
}

export class VocabInlineFormConfigVisitor extends FormConfigVisitor {
  protected override logName = 'VocabInlineFormConfigVisitor';
  private lookupCaller?: ReadCaller;
  private branding = '';
  private portal = '';
  private validateLookupsOnly = false;
  private includeHistoricalValues = false;
  private resolveDeferredCheckboxDetails = false;
  private checkboxDetailsOnly = false;
  private checkboxVocabFilter?: ResolveVocabsOptions['checkboxVocabFilter'];
  private checkboxLookupFallback?: ResolveVocabsOptions['checkboxLookupFallback'];
  private resolveReferences?: ResolveVocabsOptions['resolveReferences'];
  private pendingResolutions: Promise<void>[] = [];

  constructor(
    logger: ILogger,
    private readonly input: InlineVocabularyInput
  ) {
    super(logger);
  }

  public async resolveVocabs(
    form: FormConfigOutline,
    brandingOverride?: string,
    options?: ResolveVocabsOptions
  ): Promise<void> {
    const branding = this.resolveBranding(brandingOverride);
    if (!branding && !options?.validateLookupsOnly) return;

    this.branding = branding;
    this.lookupCaller = options?.lookupCaller;
    this.portal = this.lookupCaller?.portal ?? options?.portal ?? this.input.defaultPortal?.() ?? '';
    this.validateLookupsOnly = options?.validateLookupsOnly === true;
    this.includeHistoricalValues = options?.includeHistoricalValues === true;
    this.resolveDeferredCheckboxDetails = options?.resolveDeferredCheckboxDetails === true;
    this.checkboxDetailsOnly = options?.checkboxDetailsOnly === true;
    this.checkboxVocabFilter = options?.checkboxVocabFilter;
    this.checkboxLookupFallback = options?.checkboxLookupFallback;
    this.resolveReferences = options?.resolveReferences;
    this.pendingResolutions = [];
    await form.accept(this);
    await Promise.all(this.pendingResolutions);
  }

  protected override async notImplemented(): Promise<void> {
    // No-op for components that are irrelevant to inline vocab resolution.
  }

  override async visitFormConfig(item: FormConfigOutline): Promise<void> {
    for (const component of item.componentDefinitions) {
      await component.accept(this);
    }
  }

  override async visitTypeaheadInputFormComponentDefinition(
    item: TypeaheadInputFormComponentDefinitionOutline
  ): Promise<void> {
    const config = item.component.config;
    if (this.checkboxDetailsOnly || config?.sourceType !== 'namedQuery') return;
    // This includes JSON-authored and reusable/migrated forms after construction.
    // Author-provided diagnostics are never trusted or copied.
    try {
      if (!this.input.inspectNamedQueryLookup) throw new Error('Named query inspection is unavailable.');
      const diagnostics = await this.input.inspectNamedQueryLookup(
        String(config.queryId ?? '').trim(),
        this.branding,
        this.portal,
        config,
        this.lookupCaller
      );
      if (!diagnostics) throw new Error('Named query inspection returned no diagnostics list.');
      config.lookupDiagnostics = diagnostics;
    } catch {
      config.lookupDiagnostics = [
        graphqlDiagnostic(
          'LOOKUP_CONFIG_UNAVAILABLE',
          'queryId',
          'The named query lookup configuration could not be inspected.',
          true
        ),
      ];
    }
    if (this.validateLookupsOnly) {
      const incompatible = config.lookupDiagnostics.filter(item => item.code !== 'LOOKUP_CONFIG_UNAVAILABLE');
      if (incompatible.length) {
        throw new Error(`Invalid named query lookup configuration: ${incompatible.map(item => item.code).join(', ')}`);
      }
      if (config.lookupDiagnostics.length) {
        this.logger.warn('Named-query lookup compatibility is unverified: LOOKUP_CONFIG_UNAVAILABLE.');
      }
    }
  }

  override async visitDropdownInputFormComponentDefinition(
    item: DropdownInputFormComponentDefinitionOutline
  ): Promise<void> {
    await this.enqueueIfInlineVocab(item, item.component?.config, false);
  }

  override async visitRadioInputFormComponentDefinition(item: RadioInputFormComponentDefinitionOutline): Promise<void> {
    await this.enqueueIfInlineVocab(item, item.component?.config, false);
  }

  override async visitCheckboxInputFormComponentDefinition(
    item: CheckboxInputFormComponentDefinitionOutline
  ): Promise<void> {
    await this.enqueueIfInlineVocab(item, item.component?.config, false);
  }

  override async visitCheckboxWithDetailsFormComponentDefinition(
    item: CheckboxWithDetailsFormComponentDefinitionOutline
  ): Promise<void> {
    const config = item.component.config;
    if (
      this.validateLookupsOnly ||
      !config?.vocabRef ||
      (!config.inlineVocab && !this.resolveDeferredCheckboxDetails) ||
      this.checkboxVocabFilter?.(config.vocabRef) === false
    )
      return;
    const fallback = this.checkboxLookupFallback;
    const lookup = this.fetchAllEntries(this.branding, config.vocabRef, true, fallback !== undefined, false);
    this.enqueueResolution(
      lookup.then(
        entries => {
          if (!entries) throw new VocabularyNotFoundError(`Missing vocabulary '${config.vocabRef}'`);
          config.options = entries.map(entry => ({
            label: entry.label,
            value: entry.value,
            ...(entry.historical ? { historical: true } : {}),
          }));
          // Keep retired entries available to nested repeatable instances. The editor
          // filters the options against the selected codes in each actual instance.
          const unmatched = checkCheckboxWithDetailsOptions(config);
          if (unmatched.length) {
            this.logger.warn(
              `CheckboxWithDetails '${item.name}': vocabulary '${config.vocabRef}' has no entries for detail mappings ${JSON.stringify(
                unmatched
              )}.`
            );
          }
        },
        error => {
          if (error instanceof VocabularyNotFoundError && fallback?.onMissingVocabulary) {
            fallback.onMissingVocabulary(item.name);
            return;
          }
          if (!fallback || !(error instanceof VocabularyEntriesReadError)) throw error;
          fallback.onReadFailure?.(item.name);
          this.logger.warn(error.message);
          this.logger.debug(error.cause);
        }
      )
    );
  }

  override async visitQuestionTreeFormComponentDefinition(
    item: QuestionTreeFormComponentDefinitionOutline
  ): Promise<void> {
    await item.component.accept(this);
  }

  override async visitQuestionTreeFieldComponentDefinition(
    item: QuestionTreeFieldComponentDefinitionOutline
  ): Promise<void> {
    const previous = this.checkboxDetailsOnly;
    this.checkboxDetailsOnly = true;
    try {
      for (const def of item.config?.componentDefinitions ?? []) await def.accept(this);
    } finally {
      this.checkboxDetailsOnly = previous;
    }
  }

  override async visitCheckboxTreeFormComponentDefinition(
    item: CheckboxTreeFormComponentDefinitionOutline
  ): Promise<void> {
    await this.enqueueIfInlineVocab(item, item.component?.config, true);
  }

  override async visitGroupFormComponentDefinition(item: GroupFormComponentDefinitionOutline): Promise<void> {
    await item.component.accept(this);
  }

  override async visitGroupFieldComponentDefinition(item: GroupFieldComponentDefinitionOutline): Promise<void> {
    for (const def of item.config?.componentDefinitions ?? []) {
      await def.accept(this);
    }
  }

  override async visitTabFormComponentDefinition(item: TabFormComponentDefinitionOutline): Promise<void> {
    await item.component.accept(this);
  }

  override async visitTabFieldComponentDefinition(item: TabFieldComponentDefinitionOutline): Promise<void> {
    for (const tab of item.config?.tabs ?? []) {
      await tab.accept(this);
    }
  }

  override async visitAccordionFormComponentDefinition(item: AccordionFormComponentDefinitionOutline): Promise<void> {
    await item.component.accept(this);
  }

  override async visitAccordionFieldComponentDefinition(item: AccordionFieldComponentDefinitionOutline): Promise<void> {
    for (const panel of item.config?.panels ?? []) {
      await panel.accept(this);
    }
  }

  override async visitAccordionPanelFormComponentDefinition(
    item: AccordionPanelFormComponentDefinitionOutline
  ): Promise<void> {
    await item.component.accept(this);
  }

  override async visitAccordionPanelFieldComponentDefinition(
    item: AccordionPanelFieldComponentDefinitionOutline
  ): Promise<void> {
    for (const def of item.config?.componentDefinitions ?? []) {
      await def.accept(this);
    }
  }

  override async visitTabContentFormComponentDefinition(item: TabContentFormComponentDefinitionOutline): Promise<void> {
    await item.component.accept(this);
  }

  override async visitTabContentFieldComponentDefinition(
    item: TabContentFieldComponentDefinitionOutline
  ): Promise<void> {
    for (const def of item.config?.componentDefinitions ?? []) {
      await def.accept(this);
    }
  }

  override async visitRepeatableFormComponentDefinition(item: RepeatableFormComponentDefinitionOutline): Promise<void> {
    await item.component.accept(this);
  }

  override async visitRepeatableFieldComponentDefinition(
    item: RepeatableFieldComponentDefinitionOutline
  ): Promise<void> {
    await item.config?.elementTemplate?.accept(this);
  }

  private async enqueueIfInlineVocab(
    definition: FormComponentDefinitionOutline,
    componentConfig: ComponentConfigWithInlineVocab | undefined,
    treeMode: boolean
  ): Promise<void> {
    const resolveReference = this.resolveReferences === 'all' || (this.resolveReferences === 'flat' && !treeMode);
    if (
      this.checkboxDetailsOnly ||
      this.validateLookupsOnly ||
      !componentConfig?.vocabRef ||
      (!componentConfig.inlineVocab && !resolveReference)
    ) {
      return;
    }

    this.enqueueResolution(this.resolveInlineVocab(definition, componentConfig, treeMode));
  }

  private enqueueResolution(resolution: Promise<void>): void {
    // Traversal can await another field before Promise.all observes this result.
    void resolution.catch(() => undefined);
    this.pendingResolutions.push(resolution);
  }

  private async resolveInlineVocab(
    definition: FormComponentDefinitionOutline,
    componentConfig: ComponentConfigWithInlineVocab,
    treeMode: boolean
  ): Promise<void> {
    try {
      const entries = await this.fetchAllEntries(this.branding, String(componentConfig.vocabRef ?? ''));
      if (!entries) return;
      const filteredEntries = await this.filterHistoricalEntries(entries, definition, componentConfig, treeMode);
      if (treeMode) {
        componentConfig.treeData = this.buildTreeData(filteredEntries, componentConfig);
        return;
      }
      componentConfig.options = filteredEntries.map(entry => ({
        label: String(entry?.label ?? ''),
        value: String(entry?.value ?? ''),
        disabled: this.shouldDisableHistoricalEntry(entry, componentConfig) ? true : undefined,
      }));
    } catch (error) {
      this.logger.warn(
        `Failed to resolve inline vocab '${componentConfig.vocabRef}' for component '${definition?.name ?? ''}'`
      );
      throw error;
    }
  }

  async choiceAvailability(
    brand: string,
    reference: string,
    configs: readonly {
      tree: boolean;
      leafOnly: boolean;
      maxDepth: number;
    }[]
  ): Promise<Array<boolean | undefined>> {
    const entries = (await this.fetchAllEntries(brand, reference, false, false, true))?.filter(
      entry => !this.isHistorical(entry)
    );
    const tree = entries && configs.some(config => config.tree) ? this.buildTreeData(entries, {}) : [];
    return configs.map(config =>
      entries === undefined
        ? undefined
        : config.tree
          ? hasAvailableTreeOption(tree, config.leafOnly, config.maxDepth)
          : hasAvailableOption(entries)
    );
  }

  async ruleChoiceAvailability(
    brand: string,
    reference: string,
    checks: readonly {
      code: string;
      tree: boolean;
      leafOnly: boolean;
      maxDepth: number;
    }[]
  ): Promise<Array<{ available: boolean; label?: string } | undefined>> {
    const entries = await this.fetchAllEntries(brand, reference, true, false, true);
    const active = entries?.filter(entry => !this.isHistorical(entry));
    const tree = active && checks.some(check => check.tree) ? this.buildTreeData(active, {}) : [];
    return checks.map(({ code, tree: useTree, leafOnly, maxDepth }) => {
      if (!active) return undefined;
      const contains = (nodes: CheckboxTreeNode[], depth: number): boolean =>
        nodes.some(
          node =>
            (!node.disabled && (!leafOnly || !node.children?.length) && checkboxTreeStoredCode(node) === code) ||
            ((!maxDepth || depth < maxDepth) && contains(node.children ?? [], depth + 1))
        );
      const available = useTree ? contains(tree, 1) : active.some(entry => entry.value === code);
      const label = entries?.find(entry => entry.value === code)?.label;
      return { available, label: label == null ? undefined : String(label) };
    });
  }

  private async fetchAllEntries(
    branding: string,
    vocabRef: string,
    includeHistoricalValues = this.includeHistoricalValues,
    identifyReadFailures = false,
    allowMissing = this.resolveReferences !== undefined
  ): Promise<VocabularyEntryAttributes[] | undefined> {
    const allEntries: VocabularyEntryAttributes[] = [];
    const limit = 1000;
    let offset = 0;
    let total: number | null = null;
    const getEntries = this.input.getEntries.bind(this.input);

    while (total === null || allEntries.length < total) {
      let response: Awaited<ReturnType<InlineVocabularyInput['getEntries']>>;
      try {
        response = await getEntries(branding, vocabRef, { limit, offset, includeHistoricalValues });
      } catch (cause) {
        if (!identifyReadFailures) throw cause;
        throw new VocabularyEntriesReadError(`Could not read vocabulary '${vocabRef}' for branding '${branding}'.`, {
          cause,
        });
      }
      if (response === null) {
        if (allowMissing) return undefined;
        throw new VocabularyNotFoundError(`Inline vocabulary '${vocabRef}' was not found for branding '${branding}'`);
      }
      const pageEntries = response.entries ?? [];
      allEntries.push(...pageEntries);

      const responseTotal = Number(response?.meta?.total);
      if (Number.isFinite(responseTotal) && responseTotal >= 0) {
        total = responseTotal;
      } else if (total === null) {
        total = pageEntries.length;
      }

      if (pageEntries.length === 0) {
        break;
      }
      offset += pageEntries.length;
    }

    return allEntries;
  }

  private async filterHistoricalEntries(
    entries: VocabularyEntryAttributes[],
    definition: FormComponentDefinitionOutline,
    componentConfig: ComponentConfigWithInlineVocab,
    treeMode: boolean
  ): Promise<VocabularyEntryAttributes[]> {
    const selectedValues = treeMode
      ? await this.selectedTreeValuesFromModelValue(definition?.model?.config?.value)
      : await this.selectedValuesFromModelValue(definition?.model?.config?.value);

    return entries.filter(entry => {
      if (!this.isHistorical(entry)) {
        return true;
      }
      if (!this.includeHistoricalValues) {
        return false;
      }
      if (this.shouldDisableHistoricalEntry(entry, componentConfig)) {
        return true;
      }
      return this.entryMatchesSelectedValue(entry, selectedValues, treeMode);
    });
  }

  private shouldDisableHistoricalEntry(
    entry: VocabularyEntryAttributes,
    componentConfig: ComponentConfigWithInlineVocab
  ): boolean {
    return (
      this.includeHistoricalValues && componentConfig.historicalVocabMode === 'disable' && this.isHistorical(entry)
    );
  }

  private isHistorical(entry: VocabularyEntryAttributes): boolean {
    return entry?.historical === true;
  }

  private entryMatchesSelectedValue(
    entry: VocabularyEntryAttributes,
    selectedValues: Set<string>,
    treeMode: boolean
  ): boolean {
    if (selectedValues.size === 0) {
      return false;
    }
    if (treeMode) {
      return selectedValues.has(this.entryTreeNotation(entry)) || selectedValues.has(this.entryValue(entry));
    }
    return selectedValues.has(this.entryValue(entry));
  }

  private entryValue(entry: VocabularyEntryAttributes): string {
    return String(entry?.value ?? '');
  }

  private entryTreeNotation(entry: VocabularyEntryAttributes): string {
    return String(entry?.identifier ?? '').trim() || String(entry?.value ?? '').trim();
  }

  private async selectedValuesFromModelValue(value: unknown): Promise<Set<string>> {
    const values = new Set<string>();
    if (value === null || value === undefined) {
      return values;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        await this.addSelectedValue(values, item);
      }
      return values;
    }
    await this.addSelectedValue(values, value);
    return values;
  }

  private async selectedTreeValuesFromModelValue(value: unknown): Promise<Set<string>> {
    const values = new Set<string>();
    if (value === null || value === undefined) {
      return values;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        await this.addSelectedTreeValue(values, item);
      }
      return values;
    }
    await this.addSelectedTreeValue(values, value);
    return values;
  }

  private async addSelectedValue(values: Set<string>, item: unknown): Promise<void> {
    if (item === null || item === undefined) {
      return;
    }
    values.add(String(item));
  }

  private async addSelectedTreeValue(values: Set<string>, item: unknown): Promise<void> {
    if (item === null || item === undefined) {
      return;
    }
    if (typeof item === 'object') {
      const selected = item as { notation?: unknown; value?: unknown };
      if (selected.notation !== null && selected.notation !== undefined) {
        values.add(String(selected.notation));
      }
      if (selected.value !== null && selected.value !== undefined) {
        values.add(String(selected.value));
      }
      return;
    }
    values.add(String(item));
  }

  private buildTreeData(
    entries: VocabularyEntryAttributes[],
    componentConfig: ComponentConfigWithInlineVocab
  ): CheckboxTreeNode[] {
    const nodeById = new Map<string, InlineCheckboxTreeNode>();
    const entryIds = new Set<string>();
    const rootNodes: InlineCheckboxTreeNode[] = [];

    for (const entry of entries) {
      const id = String(entry?.id ?? '').trim();
      if (!id) {
        continue;
      }
      entryIds.add(id);
      nodeById.set(id, {
        id,
        label: String(entry?.label ?? ''),
        value: String(entry?.value ?? ''),
        notation: String(entry.identifier ?? '').trim() || String(entry?.value ?? '').trim() || undefined,
        parent: String(entry.parent ?? '').trim() || null,
        children: [],
        hasChildren: false,
        disabled: this.shouldDisableHistoricalEntry(entry, componentConfig) ? true : undefined,
      });
    }

    for (const node of nodeById.values()) {
      const parentId = String(node.parent ?? '').trim();
      if (parentId && entryIds.has(parentId)) {
        const parent = nodeById.get(parentId);
        if (parent) {
          parent.children = parent.children ?? [];
          parent.children.push(node);
          parent.hasChildren = true;
        }
      } else {
        rootNodes.push(node);
      }
    }

    return rootNodes;
  }

  private resolveBranding(brandingOverride?: string): string {
    const normalizedOverride = String(brandingOverride ?? '').trim();
    if (normalizedOverride) {
      return normalizedOverride;
    }
    return String(this.input.defaultBrand()).trim();
  }
}
