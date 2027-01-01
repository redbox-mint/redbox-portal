import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { ruleValueKind, type RuleAnswer } from '@researchdatabox/sails-ng-common';
import { firstValueFrom } from 'rxjs';
import { FormConfigApiService } from './form-config-api.service';
import type { ChoiceOption, Definition } from './form-config-draft';
import type { FormConfigEditorComponent } from './form-config-editor.component';

type ChoiceEditor = Pick<FormConfigEditorComponent, 'catalog' | 'choiceOptions' | 'choiceLabel' | 'choiceStoredCode'>;

interface AnswerChoice {
  label: string;
  code: RuleAnswer;
  disabled?: boolean;
}

interface ChoiceEntry extends ChoiceOption {
  historical?: boolean;
  identifier?: string;
}

@Injectable()
export class FormConfigRuleChoices {
  private readonly api = inject(FormConfigApiService);
  private readonly http = inject(HttpClient);
  private readonly vocabulary = new Map<string, ChoiceEntry[] | 'loading' | 'unavailable'>();
  private readonly updated = signal(0);

  private async loadVocabulary(reference: string, editor: ChoiceEditor): Promise<void> {
    this.vocabulary.set(reference, 'loading');
    let entries: ChoiceEntry[] | 'unavailable' = 'unavailable';
    try {
      await this.api.waitForInit();
      const id = editor.catalog?.vocabularies.find(item => [item.id, item.slug].includes(reference))?.id ?? reference;
      const response = await firstValueFrom(
        this.http.get<{ data: { entries: ChoiceEntry[] } }>(
          this.api.brandingAndPortalUrl + '/api/vocabulary/' + encodeURIComponent(id),
          { headers: new HttpHeaders({ 'X-ReDBox-Api-Version': '2.0' }) }
        )
      );
      entries = response.data.entries;
    } catch {
      // The builder can still accept a literal stored code.
    }
    this.vocabulary.set(reference, entries);
    this.updated.update(count => count + 1);
  }

  vocabularyChoices(
    definition: Definition,
    editor: ChoiceEditor
  ): ChoiceEntry[] | 'loading' | 'unavailable' | undefined {
    const reference = definition.component.config?.vocabRef;
    if (!reference) return;
    this.updated();
    if (!this.vocabulary.has(reference)) void this.loadVocabulary(reference, editor);
    return this.vocabulary.get(reference);
  }

  choices(definition: Definition | undefined, editor: ChoiceEditor, answer?: RuleAnswer): AnswerChoice[] {
    if (!definition) return [];
    if (ruleValueKind(definition) === 'boolean')
      return [
        { label: 'Yes', code: true },
        { label: 'No', code: false },
      ];
    if (
      !['CheckboxInputComponent', 'CheckboxTreeComponent', 'DropdownInputComponent', 'RadioInputComponent'].includes(
        definition.component.class
      )
    )
      return [];
    const reference = definition.component.config?.vocabRef;
    const choices = reference ? this.vocabularyChoices(definition, editor) : editor.choiceOptions(definition);
    if (!Array.isArray(choices)) return [];
    const tree = definition.component.class === 'CheckboxTreeComponent';
    const maxDepth = Number(definition.component.config?.['maxDepth']) || Infinity;
    const leafOnly = definition.component.config?.['leafOnly'] !== false;
    const result: AnswerChoice[] = [];
    const collect = (options: ChoiceEntry[], parents: string[], disabled = false): void => {
      for (const option of options) {
        const label = editor.choiceLabel(option, String(option.value ?? ''));
        const inactive = disabled || option.disabled === true || option.historical === true;
        const code =
          tree && reference
            ? option.identifier?.trim() || option.notation || option.value.trim()
            : editor.choiceStoredCode(option, definition);
        const children = option.children ?? [];
        const folders = parents.length + 1 < maxDepth && children.length;
        if (typeof code === 'string' && (!tree || !leafOnly || !folders || code === answer)) {
          result.push({
            label: [...parents, label].join(' / ') + (inactive ? ' (disabled or retired)' : ''),
            code,
            disabled: inactive,
          });
        }
        if (folders) collect(children, [...parents, label], inactive);
      }
    };
    collect(choices, []);
    if (answer !== undefined && !result.some(choice => choice.code === answer))
      result.push({ label: String(answer) + ' (previously authored)', code: answer });
    return result.filter((choice, index) => result.findIndex(other => other.code === choice.code) === index);
  }
}
