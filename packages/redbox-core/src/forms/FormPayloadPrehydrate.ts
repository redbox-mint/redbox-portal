import _ = require('lodash');
import type { BrandingModel } from '../model/storage/BrandingModel.js';
import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { Services as Vocabulary } from '../vocabulary/Vocabulary.js';
export interface FormPrehydrateInput {
  readonly config: {
    readonly form?: { readonly prehydrate?: { readonly enabled?: boolean; readonly maxVocabSelections?: number } };
  };
  readonly log: ILogger;
  readonly vocabulary: Pick<Vocabulary.VocabularyService, 'getChildren' | 'getEntryByNotation' | 'getAncestorChain'>;
}
import {
  CheckboxTreeComponentName,
  type CheckboxTreeFieldComponentConfigOutline,
  type FormConfigOutline,
  type FormPrehydratePayload,
  FormPrehydrateRootKey,
  type FormPrehydrateVocabTreePayload,
  type VocabTreeChildrenResponse,
} from '@researchdatabox/sails-ng-common';

type AnyRecord = Record<string, unknown>;

type CheckboxTreeTarget = {
  vocabRef: string;
  selectedValues: Array<{
    notation: string;
    genealogy?: string[];
  }>;
};

type BuildInput = {
  branding: BrandingModel | string;
  formConfig: FormConfigOutline;
};

type PrehydrateConfig = {
  enabled: boolean;
  maxVocabSelections: number;
};

export namespace Services {
  export class FormPayloadPrehydrateService {
    public constructor(private readonly input: FormPrehydrateInput) {}
    protected get logger(): ILogger {
      return this.input.log;
    }

    public async build({ branding, formConfig }: BuildInput): Promise<FormPrehydratePayload | undefined> {
      const config = this.getPrehydrateConfig();
      if (!config.enabled) {
        return undefined;
      }

      const checkboxTrees = this.extractTargets(formConfig, config);
      if (checkboxTrees.length === 0) {
        return undefined;
      }

      try {
        const vocabTrees = await this.resolveVocabTrees(branding, checkboxTrees);
        return _.isEmpty(vocabTrees) ? undefined : { vocabTrees };
      } catch (_error) {
        this.logger.warn('Failed to build form prehydrate payload');
        return undefined;
      }
    }

    public extractTargets(formConfig: FormConfigOutline, config = this.getPrehydrateConfig()): CheckboxTreeTarget[] {
      const checkboxTrees: CheckboxTreeTarget[] = [];
      const componentDefinitions = Array.isArray(formConfig?.componentDefinitions)
        ? formConfig.componentDefinitions
        : [];
      let remainingVocabSelections = Math.max(0, config.maxVocabSelections);

      const visit = (definition: AnyRecord) => {
        const component = (definition?.component ?? {}) as AnyRecord;
        const componentClass = String(component?.class ?? '').trim();
        const componentConfig = (component?.config ?? {}) as AnyRecord;
        const modelConfig = ((definition?.model ?? {}) as AnyRecord)?.config as AnyRecord | undefined;

        if (componentClass === CheckboxTreeComponentName && remainingVocabSelections > 0) {
          const cfg = componentConfig as CheckboxTreeFieldComponentConfigOutline;
          const vocabRef = String(cfg?.vocabRef ?? '').trim();
          const values = Array.isArray(modelConfig?.value) ? modelConfig.value : [];
          const selectedValues = values
            .map((value): { notation: string; genealogy?: string[] } | null => {
              const notation = String((value as AnyRecord)?.notation ?? '').trim();
              if (!notation) {
                return null;
              }
              const genealogy = Array.isArray((value as AnyRecord)?.genealogy)
                ? ((value as AnyRecord).genealogy as unknown[]).map(item => String(item ?? '').trim()).filter(Boolean)
                : undefined;
              return { notation, genealogy };
            })
            .filter((value): value is { notation: string; genealogy?: string[] } => value !== null)
            .slice(0, remainingVocabSelections);

          remainingVocabSelections -= selectedValues.length;
          if (vocabRef && selectedValues.length > 0) {
            checkboxTrees.push({ vocabRef, selectedValues });
          }
        }

        for (const nestedDefinition of this.getNestedComponentDefinitions(componentConfig)) {
          visit(nestedDefinition);
        }
      };

      for (const definition of componentDefinitions) {
        visit(definition as unknown as AnyRecord);
      }

      return checkboxTrees;
    }

    private getNestedComponentDefinitions(componentConfig: AnyRecord): AnyRecord[] {
      const nestedDefinitions: AnyRecord[] = [];
      if (Array.isArray(componentConfig?.componentDefinitions)) {
        nestedDefinitions.push(...(componentConfig.componentDefinitions as AnyRecord[]));
      }

      const tabs = Array.isArray(componentConfig?.tabs) ? (componentConfig.tabs as AnyRecord[]) : [];
      for (const tab of tabs) {
        const tabDefinitions = ((tab?.component as AnyRecord | undefined)?.config as AnyRecord | undefined)
          ?.componentDefinitions;
        if (Array.isArray(tabDefinitions)) {
          nestedDefinitions.push(...(tabDefinitions as AnyRecord[]));
        }
      }

      return nestedDefinitions;
    }

    public async resolveVocabTrees(
      branding: BrandingModel | string,
      targets: CheckboxTreeTarget[]
    ): Promise<Record<string, FormPrehydrateVocabTreePayload>> {
      const payloadByVocabRef: Record<string, FormPrehydrateVocabTreePayload> = {};

      for (const target of targets) {
        const targetPayload = payloadByVocabRef[target.vocabRef] ?? {
          childrenByParentId: {},
          selectedNotations: [],
        };

        for (const selected of target.selectedValues) {
          try {
            const chain = await this.resolveSelectionChain(branding, target.vocabRef, selected);
            if (chain.length === 0) {
              continue;
            }

            if (!targetPayload.selectedNotations.includes(selected.notation)) {
              targetPayload.selectedNotations.push(selected.notation);
            }

            const parentIdsToFetch: Array<string | null> = [null];
            for (const entry of chain.slice(0, -1)) {
              const entryId = String(entry.id ?? '').trim();
              if (entryId) {
                parentIdsToFetch.push(entryId);
              }
            }

            for (const parentId of parentIdsToFetch) {
              const parentKey = parentId || FormPrehydrateRootKey;
              if (targetPayload.childrenByParentId[parentKey]) {
                continue;
              }
              const response = (await this.input.vocabulary.getChildren(
                this.getBrandingName(branding),
                target.vocabRef,
                parentId ?? undefined
              )) as { entries: VocabTreeChildrenResponse['data']; meta: VocabTreeChildrenResponse['meta'] } | null;
              if (response) {
                targetPayload.childrenByParentId[parentKey] = {
                  data: response.entries,
                  meta: response.meta,
                };
              }
            }
          } catch (_error) {
            this.logger.warn(
              `Failed to prehydrate vocab tree selection '${selected.notation}' for '${target.vocabRef}'`
            );
          }
        }

        if (!_.isEmpty(targetPayload.childrenByParentId) || targetPayload.selectedNotations.length > 0) {
          payloadByVocabRef[target.vocabRef] = targetPayload;
        }
      }

      return payloadByVocabRef;
    }

    private getPrehydrateConfig(): PrehydrateConfig {
      const configured = (this.input.config.form?.prehydrate ?? {}) as {
        enabled?: boolean;
        maxVocabSelections?: number;
      };
      return {
        enabled: configured.enabled ?? true,
        maxVocabSelections: Number.isInteger(configured.maxVocabSelections)
          ? Math.max(0, Number(configured.maxVocabSelections))
          : 50,
      };
    }

    private getBrandingName(branding: BrandingModel | string): string {
      if (typeof branding === 'string') {
        return branding;
      }
      return String(branding?.name ?? branding?.id ?? '');
    }

    private async resolveSelectionChain(
      branding: BrandingModel | string,
      vocabRef: string,
      selected: CheckboxTreeTarget['selectedValues'][number]
    ): Promise<Array<{ id?: string | number; parent?: string | null; vocabulary?: string | number }>> {
      const genealogy = Array.isArray(selected.genealogy) ? selected.genealogy.filter(Boolean) : [];
      if (genealogy.length > 0) {
        const notationChain = [...genealogy, selected.notation];
        const resolvedChain = await Promise.all(
          notationChain.map(notation =>
            this.input.vocabulary.getEntryByNotation(this.getBrandingName(branding), vocabRef, notation)
          )
        );
        return resolvedChain
          .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
          .map(entry => ({
            id: entry.id,
            parent: entry.parent ? String(entry.parent) : null,
            vocabulary: entry.vocabulary ? String(entry.vocabulary) : undefined,
          }));
      }

      return (await this.input.vocabulary.getAncestorChain(
        this.getBrandingName(branding),
        vocabRef,
        selected.notation
      )) as Array<{
        id?: string | number;
        parent?: string | null;
        vocabulary?: string | number;
      }>;
    }
  }
}
