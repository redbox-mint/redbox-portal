import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  ElementRef,
  EventEmitter,
  Input,
  Output,
  afterNextRender,
  inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  formArrangementPath,
  validFormFieldName,
  validatorSharedFields,
  type SharedField,
} from '@researchdatabox/sails-ng-common';
import { FormConfigApiService } from './form-config-api.service';
import {
  lineage,
  nameBase,
  preflight,
  project,
  siblings,
  writeLists,
  type ListChange,
  type Location,
} from './form-config-arrangement';
import type { ArrangementContext } from './form-config-arrangement.types';
import type { Definition } from './form-config-draft';
import { addedDraftError } from './form-config-specialised-edit';
import { FormConfigTranslationPicker } from './form-config-translation-picker.component';

const contributorPurposes: Readonly<Record<string, string>> = {
  'field-title': 'Title only',
  'field-name': 'Name lookup only',
  'field-email': 'Email only',
  'field-orcid': 'ORCID only',
  fields: 'Separate contact fields',
  'fields-lookup-only': 'Separate lookup fields',
  'fields-lookup-only-name-email': 'Separate compact lookup fields',
  'fields-with-title': 'Separate title and contact fields',
  'fields-with-title-lookup-only': 'Separate title and lookup fields',
  'fields-group': 'Contact fields group',
  'fields-lookup-only-group': 'Lookup fields group',
  'fields-lookup-only-name-email-group': 'Compact lookup group',
  'fields-with-title-group': 'Title and contact fields group',
  'fields-with-title-lookup-only-group': 'Title and lookup fields group',
};

const uonContributorPurposes: Readonly<Record<string, string>> = {
  'uon-contributor-fields': 'General contributor contact fields',
  'uon-rdmp-contributor-fields': 'UON project contact fields',
  'uon-rdmp-external-contributor-fields': 'External project contact fields',
  'uon-rdmp-contributor-fields-group': 'UON project contributor group',
  'uon-rdmp-external-contributor-fields-group': 'External project contributor group',
};

const relatedObjectPurposes: Readonly<Record<string, string>> = {
  'field-title': 'Related object title',
  'field-url': 'Related object URL',
  'field-notes': 'Related object notes',
  'fields-group': 'Empty related objects group',
  'fields-url-first-group': 'URL first · Related objects group',
  'fields-title-first-group': 'Title first · Related objects group',
};

@Component({
  selector: 'form-config-reusable-picker',
  standalone: true,
  imports: [FormsModule, FormConfigTranslationPicker],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './form-config-reusable-picker.component.html',
  styleUrls: ['./form-config-arrangement-dialog.component.scss', './form-config-reusable-picker.component.scss'],
})
export class FormConfigReusablePicker {
  @Input({ required: true }) context!: ArrangementContext;
  @Input({ required: true }) location!: Location;
  @Output() readonly back = new EventEmitter<void>();
  @Output() readonly cancelled = new EventEmitter<void>();
  private readonly host: ElementRef<HTMLElement> = inject(ElementRef);
  private readonly api = inject(FormConfigApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  query = '';
  selected = '';
  caption = '';
  groupName = '';
  issue = '';
  working = false;
  private issueControl = 'definition';
  review?: { definition: Definition; fields: SharedField[]; generation: number; change: ListChange };

  constructor() {
    afterNextRender(() => this.focus('search'));
  }

  private get definitions(): Array<{ id: string; label: string; caption: string }> {
    return Object.entries(this.context.reusableFields ?? {})
      .map(([id, fields]) => {
        const labels = fields
          .map(field => this.context.translate(field.label) || field.label)
          .filter((label): label is string => !!label && !label.startsWith('@'));
        const fallback = (fields[0]?.name || id).replace(/[-_]/g, ' ').replace(/^./, first => first.toUpperCase());
        const caption = labels.slice(0, 2).join(' / ') || fallback;
        const prefix = 'standard-contributor-';
        const purpose = id.startsWith(prefix) && contributorPurposes[id.slice(prefix.length)];
        const relatedPrefix = 'related-objects-';
        const related = id.startsWith(relatedPrefix)
          ? relatedObjectPurposes[id.slice(relatedPrefix.length)]
          : undefined;
        return {
          id,
          label: purpose ? purpose + ' · Standard contributor' : (uonContributorPurposes[id] ?? related ?? caption),
          caption,
        };
      })
      .sort((left, right) => left.label.localeCompare(right.label));
  }

  get options() {
    const query = this.query.trim().toLowerCase();
    return this.definitions.filter(
      ({ id, label }) => id === this.selected || (label + ' ' + id).toLowerCase().includes(query)
    );
  }

  get inherited(): SharedField[] {
    return this.selected ? (this.context.reusableFields?.[this.selected] ?? []) : [];
  }

  get group(): SharedField | undefined {
    const [field] = this.inherited;
    if (
      this.inherited.length === 1 &&
      field.componentClass === 'GroupComponent' &&
      field.name &&
      field.path.length === 1
    )
      return field;
    return undefined;
  }

  get access(): string {
    return this.location.owner ? this.context.access(this.location.owner) : 'Available in Edit and View.';
  }

  select(id: string): void {
    this.selected = id;
    const group = this.group;
    this.caption = group?.label || this.definitions.find(option => option.id === id)?.caption || '';
    this.groupName = group?.path[0] ?? '';
    this.issue = '';
  }

  get invalidName(): boolean {
    return !!this.issue && this.issueControl === 'name';
  }

  get invalidCaption(): boolean {
    return !!this.issue && this.issueControl === 'caption';
  }

  private get basePath(): (string | null)[] {
    const defaults = new Map(this.context.catalog.map(item => [item.componentClass, item.modelClass]));
    return lineage(this.location.owner).reduce<(string | null)[]>(
      (path, node) =>
        formArrangementPath(
          path,
          {
            ...node.definition,
            model: node.definition.model ?? defaults.get(node.definition.component.class),
            name: node.definition.overrides?.replaceName ?? node.definition.name,
          },
          node.pointer.endsWith('/elementTemplate')
        ),
      []
    );
  }

  paths(fields: SharedField[], rename = false): Array<{ path: string; label: string }> {
    const parent = this.basePath;
    return [...validatorSharedFields(parent, fields)].map(({ dataModel, labels }) => {
      const segments = [...dataModel];
      if (rename && this.group && this.groupName.trim()) segments[parent.length] = this.groupName.trim();
      const path = segments.map(part => (part === null ? '[row]' : part)).join(' / ');
      if (rename && this.group && this.caption.trim()) labels = [this.caption.trim(), ...labels.slice(1)];
      return { path, label: labels.map(label => this.context.translate(label) || label).join(' / ') };
    });
  }

  private reference(name: string): Definition {
    const group = this.group;
    const overrides: Definition[] = [];
    if (group && (this.caption.trim() !== group.label || name !== group.path[0])) {
      overrides.push({
        name: group.name!,
        component: { class: 'GroupComponent' },
        ...(name !== group.path[0] && { overrides: { replaceName: name } }),
        ...(this.caption.trim() !== group.label && {
          layout: { class: group.layoutClass ?? 'DefaultLayout', config: { label: this.caption.trim() } },
        }),
      });
    }
    return {
      name,
      overrides: { reusableFormName: this.selected },
      component: {
        class: 'ReusableComponent',
        config: { label: this.caption.trim(), componentDefinitions: overrides },
      },
    };
  }

  async check(): Promise<void> {
    if (this.working) return;
    this.issueControl = 'definition';
    const current = this.context.current();
    if (!current || !this.inherited.length) {
      this.issue = 'Choose an available reusable definition.';
      return;
    }
    const { draft, nodes, generation } = current;
    const items = [...siblings(draft, this.location)];
    const at = this.location.after ? items.indexOf(this.location.after) + 1 : items.length;
    if (this.location.after && !at) {
      this.issue = 'The insertion point changed. Reopen the reusable picker.';
      return;
    }
    const group = this.group;
    let name = this.groupName.trim();
    if (!this.caption.trim() || (group && !validFormFieldName(name))) {
      this.issueControl = this.caption.trim() ? 'name' : 'caption';
      this.issue = this.caption.trim()
        ? 'Enter a valid stored group name, such as contributor_ci.'
        : 'Enter a caption.';
      this.focus(this.issueControl);
      return;
    }
    const used = (name: string) => items.find(item => item.name === name || item.overrides?.replaceName === name);
    const existing = group && used(name);
    if (existing) {
      const field = nodes.find(node => node.definition === existing);
      this.issueControl = 'name';
      this.issue =
        '“' +
        (field ? this.context.label(field) : name) +
        '” already uses this stored group name. Enter a unique name.';
      this.focus('name');
      return;
    }
    if (!group) {
      const base = nameBase(this.selected, '');
      name = base;
      for (let suffix = 2; used(name); suffix++) name = base + '_' + suffix;
    }
    const definition = this.reference(name);
    items.splice(at, 0, definition);
    const change = { location: this.location, items };
    const projection = project(draft, nodes, [change]);
    const pointer = projection.byDefinition.get(definition)!.pointer;
    this.working = true;
    this.issue = '';
    try {
      const collision = await this.context.preflight(preflight(projection, [{ definition }]));
      if (collision) {
        this.issueControl = group ? 'name' : 'definition';
        this.issue = collision.message;
        return;
      }
      const next = await this.api.validate(this.context.formName, projection.candidate);
      if (this.context.current()?.generation !== generation) {
        this.issue = 'The draft changed. Reopen the reusable picker.';
        return;
      }
      if (next.findings.some(finding => finding.severity === 'error')) {
        const previous = await this.api.validate(this.context.formName, draft);
        const pointers = nodes
          .map(node => [projection.byDefinition.get(node.definition)?.pointer, node.pointer] as const)
          .filter((pair): pair is readonly [string, string] => !!pair[0])
          .sort(([a], [b]) => b.length - a.length);
        const error = addedDraftError(next, previous, location => {
          const match = pointers.find(([pointer]) => location === pointer || location.startsWith(pointer + '/'));
          return match ? match[1] + location.slice(match[0].length) : location;
        });
        if (error) {
          this.issue = error.message;
          return;
        }
      }
      const fields = next.sharedFields?.[pointer]?.applied;
      if (!fields?.length || (group && fields[0].path[0] !== name)) {
        this.issue = 'ReDBox could not resolve the shared fields with these settings.';
        return;
      }
      this.review = { definition, fields, generation, change };
    } catch {
      this.issue = 'ReDBox could not check the reusable fields. Try again.';
    } finally {
      this.working = false;
      if (!this.destroy.destroyed) {
        this.cdr.detectChanges();
        if (this.review) this.focus('review');
        else if (this.issue) this.focus(this.issueControl);
      }
    }
  }

  apply(): void {
    const current = this.context.current();
    const review = this.review;
    if (!current || !review || current.generation !== review.generation) {
      this.review = undefined;
      this.issue = 'The draft changed. Reopen the reusable picker.';
      return;
    }
    this.context.commit({
      kind: 'add',
      focus: review.definition,
      undoFocus: this.location.after ?? this.location.owner?.definition,
      apply: () => writeLists(current.draft, [review.change]),
      quietSelection: true,
      message: 'Added ' + (this.context.translate(this.caption.trim()) || this.caption.trim()) + ' to the draft.',
      undoMessage: 'Removed ' + (this.context.translate(this.caption.trim()) || this.caption.trim()) + '.',
    });
  }

  edit(): void {
    this.review = undefined;
    this.cdr.detectChanges();
    this.focus(this.group ? 'caption' : 'definition');
  }

  private focus(control: string): void {
    this.host.nativeElement.querySelector<HTMLElement>('#fc-reuse-' + control)?.focus();
  }
}
