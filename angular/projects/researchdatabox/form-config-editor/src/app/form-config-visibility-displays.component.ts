import { ChangeDetectionStrategy, Component, Input, type OnChanges } from '@angular/core';
import {
  formVisibilityAccess,
  formVisibilityConflict,
  oppositeVisibilityVersions,
  widensFormVisibility,
} from '@researchdatabox/sails-ng-common';
import type { Node } from './form-config-draft';
import type { FormConfigEditorComponent, VisibilityDisplay } from './form-config-editor.component';

interface Display {
  node: Node;
  label: string;
  location: string;
  version?: string;
  access: string;
  projected: string;
  differs: boolean;
  canApply: boolean;
  widens: boolean;
  widensSelected: boolean;
}

@Component({
  selector: 'form-config-visibility-displays',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './form-config-visibility-displays.component.html',
})
export class FormConfigVisibilityDisplays implements OnChanges {
  @Input({ required: true }) node!: Node;
  @Input({ required: true }) editor!: Pick<
    FormConfigEditorComponent,
    | 'accessSummary'
    | 'arrangementLabel'
    | 'effectiveModes'
    | 'projectedAccessSummary'
    | 'projectedVisibility'
    | 'selectVisibilityCounterpart'
    | 'staticHidden'
    | 'structureUndo'
    | 'syncVisibility'
    | 'undoStructure'
    | 'visibilityCounterparts'
    | 'visibilityDisplay'
    | 'visibilityLocation'
    | 'visibilityVersionLabel'
  >;

  displays: Display[] = [];
  inherited: string[] = [];
  private counterparts: VisibilityDisplay[] = [];

  ngOnChanges(): void {
    const { node, editor } = this;
    this.inherited = [];
    for (let parent = node.parent; parent; parent = parent.parent) {
      const constraints = parent.definition.constraints;
      const auth = constraints?.authorization;
      if (
        editor.staticHidden(parent) ||
        editor.effectiveModes(constraints).length < 2 ||
        auth?.allowRoles?.length ||
        auth?.denyRoles?.length
      )
        this.inherited.unshift(editor.arrangementLabel(parent));
    }
    this.counterparts = editor.visibilityCounterparts(node);
    const source = editor.visibilityDisplay(node);
    if (!source) {
      this.displays = [];
      return;
    }
    const access = (display: Node, from?: Node) => {
      const path = [];
      for (let current: Node | undefined = display; current; current = current.parent)
        path.push(
          current === display && from
            ? { ...current.definition, constraints: editor.projectedVisibility(from, current) }
            : current.definition
        );
      return formVisibilityAccess(path);
    };
    const selected = { ...source, access: access(node) };
    this.displays = this.counterparts.map(other => ({
      node: other.node,
      label: editor.visibilityVersionLabel(other.node, other.mode),
      version: oppositeVisibilityVersions(source.mode, other.mode) ? other.mode : undefined,
      location: editor.visibilityLocation(other.node.parent),
      access: editor.accessSummary(other.node),
      projected: editor.projectedAccessSummary(node, other.node),
      differs: formVisibilityConflict(selected, { ...other, access: access(other.node) }),
      canApply: source.rules !== other.rules,
      widens: widensFormVisibility(access(other.node), access(other.node, node)),
      widensSelected: widensFormVisibility(selected.access, access(node, other.node)),
    }));
  }

  applyRules(from?: Node): void {
    if (from) {
      const selected = this.editor.visibilityDisplay(this.node);
      if (selected) this.editor.syncVisibility(from, [selected], this.node);
    } else this.editor.syncVisibility(this.node, this.counterparts);
  }

  get canUndo(): boolean {
    const undo = this.editor.structureUndo;
    return undo?.kind === 'visibility' && undo.definition === this.node.definition;
  }

  get versionsOnly(): boolean {
    return this.displays.every(display => display.version);
  }

  get canApply(): boolean {
    return this.displays.some(display => display.canApply);
  }

  get differs(): boolean {
    return this.displays.some(display => display.differs);
  }
}
