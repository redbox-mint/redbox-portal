import {
  formArrangementPath,
  formVisibilityBinding,
  validFormFieldName,
  type ArrangementPreflight,
  type ArrangementSlot,
} from '@researchdatabox/sails-ng-common';
import type { ComponentCatalogItem, RuleIndex } from './form-config-api.service';
import {
  flatten,
  isObject,
  outline,
  pointerKey,
  readPointer,
  type Definition,
  type Draft,
  type Node,
} from './form-config-draft';

export interface Location {
  slot: ArrangementSlot;
  owner?: Node;
  after?: Definition;
}

export interface ListChange {
  location: Location;
  items: Definition[];
}

const supportedContainers: Partial<Record<string, Exclude<ArrangementSlot, 'root'>>> = {
  TabComponent: 'tabs',
  AccordionComponent: 'panels',
  GroupComponent: 'componentDefinitions',
  TabContentComponent: 'componentDefinitions',
  AccordionPanelComponent: 'componentDefinitions',
};

export function lineage(node?: Node): Node[] {
  const path: Node[] = [];
  for (let item = node; item; item = item.parent) path.unshift(item);
  return path;
}

function editable(node?: Node): boolean {
  return lineage(node).every(
    item => !['ReusableComponent', 'QuestionTreeComponent'].includes(item.definition.component.class)
  );
}

export function inside(node: Node): Location | undefined {
  const type = node.definition.component.class;
  const slot = Object.hasOwn(supportedContainers, type) && supportedContainers[type];
  return slot && editable(node) ? { slot, owner: node } : undefined;
}

export function containing(node: Node, removal = false): Location | undefined {
  if (!node.siblings || (!removal && !editable(node.parent))) return undefined;
  if (!node.parent) return { slot: 'root' };
  const slot = node.pointer.split('/').at(-2);
  return slot === 'tabs' || slot === 'panels' || slot === 'componentDefinitions'
    ? { slot, owner: node.parent }
    : undefined;
}

export function siblings(draft: Draft, location: Location): Definition[] {
  if (location.slot === 'root') return draft.componentDefinitions;
  return location.owner?.definition.component.config?.[location.slot] ?? [];
}

export function paths(
  nodes: Node[],
  catalog: readonly ComponentCatalogItem[],
  rename?: { definition: Definition; name: string }
): Map<Node, { path: string | undefined; modes: string[] }> {
  const defaults = new Map(catalog.map(item => [item.componentClass, item.modelClass]));
  const results = new Map<Node, { path: string | undefined; modes: string[] }>();
  const segments = new Map<Node | undefined, (string | null)[]>();
  for (const node of nodes) {
    const definition = node.definition;
    const model = definition.model ?? defaults.get(definition.component.class);
    const next = formArrangementPath(
      segments.get(node.parent) ?? [],
      {
        ...definition,
        model,
        name: definition.overrides?.replaceName ?? (rename?.definition === definition ? rename.name : definition.name),
      },
      node.pointer.endsWith('/elementTemplate')
    );
    segments.set(node, next);
    const { allowModes, denyModes } = definition.constraints ?? {};
    const modes = (node.parent ? (results.get(node.parent)?.modes ?? []) : ['edit', 'view']).filter(
      mode => (!allowModes?.length || allowModes.includes(mode)) && !denyModes?.includes(mode)
    );
    const display =
      !model &&
      formVisibilityBinding(
        definition,
        lineage(node.parent).map(item => item.definition)
      );
    const path =
      model || (definition.name && definition.component.class === 'GroupComponent')
        ? JSON.stringify(next)
        : display
          ? display.key
          : undefined;
    results.set(node, { path, modes });
  }
  return results;
}

export function nameBase(label: string, translated: string): string {
  const text = label.startsWith('@') ? translated || label.slice(1).split(/[:.]/).at(-1) || '' : label;
  const name = text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu)
    ?.join('_');
  return validFormFieldName(name) ? name : 'field';
}

export function bindingCollision(
  draft: Draft,
  nodes: Node[],
  location: Location,
  definition: Definition,
  catalog: readonly ComponentCatalogItem[]
): boolean {
  if (!definition.model) return false;
  const { nodes: proposed } = project(draft, nodes, [
    {
      location,
      items: [...siblings(draft, location), definition],
    },
  ]);
  const bindings = paths(proposed, catalog);
  const added = proposed.find(node => node.definition === definition)!;
  const binding = bindings.get(added)!;
  return [...bindings].some(
    ([node, other]) =>
      node !== added &&
      binding.path &&
      binding.path === other.path &&
      binding.modes.some(mode => other.modes.includes(mode))
  );
}

export function moveChanges(
  draft: Draft,
  sources: Node[],
  destination: Location,
  before?: Definition
): ListChange[] | undefined {
  const changes: ListChange[] = [];
  const at = (location: Location) => {
    const prior = changes.find(
      change => change.location.owner === location.owner && change.location.slot === location.slot
    );
    if (prior) return prior.items;
    const items = [...siblings(draft, location)];
    changes.push({ location, items });
    return items;
  };
  for (const source of sources) {
    const location = containing(source);
    if (!location || !editable(source) || lineage(destination.owner).includes(source)) return undefined;
    const items = at(location);
    const index = items.indexOf(source.definition);
    if (index < 0) return undefined;
    items.splice(index, 1);
  }
  const items = at(destination);
  const index = before ? items.indexOf(before) : items.length;
  if (index < 0) return undefined;
  items.splice(index, 0, ...sources.map(source => source.definition));
  return changes;
}

/** Apply list changes without replacing the live arrays or any existing definitions. */
export function writeLists(draft: Draft, changes: ListChange[]): () => void {
  const inverse = changes.map(({ location, items }) => {
    const { owner, slot } = location;
    const oldConfig = owner?.definition.component.config;
    if (slot === 'root' || oldConfig?.[slot]) {
      const list = siblings(draft, location);
      const previous = list.splice(0, list.length, ...items);
      return () => list.splice(0, list.length, ...previous);
    }
    const component = owner!.definition.component;
    const config = (component.config ??= {});
    config[slot] = [...items];
    return () => {
      if (oldConfig) delete oldConfig[slot];
      else delete component.config;
    };
  });
  return () => inverse.reverse().forEach(undo => undo());
}

export function project(draft: Draft, nodes: Node[], changes: ListChange[]) {
  const candidate = structuredClone(draft);
  const clones = new Map(flatten(outline(candidate.componentDefinitions)).map(node => [node.pointer, node]));
  const copies = new Map(nodes.map(node => [node.definition, clones.get(node.pointer)!.definition]));
  const originals = new Map([...copies].map(([original, copy]) => [copy, original]));
  const cloneChanges = changes.map(({ location, items }) => ({
    location: { slot: location.slot, owner: location.owner && clones.get(location.owner.pointer) },
    items: items.map(item => copies.get(item) ?? item),
  }));
  writeLists(candidate, cloneChanges);
  const next = flatten(outline(candidate.componentDefinitions));
  const byDefinition = new Map(next.map(node => [originals.get(node.definition) ?? node.definition, node]));
  return { candidate, nodes: next, byDefinition };
}

export const answerPathChange = 'Changes where answers are stored.';

export function changedAnswerPath(before?: string, after?: string): string | undefined {
  if (!before || !after || before === after) return undefined;
  const display = (path: string) =>
    (JSON.parse(path) as Array<string | null>).map(part => part ?? '[item]').join(' / ');
  return display(before) + ' → ' + display(after);
}

export function emptiesGroup(changes: readonly ListChange[]): boolean {
  return changes.some(
    ({ location, items }) => location.owner?.definition.component.class === 'GroupComponent' && !items.length
  );
}

export function checkMove(
  nodes: Node[],
  affected: Node[],
  projection: ReturnType<typeof project>,
  catalog: readonly ComponentCatalogItem[],
  allowPathChange = false
): string | undefined {
  const previous = paths(nodes, catalog);
  const current = paths(projection.nodes, catalog);
  const overlap = (left: string[], right: string[]) => left.some(mode => right.includes(mode));
  const original = new Map(nodes.map(node => [node.definition, node]));
  for (const source of affected) {
    const moved = projection.byDefinition.get(source.definition);
    if (!moved) return 'The source or destination is no longer available.';
    const old = previous.get(source)!;
    const next = current.get(moved)!;
    if (!next.modes.length && old.modes.length) {
      const mode = old.modes.length === 2 ? 'both Edit and View' : old.modes[0] === 'edit' ? 'Edit' : 'View';
      return 'This component would be unavailable in ' + mode + '.';
    }
  }
  for (const source of affected) {
    const moved = projection.byDefinition.get(source.definition)!;
    const old = previous.get(source)!;
    const next = current.get(moved)!;
    if (
      old.path !== next.path &&
      (!allowPathChange ||
        !old.path ||
        !next.path ||
        source.pointer.includes('/elementTemplate') ||
        moved.pointer.includes('/elementTemplate'))
    )
      return answerPathChange;
    for (const [definition, other] of projection.byDefinition) {
      if (other === moved || !overlap(next.modes, current.get(other)!.modes)) continue;
      const oldOther = original.get(definition);
      const oldBinding = oldOther && previous.get(oldOther);
      const sameName =
        !!moved.siblings && other.definition.name === moved.definition.name && other.siblings === moved.siblings;
      const sameBinding = next.path !== undefined && next.path === current.get(other)!.path;
      if (!sameName && !sameBinding) continue;
      if (
        (sameName && oldOther?.siblings !== source.siblings) ||
        (sameBinding && oldBinding?.path !== old.path) ||
        !oldBinding ||
        !overlap(old.modes, oldBinding.modes)
      ) {
        return sameName
          ? 'A field with this name already appears here in the same form mode.'
          : 'An existing field already uses this answer path in the same form mode.';
      }
    }
  }
  return undefined;
}

export function serverPreflightNeeded(nodes: Node[]): boolean {
  return nodes.some(
    ({ definition }) =>
      definition.component.class === 'ReusableComponent' ||
      definition.overrides?.reusableFormName !== undefined ||
      definition.overrides?.replaceName !== undefined ||
      definition.overrides?.formModeClasses !== undefined
  );
}

export function preflight(
  projection: ReturnType<typeof project>,
  affected: Array<{ definition: Definition; pointer?: string }>
): ArrangementPreflight {
  return {
    candidate: projection.candidate,
    affected: affected.map(({ definition, pointer }) => ({
      before: pointer,
      after: projection.byDefinition.get(definition)!.pointer,
    })),
  };
}

export function behaviourRelocations(
  draft: Draft,
  rules: RuleIndex | undefined,
  nodes: Node[],
  moved: Node[],
  destination: (node: Node) => string,
  remove = false
): Array<{ text: string; behaviour: true; update?: () => () => void }> {
  const result = new Map<string, { text: string; behaviour: true; update?: () => () => void }>();
  const unique = (path: string) =>
    Object.values(rules?.sources ?? {}).filter(
      source => !source.repeatable && (source.event === path || source.layout === path)
    ).length === 1;
  const projectedCounts = new Map<string, number>();
  for (const node of nodes) {
    const path = destination(node);
    if (path) projectedCounts.set(path, (projectedCounts.get(path) ?? 0) + 1);
  }
  for (const node of moved) {
    const source = rules?.sources[node.pointer];
    if (!source || source.repeatable) continue;
    const next = destination(node);
    for (const reference of rules?.behaviours?.uses[node.pointer] ?? []) {
      const last = reference.pointer.lastIndexOf('/');
      const owner = readPointer(draft, reference.pointer.slice(0, last));
      const key = reference.pointer.slice(last + 1);
      const value = isObject(owner) ? owner[key] : undefined;
      let replacement: string | undefined;
      if (
        !remove &&
        next &&
        projectedCounts.get(next) === 1 &&
        typeof value === 'string' &&
        reference.relation !== 'Reads answer'
      ) {
        const [path, suffix] = value.split('::');
        if ((path === source.event || path === source.layout) && unique(path)) {
          const replacementPath = path === source.layout ? next + '-layout' : next;
          if (replacementPath !== path) replacement = suffix ? replacementPath + '::' + suffix : replacementPath;
        }
      }
      const after = replacement;
      const update =
        after && isObject(owner)
          ? () => {
              owner[key] = after;
              return () => {
                owner[key] = value;
              };
            }
          : undefined;
      result.set(reference.pointer, {
        text: reference.name + ' · ' + reference.relation,
        behaviour: true,
        update: update || undefined,
      });
    }
  }
  return [...result.values()];
}

export function behaviourComponentPath(node: Node, rename?: { definition: Definition; name: string }): string {
  if (node.pointer.includes('/elementTemplate')) return '';
  return (
    '/' +
    lineage(node)
      .flatMap(({ definition }) => {
        const name =
          definition.overrides?.replaceName ??
          (rename && definition === rename.definition ? rename.name : definition.name);
        return name ? [pointerKey(name)] : [];
      })
      .join('/')
  );
}

export function references(draft: Draft, nodes: Node[], affected: Node[], label: (node: Node) => string): string[] {
  const affectedPaths = new Set(
    affected.map(
      node =>
        '/' +
        lineage(node)
          .flatMap(item => (item.definition.name ? [pointerKey(item.definition.name)] : []))
          .join('/')
    )
  );
  const found = new Set<string>();
  function scan(value: unknown, description: string): void {
    if (!isObject(value) && !Array.isArray(value)) return;
    for (const [key, child] of Object.entries(value)) {
      if (
        typeof child === 'string' &&
        ['condition', 'source', 'target', 'path', 'field'].includes(key) &&
        affectedPaths.has(child.split('::')[0])
      )
        found.add(description);
      else if (typeof child === 'object') scan(child, description);
    }
  }
  scan((draft as Draft & { expressions?: unknown }).expressions, 'Form expressions');
  for (const node of nodes) scan(node.definition.expressions, 'Expressions on ' + label(node));
  return [...found];
}
