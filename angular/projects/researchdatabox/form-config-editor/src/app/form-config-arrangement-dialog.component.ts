import { FormConfigTranslationPicker } from './form-config-translation-picker.component';
import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  ViewChild,
  inject,
  type OnDestroy,
} from '@angular/core';
import {
  createFormDefinition,
  formVisibilityBinding,
  requiredPredicates,
  type RequiredWhen,
  validFormFieldName,
} from '@researchdatabox/sails-ng-common';
import type { ComponentCatalogItem, Finding } from './form-config-api.service';
import {
  answerPathChange,
  behaviourComponentPath,
  behaviourRelocations,
  bindingCollision,
  changedAnswerPath,
  checkMove,
  containing,
  emptiesGroup,
  inside,
  lineage,
  moveChanges,
  nameBase,
  paths,
  preflight,
  project,
  references,
  serverPreflightNeeded,
  siblings,
  writeLists,
  type Location,
} from './form-config-arrangement';
import type { ArrangementContext, StructureEdit } from './form-config-arrangement.types';
import { flatten, isObject, json, type Definition, type Node } from './form-config-draft';
import { arrangementLabelToken, isSectionWrapper, readableLabel } from './form-config-labels';

import {
  answerPath,
  calculationFormula,
  calculationStarter,
  describeConditions,
  generatedRuleSummary,
  makePair,
  recognisePair,
} from './form-config-rule-builder';
import { FormConfigRuleChoices } from './form-config-rule-choices';
import { authoredRuleSummary } from './form-config-rule-edit';
import { FormConfigReusablePicker } from './form-config-reusable-picker.component';
import {
  applyFormValidatorReferences,
  formValidatorReferences,
  type FormValidatorReference,
} from './form-config-form-validator-references';

interface RuleReference {
  text: string;
  behaviour?: boolean;
  update?: (paths: Map<string, string[]>) => () => void;
}

const topOfForm = 'Top of form';
const lastGroupField =
  'A field group needs at least one child to open in the record form. Add another component first, or remove the whole group.';
const storedAnswersStay =
  'Existing records keep their answers under the old location. Those answers will no longer appear in the moved field.';

function hasAccess(summary: string): boolean {
  return summary.startsWith('Visible ') || summary.startsWith('Hidden from anyone with ');
}

interface Destination {
  location: Location;
  name: string;
  version?: string;
  detail?: string;
  reason?: string;
}

@Component({
  selector: 'form-config-arrangement-dialog',
  standalone: true,
  imports: [NgTemplateOutlet, FormConfigTranslationPicker, FormConfigReusablePicker],
  providers: [FormConfigRuleChoices],
  templateUrl: './form-config-arrangement-dialog.component.html',
  styleUrl: './form-config-arrangement-dialog.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FormConfigArrangementDialog implements OnDestroy {
  @ViewChild('modal', { static: true }) modal!: ElementRef<HTMLDialogElement>;
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly choices = inject(FormConfigRuleChoices);
  private restoreScroll?: () => void;
  context!: ArrangementContext;
  step: 'palette' | 'name' | 'move' | 'remove' | 'review' | 'rename' | 'reuse' = 'palette';
  title = '';
  locationText = '';
  query = '';
  advanced = false;
  entries: ComponentCatalogItem[] = [];
  item?: ComponentCatalogItem;
  label = '';
  instructions = '';
  name = 'field';
  editingName = false;
  error = '';
  labelError = '';
  nameError = '';
  waiting = false;
  private bindingFinding?: Finding;
  retargeting = false;
  locations: Destination[] = [];
  destinations: Destination[] = [];
  destination?: Destination;
  destinationCleared = '';
  position = '';
  positions: Array<{ node: Node; label: string }> = [];
  counterparts: Array<{ node: Node; mode: string; caption: string }> = [];
  moveTogether = false;
  renameTogether: Node[] = [];
  private renameConflict = false;
  private renameContent?: { definition: Definition; value: string };
  descendants: Node[] = [];
  children: Array<{ node: Node; count: number }> = [];
  notes: string[] = [];
  ruleReferences: RuleReference[] = [];
  validatorReferences: FormValidatorReference[] = [];
  pathNotes: string[] = [];
  removalBlocked = false;
  review?: { edit: StructureEdit; generation: number };
  readonly hasReason = (item: Destination) => !!item.reason;
  private overrideLocation?: { owner?: Definition; slot: Location['slot'] };

  start(context: ArrangementContext): void {
    this.context = context;
    const current = context.current();
    if (!current) return context.close();
    const source = this.source;
    if (context.action === 'duplicate' && source) {
      return this.duplicate(source);
    } else if (context.action === 'rename' && source) {
      const paired = context.linkedVersions?.(source);
      this.renameTogether = paired?.length ? paired.map(version => version.node) : [source];
      const fields = this.renameTogether.flatMap(node => [node, ...flatten(node.children)]);
      const name = context.name ?? '';
      const before = paths(current.nodes, context.catalog);
      const projection = project(current.draft, current.nodes, []);
      for (const version of this.renameTogether)
        this.renameDefinition(projection.byDefinition.get(version.definition)!.definition, name);
      if (this.renameTogether.length > 1) this.checkRenamedPair(projection);
      const after = paths(projection.nodes, context.catalog);
      const projected = (node: Node) => projection.byDefinition.get(node.definition)!;
      const renamed = new Set(this.renameTogether.map(node => node.definition));
      const affected = new Set(fields.map(projected));
      this.renameConflict ||=
        !validFormFieldName(name) ||
        this.renameTogether.some(node => node.siblings?.some(item => !renamed.has(item) && item.name === name)) ||
        fields.some(node => {
          const entry = after.get(projected(node));
          return (
            entry?.path &&
            entry.path !== before.get(node)?.path &&
            projection.nodes.some(next => {
              const other = after.get(next);
              return (
                !affected.has(next) &&
                other &&
                other.path === entry.path &&
                other.modes.some(mode => entry.modes.includes(mode))
              );
            })
          );
        });
      this.pathNotes = [
        ...new Set(
          fields.flatMap(node => changedAnswerPath(before.get(node)?.path, after.get(projected(node))?.path) ?? [])
        ),
      ];
      this.ruleReferences = [
        ...this.referencesTo(fields, false),
        ...behaviourRelocations(current.draft, context.ruleEditor.rules, current.nodes, fields, node =>
          behaviourComponentPath(projected(node))
        ),
      ];
      this.reviewValidatorReferences(current, projection);
      if (
        this.renameTogether.length === 1 &&
        !this.renameConflict &&
        !this.ruleReferences.length &&
        !this.pathNotes.length &&
        !this.validatorReferences.length
      )
        return this.rename();
      this.step = 'rename';
      this.title =
        this.renameTogether.length > 1
          ? 'Rename both Edit and View versions?'
          : 'Rename ' + context.label(source) + '?';
      this.locationText = 'New field name: ' + name;
    } else if (context.action === 'remove' && source) {
      this.step = 'remove';
      this.title = 'Remove ' + context.label(source) + '?';
      this.locationText = this.breadcrumb(source.parent);
      this.descendants = flatten(source.children);
      this.children = source.children.map(node => ({ node, count: flatten(node.children).length }));
      const origin = containing(source, true);
      this.removalBlocked =
        !!origin &&
        emptiesGroup([{ location: origin, items: source.siblings!.filter(item => item !== source.definition) }]);
      const removed = [source, ...this.descendants];
      this.ruleReferences = [
        ...this.referencesTo(removed, true),
        ...behaviourRelocations(current.draft, context.ruleEditor.rules, current.nodes, removed, () => '', true),
      ];
      if (this.removalBlocked) this.error = lastGroupField;
      else if (origin) {
        this.reviewValidatorReferences(
          current,
          project(current.draft, current.nodes, [
            {
              location: origin,
              items: source.siblings!.filter(item => item !== source.definition),
            },
          ])
        );
        if (!source.children.length && !this.ruleReferences.length && !this.validatorReferences.length)
          return this.remove();
      }
      this.notes = [
        ...this.relatedNotes(removed),
        ...references(current.draft, current.nodes, removed, node => context.label(node)).map(
          item => item + ' may refer to a removed component.'
        ),
      ];
    } else if (context.action === 'move' && source) {
      this.step = 'move';
      this.title = 'Move ' + context.label(source);
      this.locationText = 'Current location: ' + this.breadcrumb(source.parent);
      const counterparts = context.counterparts(source);
      const parents = new Set(counterparts.map(({ node }) => node.parent));
      const locations = this.withDestinationDetails(
        [...parents].map(owner => ({
          location: { owner, slot: owner ? 'componentDefinitions' : 'root' },
          name: this.breadcrumb(owner),
        }))
      );
      this.counterparts = counterparts.map(({ node, mode }) => {
        const location = locations.find(item => item.location.owner === node.parent)!;
        const version = mode === 'edit' ? 'Edit version' : 'View version';
        return {
          node,
          mode,
          caption: version + ' in ' + this.destinationLabel(location) + ', position ' + (node.index + 1),
        };
      });
      this.moveTogether = this.counterparts.length === 1;
      this.refreshDestinations();
    } else if (context.action === 'root' || (source && (context.action === 'inside' || context.action === 'below'))) {
      this.title = 'Add component';
      const location = this.addLocation();
      if (!location) return context.close();
      this.updatePalette(location);
    } else return context.close();

    this.cdr.detectChanges();
    const modal = this.modal.nativeElement;
    const { documentElement, defaultView } = modal.ownerDocument;
    if (defaultView) {
      const { style } = documentElement;
      const overflow = style.getPropertyValue('overflow');
      const priority = style.getPropertyPriority('overflow');
      const position = { top: defaultView.scrollY, left: defaultView.scrollX, behavior: 'instant' as const };
      style.setProperty('overflow', 'hidden');
      defaultView.scrollTo(position);
      this.restoreScroll = () => {
        style.setProperty('overflow', overflow, priority);
        defaultView.scrollTo(position);
      };
    }
    modal.showModal();
    this.focus(
      this.step === 'move'
        ? 'destination-search'
        : this.step === 'remove' || this.step === 'rename'
          ? 'remove-cancel'
          : 'search'
    );
  }

  ngOnDestroy(): void {
    this.modal?.nativeElement.close();
    this.restoreScroll?.();
  }

  private duplicate(source: Node): void {
    const { siblings, index, definition } = source;
    if (!siblings) return this.context.close();
    const copy = structuredClone(definition);
    const authoredNames = new Set(siblings.map(item => item.name));
    const names = new Set(siblings.map(item => item.overrides?.replaceName ?? item.name));
    const sharedFields = this.context.sharedFields;
    for (const [index, sibling] of siblings.entries()) {
      const pointer = source.pointer.slice(0, source.pointer.lastIndexOf('/') + 1) + index;
      for (const field of sharedFields?.[pointer]?.applied ?? [])
        names.add(field.path[0] ?? field.name ?? sibling.name);
    }
    const uniqueCopy = (name: string | null, reserved = names) => {
      const base = name + '_copy';
      let result = base;
      for (let suffix = 2; reserved.has(result); suffix++) result = base + '_' + suffix;
      reserved.add(result);
      return result;
    };
    copy.name = uniqueCopy(
      copy.name,
      copy.component.class === 'ReusableComponent' || copy.overrides?.replaceName
        ? authoredNames
        : new Set([...authoredNames, ...names])
    );
    if (copy.overrides?.replaceName) copy.overrides.replaceName = uniqueCopy(copy.overrides.replaceName);
    const fields = sharedFields?.[source.pointer];
    if (copy.component.class === 'ReusableComponent' && fields) {
      const config = (copy.component.config ??= {});
      const overrides = (config.componentDefinitions ??= []);
      for (const [index, field] of fields.inherited.entries()) {
        if (!field.name || !field.componentClass) continue;
        let override = overrides.find(item => item.name === field.name);
        if (!override) {
          override = { name: field.name, component: { class: field.componentClass } };
          overrides.push(override);
        }
        const storedName = fields.applied[index]?.path[0] ?? field.name;
        (override.overrides ??= {}).replaceName = uniqueCopy(storedName);
      }
    }
    const label = this.context.label(source);
    const stored = definition.overrides?.replaceName ?? definition.name;
    const draft = this.context.current()?.draft;
    const attachments = draft?.attachmentFields;
    const attachmentCopy = copy.overrides?.replaceName ?? copy.name;
    const updatedAttachments =
      definition.component.class === 'FileUploadComponent' &&
      stored &&
      attachmentCopy &&
      attachments?.includes(stored) &&
      !attachments.includes(attachmentCopy)
        ? [...attachments, attachmentCopy]
        : undefined;
    this.commit({
      kind: 'add',
      focus: copy,
      undoFocus: definition,
      apply: () => {
        siblings.splice(index + 1, 0, copy);
        if (draft && updatedAttachments) draft.attachmentFields = updatedAttachments;
        return () => {
          siblings.splice(index + 1, 1);
          if (draft && updatedAttachments) draft.attachmentFields = attachments;
        };
      },
      message: 'Duplicated ' + label + '.',
      undoMessage: 'Removed the copy of ' + label + '.',
    });
  }

  get source(): Node | undefined {
    return this.context.current()?.nodes.find(item => item.definition === this.context.source);
  }

  private breadcrumb(node?: Node): string {
    return node
      ? lineage(node)
          .filter(item => {
            const componentClass = item.definition.component.class;
            return (
              item === node ||
              !isSectionWrapper(componentClass) ||
              !!arrangementLabelToken(item.definition).trim() ||
              !!item.siblings?.some(
                sibling =>
                  sibling !== item.definition &&
                  sibling.component.class === componentClass &&
                  !arrangementLabelToken(sibling).trim()
              )
            );
          })
          .map(node => this.context.label(node))
          .join(' / ')
      : topOfForm;
  }

  private addLocation(): Location | undefined {
    if (this.overrideLocation) {
      const { owner, slot } = this.overrideLocation;
      if (!owner) return { slot };
      const node = this.context.current()?.nodes.find(item => item.definition === owner);
      return node && inside(node);
    }
    if (this.context.action === 'root') return { slot: 'root' };
    const source = this.source;
    if (!source) return undefined;
    if (this.context.action === 'inside') return inside(source);
    const location = containing(source);
    const after = this.context
      .counterparts(source)
      .reduce((last, { node }) => (node.siblings === source.siblings && node.index > last.index ? node : last), source);
    return location && { ...location, after: after.definition };
  }

  get reusableLocation(): Location | undefined {
    const location = this.addLocation();
    return this.context.action !== 'root' &&
      (location?.slot === 'root' || location?.slot === 'componentDefinitions') &&
      Object.keys(this.context.reusableFields ?? {}).length
      ? location
      : undefined;
  }

  openReuse(): void {
    this.step = 'reuse';
    this.title = 'Add reusable fields';
  }

  closeReuse(): void {
    this.step = 'palette';
    this.title = 'Add component';
    this.focus('reuse');
  }

  private updatePalette(location: Location): void {
    const name = this.breadcrumb(location.owner);
    this.locationText =
      location.after && this.source
        ? 'After ' + this.context.label(this.source) + (location.owner ? ' in ' + name : ' at the top of form')
        : location.owner
          ? 'Inside ' + name
          : name;
    this.entries = this.context.catalog
      .filter(entry => entry.palette?.slots.includes(location.slot))
      .sort((a, b) => a.palette!.order - b.palette!.order);
  }

  private get matches(): ComponentCatalogItem[] {
    const words = this.query.trim().toLowerCase().split(/\s+/u);
    return this.entries.filter(({ palette }) => {
      const searchable = [palette!.name, palette!.group, palette!.description, palette!.keywords]
        .join(' ')
        .toLowerCase();
      return words.every(word => searchable.includes(word));
    });
  }

  groups(advanced: boolean): Array<[string, ComponentCatalogItem[]]> {
    const grouped = new Map<string, ComponentCatalogItem[]>();
    for (const entry of this.matches.filter(match => !!match.palette!.advanced === advanced)) {
      const category = entry.palette!.group;
      const items = grouped.get(category) ?? [];
      items.push(entry);
      grouped.set(category, items);
    }
    return [...grouped];
  }

  get basicCount(): number {
    return this.matches.filter(item => !item.palette!.advanced).length;
  }

  get advancedCount(): number {
    return this.matches.length - this.basicCount;
  }

  choose(item: ComponentCatalogItem): void {
    if (item !== this.item) {
      this.item = item;
      this.label = this.instructions = '';
      this.nameSuggestion = undefined;
      this.editingName = false;
      this.updateName();
    }
    this.step = 'name';
    this.focus('label');
  }

  back(): void {
    this.step = 'palette';
    this.error = this.nameError = this.labelError = '';
    this.retargeting = false;
    this.focus('entry-' + this.item?.componentClass);
  }

  changeLabel(value: string): void {
    this.label = value;
    this.labelError = '';
    this.error = '';
    this.updateName();
  }

  editName(): void {
    this.editingName = true;
    this.focus('name');
  }

  changeName(value: string): void {
    this.name = value;
    this.error = '';
    this.updateName();
  }

  @ViewChild('namingPicker') private namingPicker?: Pick<FormConfigTranslationPicker, 'commitBuffer'>;

  private nameSuggestion?: { label: string; text: string };

  suggestName(suggestion: { label: string; text: string }): void {
    this.nameSuggestion = suggestion;
    this.updateName();
  }

  private updateName(): void {
    const current = this.context.current();
    const location = this.addLocation();
    if (!this.item || !current || !location) return;
    const conflicts = (name: string) => this.nameConflicts(current, location, name);
    const suggestion = this.availableName(conflicts);
    if (!this.editingName) this.name = suggestion;
    this.nameError = !validFormFieldName(this.name)
      ? 'Use letters, numbers, underscores, hyphens, colons, dollar signs, or periods between parts. Try “' +
        suggestion +
        '”.'
      : this.editingName && conflicts(this.name)
        ? 'This name is already used. Try “' + suggestion + '”.'
        : '';
  }

  private nameConflicts(
    current: NonNullable<ReturnType<ArrangementContext['current']>>,
    location: Location,
    name: string
  ): boolean {
    return (
      siblings(current.draft, location).some(item => item.name === name) ||
      bindingCollision(
        current.draft,
        current.nodes,
        location,
        createFormDefinition(this.context.catalog, this.item!, name, this.label),
        this.context.catalog
      )
    );
  }

  private availableName(conflicts: (name: string) => boolean): string {
    const base = this.nameSuggestion
      ? nameBase(this.nameSuggestion.label, this.nameSuggestion.text)
      : nameBase(this.label, this.context.translate(this.label));
    let name = base;
    for (let suffix = 2; conflicts(name); suffix++) name = base + '_' + suffix;
    return name;
  }

  chooseAnotherLocation(): void {
    this.locations = this.withDestinationDetails(
      this.availableLocations().filter(({ location }) => this.item?.palette?.slots.includes(location.slot))
    );
    this.retargeting = true;
    this.focus('new-location');
  }

  retarget(index: string): void {
    const location = this.locations[Number(index)]?.location;
    if (!location || index === '') return;
    this.overrideLocation = { slot: location.slot, owner: location.owner?.definition };
    this.updatePalette(location);
    this.error = '';
    this.retargeting = false;
    this.updateName();
    this.focus('label');
  }

  async add(event: Event): Promise<void> {
    event.preventDefault();
    if (this.waiting) return;
    const current = this.context.current();
    const location = this.addLocation();
    const item = this.context.catalog.find(entry => entry === this.item);
    if (!current || !location || !item?.palette?.slots.includes(location.slot)) {
      this.error = 'This location is no longer available. Choose another location or cancel.';
      return;
    }
    this.namingPicker?.commitBuffer();
    if (!this.label.trim()) {
      this.labelError = 'Enter a label for this component.';
      return this.focus('label');
    }
    this.updateName();
    if (this.nameError) {
      this.editingName = true;
      return this.focus('name');
    }
    const { draft, nodes, generation } = current;
    const items = [...siblings(draft, location)];
    const at = location.after ? items.indexOf(location.after) + 1 : items.length;
    if (location.after && !at) {
      this.error = 'This location is no longer available. Choose another location or cancel.';
      return;
    }
    const create = () => {
      const definition = createFormDefinition(this.context.catalog, item, this.name, this.label, this.instructions);
      if (item.componentClass === 'GroupComponent') {
        const starter = this.context.catalog.find(
          entry => entry.componentClass === 'SimpleInputComponent' && entry.palette
        );
        if (starter)
          definition.component.config['componentDefinitions'] = [
            createFormDefinition(this.context.catalog, starter, 'answer', 'Answer'),
          ];
      }
      return definition;
    };
    let definition = create();
    items.splice(at, 0, definition);
    const changes = [{ location, items }];
    if (definition.model && serverPreflightNeeded(nodes)) {
      const rejected = new Set<string>();
      while (!(await this.validate(project(draft, nodes, changes), [{ definition }], generation))) {
        if (this.bindingFinding?.code !== 'arrangement-answer-collision') return;
        rejected.add(this.name);
        const suggestion = this.availableName(
          name => rejected.has(name) || this.nameConflicts(current, location, name)
        );
        if (this.editingName) {
          this.nameError = 'An existing field uses this answer path. Try “' + suggestion + '”.';
          return this.focus('name');
        }
        this.name = suggestion;
        definition = create();
        items[at] = definition;
      }
    }
    const label = this.context.translate(this.label) || readableLabel(this.label.slice(1));
    this.commit({
      kind: 'add',
      focus: definition,
      undoFocus: location.after ?? location.owner?.definition,
      apply: () => writeLists(draft, changes),
      message: 'Added ' + label + ' at position ' + (at + 1) + '.',
      undoMessage: 'Removed ' + label + '.',
    });
  }

  private availableLocations(): Destination[] {
    const nodes = this.context.current()?.nodes ?? [];
    const bindings = paths(nodes, this.context.catalog);
    return [
      { location: { slot: 'root' }, name: topOfForm },
      ...nodes.flatMap(node => {
        const location = inside(node);
        return location
          ? [{ location, name: this.breadcrumb(node), version: this.version(bindings.get(node)?.modes) }]
          : [];
      }),
    ];
  }

  private withDestinationDetails(destinations: Destination[]): Destination[] {
    const groups = new Map<string, Destination[]>();
    for (const item of destinations) {
      const key = this.destinationLabel(item).replace(/\s+/g, ' ').toLowerCase();
      const group = groups.get(key) ?? [];
      group.push(item);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      const paths = group.map(({ location }) => lineage(location.owner));
      group.forEach((item, index) => {
        const path = paths[index];
        const distinct = [...path]
          .reverse()
          .find(
            ({ definition: { name } }) =>
              name && paths.every((other, i) => index === i || other.every(node => node.definition.name !== name))
          );
        const storedName = distinct?.definition.name ?? item.location.owner?.definition.name;
        const shared = group.some((other, i) => i !== index && other.location.owner?.definition.name === storedName);
        item.detail = storedName ? storedName + (shared ? ', location ' + (index + 1) : '') : 'Location ' + (index + 1);
      });
    }
    return destinations;
  }

  destinationLabel(item: Destination): string {
    const detail = [item.version, item.detail].filter(Boolean).join(', ');
    return item.name.trim() + (detail ? ' (' + detail + ')' : '');
  }

  private version(modes?: string[]): string | undefined {
    return modes?.length === 1 ? (modes[0] === 'edit' ? 'Edit version' : 'View version') : undefined;
  }

  private get sources(): Node[] {
    const source = this.source;
    if (!source) return [];
    const counterpart =
      this.moveTogether && this.counterparts.length === 1
        ? this.context.current()?.nodes.find(node => node.definition === this.counterparts[0].node.definition)
        : undefined;
    if (!counterpart) return [source];
    const sourceFirst =
      source.siblings === counterpart.siblings
        ? source.index < counterpart.index
        : this.counterparts[0].mode === 'view';
    return sourceFirst ? [source, counterpart] : [counterpart, source];
  }

  pairChanged(value: boolean): void {
    this.moveTogether = value;
    this.refreshDestinations();
  }

  private clearDestination(): void {
    this.destination = undefined;
    this.destinationCleared = '';
    this.positions = [];
    this.position = '';
  }

  private refreshDestinations(): void {
    this.clearDestination();
    const current = this.context.current();
    const sources = this.sources;
    if (!current || !sources.length) {
      this.destinations = [];
      return;
    }
    const { draft, nodes } = current;
    const affected = sources.flatMap(node => [node, ...flatten(node.children)]);
    this.destinations = this.withDestinationDetails(
      this.availableLocations().flatMap(destination => {
        const { location } = destination;
        if (
          sources.every(node => {
            const origin = containing(node);
            return origin?.slot === location.slot && origin.owner === location.owner;
          })
        )
          return [];
        if (sources.some(node => !this.fits(node, location.slot) || lineage(location.owner).includes(node))) return [];
        const changes = moveChanges(draft, sources, location);
        if (!changes) return [{ ...destination, reason: 'This structure cannot be rearranged.' }];
        if (emptiesGroup(changes)) return [{ ...destination, reason: lastGroupField }];
        const projection = project(draft, nodes, changes);
        return [{ ...destination, reason: this.blockedMove(nodes, affected, projection, location) }];
      })
    );
  }

  get movingLastGroupField(): boolean {
    return this.destinations.some(item => item.reason === lastGroupField);
  }

  destinationReason(item: Destination): string | undefined {
    return item.reason === lastGroupField ? undefined : item.reason;
  }

  private blockedMove(
    nodes: Node[],
    affected: Node[],
    projection: ReturnType<typeof project>,
    location: Location
  ): string | undefined {
    const groupMove = this.sources.every(
      node =>
        node.definition.component.class === 'GroupComponent' ||
        node.parent?.definition.component.class === 'GroupComponent'
    );
    const reason = checkMove(nodes, affected, projection, this.context.catalog, groupMove);
    if (reason) return this.moveReason(reason, location);
    for (const node of affected) {
      const moved = projection.byDefinition.get(node.definition)!;
      const hasRestriction = lineage(moved).some(
        ({ definition: { component, layout, constraints } }) =>
          component.config?.['visible'] === false ||
          component.config?.['type'] === 'hidden' ||
          layout?.config?.visible === false ||
          constraints?.authorization?.denyRoles?.length
      );
      if (!hasRestriction) continue;
      const access = this.context.access(moved);
      if (!hasAccess(access) && hasAccess(this.context.access(node))) {
        return this.context.label(node) + ' would be unavailable. ' + access;
      }
    }
    return undefined;
  }

  private moveReason(reason: string, location: Location): string {
    if (reason !== answerPathChange) return reason;
    const target = location.owner ? 'into ' + this.context.label(location.owner) : 'to the top of the form';
    const replacement = location.owner ? 'inside it' : 'at the top of the form';
    return (
      'Moving ' +
      target +
      ' would change where answers are stored. To use this location, remove the field and add a new one ' +
      replacement +
      '. Answers already saved in records stay with the original field.'
    );
  }

  private fits(node: Node, slot: Location['slot']): boolean {
    const entry = this.context.catalog.find(item => item.componentClass === node.definition.component.class);
    if (entry) return entry.allowedInSlots.includes(slot);
    const original = containing(node)?.slot;
    if (original === 'tabs' || original === 'panels') return original === slot;
    return slot === 'root' || slot === 'componentDefinitions';
  }

  get matchingDestinations(): Destination[] {
    const query = this.query.trim().toLowerCase();
    return this.destinations.filter(item => this.destinationLabel(item).toLowerCase().includes(query));
  }

  searchDestinations(query: string): void {
    this.query = query;
    if (this.destination && !this.matchingDestinations.includes(this.destination)) {
      const label = this.destinationLabel(this.destination);
      this.clearDestination();
      this.destinationCleared = label;
      this.error = '';
    }
  }

  chooseDestination(destination: Destination): void {
    if (destination.reason || this.waiting || !this.matchingDestinations.includes(destination)) return;
    this.destination = destination;
    this.destinationCleared = '';
    const { owner, slot } = destination.location;
    const nodes = this.context.current()?.nodes ?? [];
    const bindings = paths(nodes, this.context.catalog);
    const moving = new Set(this.sources.map(node => node.definition));
    const options = nodes
      .filter(node => !moving.has(node.definition) && containing(node)?.slot === slot && node.parent === owner)
      .map(node => {
        const version = this.version(bindings.get(node)?.modes);
        const label = this.context.label(node).trim().replace(/\s+/g, ' ');
        return { node, label: version ? label + ' (' + version + ')' : label };
      });
    this.positions = options.map(option =>
      options.some(other => other !== option && other.label === option.label)
        ? { ...option, label: option.label + ', position ' + (option.node.index + 1) }
        : option
    );
    this.position = 'end';
    this.error = '';
  }

  async move(event: Event): Promise<void> {
    event.preventDefault();
    const destination = this.destination;
    if (
      !destination ||
      this.waiting ||
      !this.position ||
      destination.reason ||
      !this.matchingDestinations.includes(destination)
    )
      return;
    const current = this.context.current();
    const source = this.source;
    const sources = this.sources;
    const originalOwner = destination.location.owner;
    const owner = originalOwner && current?.nodes.find(node => node.definition === originalOwner.definition);
    const location = owner ? inside(owner) : originalOwner ? undefined : { slot: 'root' as const };
    const before = this.positions.find(({ node }) => node.pointer === this.position)?.node.definition;
    const changes =
      current &&
      location &&
      sources.every(node => this.fits(node, location.slot)) &&
      (this.position === 'end' || before) &&
      moveChanges(current.draft, sources, location, before);
    if (!current || !source || !changes || !location) {
      this.error = 'The source, destination or position is no longer available. Choose another destination.';
      return;
    }
    const { draft, nodes, generation } = current;
    const affected = sources.flatMap(node => [node, ...flatten(node.children)]);
    const projection = project(draft, nodes, changes);
    const reason = emptiesGroup(changes) ? lastGroupField : this.blockedMove(nodes, affected, projection, location);
    if (reason) {
      this.error = reason;
      return;
    }
    const notes = this.relatedNotes(affected);
    const beforePaths = paths(nodes, this.context.catalog);
    const afterPaths = paths(projection.nodes, this.context.catalog);
    const pathsToUpdate = new Map<string, string[]>();
    const movedPointers = new Set<string>();
    for (const node of affected) {
      const moved = projection.byDefinition.get(node.definition)!;
      const pathChange = changedAnswerPath(beforePaths.get(node)?.path, afterPaths.get(moved)?.path);
      if (pathChange) {
        notes.push(pathChange);
        movedPointers.add(node.pointer);
        const before = answerPath(node);
        const after = answerPath(moved);
        if (before && after) pathsToUpdate.set(json(before), after);
      }
      const previous = this.context.access(node);
      const next = this.context.access(moved);
      if (previous !== next) notes.push(this.context.label(node) + '. Before: ' + previous + ' After: ' + next);
    }
    notes.push(
      ...references(draft, nodes, affected, node => this.context.label(node)).map(
        item => item + ' may refer to the old location.'
      )
    );
    const behaviours = behaviourRelocations(draft, this.context.ruleEditor.rules, nodes, affected, node => {
      const projected = projection.byDefinition.get(node.definition);
      return projected ? behaviourComponentPath(projected) : '';
    });
    notes.push(
      ...behaviours.map(
        reference => reference.text + (reference.update ? ' · Update field reference' : ' · Review field reference')
      )
    );
    const ruleChanges = pathsToUpdate.size ? this.referencesTo(affected, false) : [];
    this.reviewValidatorReferences(current, projection);
    const validatorReferences = this.validatorReferences;
    applyFormValidatorReferences(projection.candidate, validatorReferences);
    if (movedPointers.size) notes.push(storedAnswersStay);
    notes.push(
      ...ruleChanges.map(
        reference => reference.text + (reference.update ? ' · Update field reference' : ' · Review field reference')
      )
    );
    if (
      serverPreflightNeeded(nodes) &&
      !(await this.validate(
        projection,
        affected.map(node => ({
          definition: node.definition,
          pointer: movedPointers.has(node.pointer) ? undefined : node.pointer,
        })),
        generation
      ))
    )
      return;
    if (this.destination !== destination) return;
    const moved = projection.byDefinition.get(source.definition)!;
    const label = this.context.label(source);
    const edit: StructureEdit = {
      kind: 'move',
      focus: source.definition,
      undoFocus: source.definition,
      apply: () => {
        const undoLists = writeLists(draft, changes);
        const undo = behaviours.flatMap(reference => (reference.update ? [reference.update()] : []));
        undo.push(...ruleChanges.flatMap(reference => (reference.update ? [reference.update(pathsToUpdate)] : [])));
        undo.push(applyFormValidatorReferences(draft, validatorReferences));
        return () => {
          undo.forEach(restore => restore());
          undoLists();
        };
      },
      message: 'Moved ' + label + ' to ' + this.breadcrumb(location.owner) + ', position ' + (moved.index + 1) + '.',
      undoMessage: 'Moved ' + label + ' back to ' + this.locationOf(source) + ', position ' + (source.index + 1) + '.',
    };
    if (notes.length || validatorReferences.length) {
      this.notes = notes;
      this.review = { edit, generation };
      this.step = 'review';
      this.focus('review-back');
    } else this.commit(edit);
  }

  confirmMove(): void {
    const review = this.review;
    if (review && this.context.current()?.generation === review.generation) this.commit(review.edit);
    else {
      this.step = 'move';
      this.error = 'The draft changed. Choose a destination again.';
      this.refreshDestinations();
      this.focus('destination-search');
    }
  }

  backToMove(): void {
    this.step = 'move';
    this.focus('destination-search');
  }

  locationOf(node: Node): string {
    return this.breadcrumb(node.parent);
  }

  private relatedNotes(affected: Node[]): string[] {
    const definitions = new Set(affected.map(node => node.definition));
    const reported = new Set<Definition>();
    const notes: string[] = [];
    for (const node of affected) {
      for (const counterpart of this.context.counterparts(node)) {
        if (reported.has(counterpart.node.definition)) continue;
        reported.add(counterpart.node.definition);
        const included = definitions.has(counterpart.node.definition);
        const label = this.context.label(counterpart.node) + ' (' + counterpart.mode + ')';
        if (this.context.action === 'remove') {
          notes.push(
            label +
              (included ? ' will also be removed from ' : ' remains in ') +
              this.locationOf(counterpart.node) +
              '.'
          );
        } else if (!included && node !== this.source) {
          notes.push(label + ' remains in ' + this.locationOf(counterpart.node) + '.');
        }
      }
    }
    return notes;
  }

  get descendantCount(): string {
    const fields = this.descendants.filter(
      node => this.context.catalog.find(item => item.componentClass === node.definition.component.class)?.editableInput
    ).length;
    const other = this.descendants.length - fields;
    return [
      fields ? fields + (fields === 1 ? ' field' : ' fields') : '',
      other ? other + (fields ? ' other' : '') + (other === 1 ? ' component' : ' components') : '',
    ]
      .filter(Boolean)
      .join(' and ');
  }

  get removeInstance(): boolean {
    const definition = this.source?.definition;
    return definition?.component.class === 'ReusableComponent' || !!definition?.overrides?.reusableFormName;
  }

  private referencesTo(sources: Node[], removing: boolean): RuleReference[] {
    const editor = this.context.ruleEditor;
    const storedPaths = sources.flatMap(source => {
      const path = answerPath(source);
      return path ? [path] : [];
    });
    const keys = new Set(storedPaths.map(path => json(path)));
    const uses = new Set(sources.flatMap(source => editor.rules?.uses[source.pointer] ?? []));
    const references: RuleReference[] = [];
    for (const node of editor.allNodes) {
      if (removing && sources.includes(node)) continue;
      const definition = node.definition;
      const rules = definition.expressions ?? [];
      const location = this.context.label(node);
      for (let index = 0; index < rules.length; index++) {
        const rule = rules[index];
        const pair = recognisePair(node, editor.allNodes, index);
        if (pair) {
          const start = index++;
          if (!pair.conditions.some(condition => keys.has(json(condition.path)))) continue;
          references.push({
            text: location + ' · ' + generatedRuleSummary(pair, node, editor, this.choices),
            update: paths => {
              const next = makePair(
                pair.effect,
                pair.name,
                pair.conditions.map(condition => ({
                  ...condition,
                  path: paths.get(json(condition.path)) ?? condition.path,
                })),
                pair.editOnly
              );
              const previous = rules.splice(start, 2, ...next);
              editor.clearExpressionText(definition);
              return () => {
                rules.splice(start, 2, ...previous);
                editor.clearExpressionText(definition);
              };
            },
          });
          continue;
        }
        const calculation = calculationStarter(rule, storedPaths);
        if (calculation && isObject(rule['config'])) {
          const config = rule['config'];
          const before = config['template'];
          references.push({
            text: location + ' · Calculated from ' + (calculation.path.at(-1) ?? 'the renamed field'),
            update: paths => {
              config['template'] = calculationFormula(
                paths.get(json(calculation.path)) ?? calculation.path,
                calculation.starter
              );
              editor.clearExpressionText(definition);
              return () => {
                config['template'] = before;
                editor.clearExpressionText(definition);
              };
            },
          });
        } else if (uses.has(node.pointer + '/expressions/' + index)) {
          const summary = authoredRuleSummary(rule, editor, node);
          references.push({
            text: [summary.lead, summary.source, summary.end].join('').trim() + ' · ' + String(rule['name']),
          });
        }
      }
      for (const validator of definition.model?.config?.validators ?? []) {
        const before = validator.requiredWhen;
        const predicates = requiredPredicates(before);
        if (!predicates?.some(predicate => keys.has(json(predicate.sourcePath)))) continue;
        references.push({
          text:
            location +
            ' · Required only when ' +
            describeConditions(
              predicates.map(predicate => ({
                path: predicate.sourcePath,
                comparison: predicate.operator,
                answer: predicate.value,
              })),
              node,
              editor,
              this.choices
            ),
          update: paths => {
            const next = predicates.map(predicate => ({
              ...predicate,
              sourcePath: paths.get(json(predicate.sourcePath)) ?? predicate.sourcePath,
            }));
            validator.requiredWhen = (
              predicates.length === 1 && before && !('all' in before) ? next[0] : { all: next }
            ) as RequiredWhen;
            return () => {
              validator.requiredWhen = before;
            };
          },
        });
      }
    }
    return references;
  }

  private reviewValidatorReferences(
    current: NonNullable<ReturnType<ArrangementContext['current']>>,
    projection: ReturnType<typeof project>
  ): void {
    const previous = new Map(
      current.nodes.map(node => [projection.byDefinition.get(node.definition)?.pointer, node.pointer])
    );
    this.validatorReferences = formValidatorReferences(
      current.draft,
      current.nodes,
      projection.nodes,
      pointer => previous.get(pointer),
      node => this.context.label(node),
      this.context.sharedFields
    );
  }

  get hasBehaviourReferences(): boolean {
    return this.ruleReferences.some(reference => reference.behaviour);
  }

  private checkRenamedPair(projection: ReturnType<typeof project>): void {
    const bindingFor = (version: Node) =>
      formVisibilityBinding(
        version.definition,
        lineage(version.parent).map(item => item.definition)
      );
    const versions = this.renameTogether.map(node => projection.byDefinition.get(node.definition)!);
    const edit = versions.find(version => bindingFor(version)?.mode === 'edit');
    const view = versions.find(version => bindingFor(version)?.mode === 'view');
    const key = edit && bindingFor(edit)?.key;
    if (key && view && !view.definition.model && view.definition.component.class === 'ContentComponent') {
      const config = view.definition.component.config!;
      const path: string[] = JSON.parse(key);
      // The renderer's get helper accepts a Lodash path. Lookup accepts one literal key.
      const template = config['template'];
      const literal =
        typeof template === 'string' && /(?:\{\{\{?~?\s*|\(\s*)lookup\s+formData\s+content(?=\s|[}~)])/u.test(template);
      const value = literal ? path[0] : path.map(part => '[' + JSON.stringify(part) + ']').join('');
      config['content'] = value;
      this.renameContent = { definition: this.renameTogether[versions.indexOf(view)].definition, value };
    }
    this.renameConflict = !key || !view || bindingFor(view)?.key !== key;
  }

  private renameDefinition(definition: Definition, name: string): void {
    definition.name = name;
    if (this.renameTogether.length > 1 && definition.overrides?.replaceName !== undefined) {
      definition.overrides.replaceName = name;
    }
  }

  rename(): void {
    const current = this.context.current();
    const source = this.source;
    const name = this.context.name;
    if (!current || !source || name === undefined) return;
    if (this.renameConflict) {
      this.error = 'Enter a valid field name that is unique in this location.';
      return;
    }
    const definition = source.definition;
    const fields = this.renameTogether.flatMap(node => [node, ...flatten(node.children)]);
    const previous = this.renameTogether.map(({ definition }) => ({
      definition,
      name: definition.name,
      replaceName: definition.overrides?.replaceName,
    }));
    this.commit({
      kind: 'rename',
      focus: definition,
      undoFocus: definition,
      undoControl: 'fc-field-name',
      apply: () => {
        const oldPaths = fields.map(answerPath);
        for (const { definition } of previous) this.renameDefinition(definition, name);
        const viewConfig = this.renameContent?.definition.component.config;
        const previousContent = viewConfig?.['content'];
        if (viewConfig && this.renameContent) viewConfig['content'] = this.renameContent.value;
        const paths = new Map<string, string[]>();
        fields.forEach((node, index) => {
          const path = answerPath(node);
          if (oldPaths[index] && path) paths.set(json(oldPaths[index]), path);
        });
        const undo = this.ruleReferences.flatMap(rule => (rule.update ? [rule.update(paths)] : []));
        undo.push(applyFormValidatorReferences(current.draft, this.validatorReferences));
        return () => {
          if (viewConfig) viewConfig['content'] = previousContent;
          for (const item of previous) {
            item.definition.name = item.name;
            if (item.replaceName !== undefined) item.definition.overrides!.replaceName = item.replaceName;
          }
          undo.forEach(restore => restore());
        };
      },
      message:
        (previous.length > 1 ? 'Renamed both Edit and View versions to ' : 'Renamed field to ') +
        name +
        '.' +
        (this.ruleReferences.some(rule => rule.update)
          ? this.hasBehaviourReferences
            ? ' Updated its references.'
            : ' Updated its rule references.'
          : ''),
      undoMessage: 'Restored the field name and its references.',
    });
  }

  remove(): void {
    const current = this.context.current();
    const source = this.source;
    const location = source && containing(source, true);
    if (!current || !source || !location || source.siblings?.[source.index] !== source.definition) {
      this.error = 'This component is no longer available.';
      return;
    }
    const items = [...source.siblings];
    items.splice(source.index, 1);
    if (emptiesGroup([{ location, items }])) {
      this.error = lastGroupField;
      return;
    }
    const fallback = items[source.index] ?? items[source.index - 1] ?? source.parent?.definition;
    const notes = source.children.length ? [] : this.relatedNotes([source]);
    const label = this.context.label(source);
    const count = this.descendantCount;
    this.commit({
      kind: 'removal',
      focus: fallback,
      undoFocus: source.definition,
      apply: () => {
        const undoLists = writeLists(current.draft, [{ location, items }]);
        const undoValidators = applyFormValidatorReferences(current.draft, this.validatorReferences);
        return () => {
          undoValidators();
          undoLists();
        };
      },
      message: ['Removed ' + label + '.', ...notes].join(' '),
      undoMessage: 'Restored ' + label + (count ? ' (' + count + ')' : '') + '.',
    });
  }

  private async validate(
    projection: ReturnType<typeof project>,
    affected: Array<{ definition: Definition; pointer?: string }>,
    generation: number
  ): Promise<boolean> {
    this.waiting = true;
    this.error = '';
    this.bindingFinding = undefined;
    try {
      const finding = await this.context.preflight(preflight(projection, affected));
      if (this.context.current()?.generation !== generation) {
        this.error = 'The draft changed while this check was running. Try again.';
        return false;
      }
      this.bindingFinding = finding;
      this.error = finding?.message ?? '';
      return !finding;
    } catch {
      this.error = 'ReDBox could not check the answer bindings. Try again or choose another location.';
      return false;
    } finally {
      this.waiting = false;
      this.cdr.markForCheck();
    }
  }

  clearSearch(): void {
    this.query = '';
    this.focus('search');
  }

  close(): void {
    this.modal.nativeElement.close();
    this.context.close();
  }

  private commit(edit: StructureEdit): void {
    this.modal?.nativeElement.close();
    this.context.commit(edit);
  }

  cancel(event: Event): void {
    event.preventDefault();
    if (this.step !== 'name') this.close();
  }

  wrapTab(event: KeyboardEvent): void {
    if (event.key !== 'Tab') return;
    const controls = Array.from(
      this.modal.nativeElement.querySelectorAll<HTMLElement>(
        'button:enabled, input:enabled, select:enabled, textarea:enabled, summary, a[href], [tabindex="0"]'
      )
    ).filter(control => {
      const disclosure = control.closest('details:not([open])');
      return (
        control.tabIndex >= 0 &&
        control.getClientRects().length > 0 &&
        (!disclosure || control === disclosure.querySelector(':scope > summary'))
      );
    });
    const boundary = event.shiftKey ? controls[0] : controls.at(-1);
    if (event.target === boundary || !controls.includes(event.target as HTMLElement)) {
      event.preventDefault();
      (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
    }
  }

  private focus(id: string): void {
    this.cdr.detectChanges();
    this.modal.nativeElement.querySelector<HTMLElement>('#fc-arrange-' + id)?.focus();
  }
}
