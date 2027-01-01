import { ChangeDetectionStrategy } from '@angular/core';
import { Component, Input, Output, EventEmitter, OnChanges, SimpleChanges } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { I18NextPipe } from '@researchdatabox/portal-ng-common';
import type {
  GenerationAdminConnectionDraft,
  GenerationAdminConnectionHealth,
  GenerationAdminOverview,
} from '@researchdatabox/sails-ng-common';
import { adapterLabels, validateConnection, Issues, slug } from './model-settings';

export interface ProviderDraft {
  id?: string;
  draft: GenerationAdminConnectionDraft;
  savedJson: string;
  keyEdited: boolean;
  health?: GenerationAdminConnectionHealth;
  error?: string;
  testing?: boolean;
  invalidHeaders?: boolean;
  savedHealth?: string;
  savedHealthCheckedAt?: string;
  submitted?: boolean;
  secretConfigured?: boolean;
}
@Component({
  changeDetection: ChangeDetectionStrategy.Default,
  selector: 'ai-provider-card',
  standalone: true,
  imports: [FormsModule, I18NextPipe],
  templateUrl: './provider-card.component.html',
})
export class ProviderCardComponent implements OnChanges {
  @Input({ required: true }) item!: ProviderDraft;
  @Input({ required: true }) overview!: GenerationAdminOverview;
  @Input() cooldown = 0;
  @Input() busy = false;
  @Input() keyConflict = false;
  @Output() changed = new EventEmitter<void>();
  @Output() test = new EventEmitter<void>();
  @Output() nameChange = new EventEmitter<string>();
  @Output() cancel = new EventEmitter<void>();
  readonly adapterLabels = adapterLabels;
  readonly JSON = JSON;
  touched = new Set<string>();
  headers: { name: string; value: string }[] = [];
  ngOnChanges(changes: SimpleChanges): void {
    if (!changes['item']) return;
    this.replacing = false;
    this.touched.clear();
    this.headers = Object.entries(this.item.draft.nonSecretHeaders ?? {}).map(([name, value]) => ({ name, value }));
  }
  get draft(): GenerationAdminConnectionDraft {
    return this.item.draft;
  }
  get issues(): Issues {
    const issues = validateConnection(this.draft, this.overview);
    if (this.keyConflict) issues['key'] = 'ai-models-validation-key-used';
    return issues;
  }
  issue(field: string): string {
    return this.item.submitted || this.touched.has(field) ? this.issues[field] || '' : '';
  }
  touch(field: string): void {
    this.touched.add(field);
  }
  changeName(name: string): void {
    this.draft.name = name;
    if (!this.item.keyEdited) this.draft.key = slug(name);
    this.nameChange.emit(name);
    this.edit();
  }
  get endpoint(): string {
    return this.draft.adapterId === 'openrouter'
      ? 'https://openrouter.ai/api/v1'
      : `https://bedrock-runtime.${this.draft.region || ''}.amazonaws.com`;
  }
  get timeoutSeconds(): number {
    return this.draft.timeoutMs / 1000;
  }
  setTimeoutSeconds(value: number | null): void {
    this.draft.timeoutMs = value === null ? 0 : value * 1000;
    this.edit();
  }
  get health(): string {
    return this.item.savedJson === JSON.stringify(this.draft) ? this.item.savedHealth || 'untested' : 'untested';
  }
  get checkedAt(): string | undefined {
    return this.health !== 'untested' ? this.item.savedHealthCheckedAt : undefined;
  }
  replacing = false;
  /** Real services first; the demo provider is a fallback choice. */
  get adapterChoices(): string[] {
    return [...this.overview.adapters].sort((a, b) => Number(a === 'fake') - Number(b === 'fake'));
  }
  get keyState(): string {
    if (!this.item.secretConfigured) return 'ai-models-key-missing';
    return this.draft.secretRef?.startsWith('env:') ? 'ai-models-key-server' : 'ai-models-key-saved';
  }
  get showKeyInput(): boolean {
    return this.replacing || !this.draft.secretRef;
  }
  replaceKey(): void {
    this.replacing = true;
    this.draft.apiKey = '';
  }
  edit(): void {
    this.item.health = undefined;
    this.item.error = '';
    this.changed.emit();
  }
  adapterChange(adapter: string): void {
    this.draft.adapterId = adapter;
    this.draft.authStrategy =
      adapter === 'openrouter' ? 'bearer' : adapter === 'bedrock' ? 'aws-default-chain' : 'none';
    this.draft.region =
      adapter === 'bedrock'
        ? this.overview.bedrockRegions.includes('ap-southeast-2')
          ? 'ap-southeast-2'
          : this.overview.bedrockRegions[0]
        : undefined;
    delete this.draft.secretRef;
    delete this.draft.apiKey;
    this.edit();
  }
  authChange(): void {
    if (this.draft.authStrategy !== 'bearer') delete this.draft.secretRef;
    delete this.draft.apiKey;
    this.edit();
  }
  updateHeaders(): void {
    this.item.invalidHeaders = this.duplicateHeaders;
    this.draft.nonSecretHeaders = Object.fromEntries(this.headers.map(header => [header.name, header.value]));
    this.edit();
  }
  addHeader(): void {
    this.headers.push({ name: '', value: '' });
    this.updateHeaders();
  }
  removeHeader(index: number): void {
    this.headers.splice(index, 1);
    this.updateHeaders();
  }
  get duplicateHeaders(): boolean {
    return new Set(this.headers.map(h => h.name.toLowerCase())).size !== this.headers.length;
  }
  get invalid(): boolean {
    return this.duplicateHeaders || Object.keys(this.issues).length > 0;
  }
}
