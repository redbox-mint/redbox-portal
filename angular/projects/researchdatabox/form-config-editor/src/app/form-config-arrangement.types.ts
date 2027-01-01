import type { BuilderEditor } from './form-config-rule-builder.component';
import type { ArrangementPreflight } from '@researchdatabox/sails-ng-common';
import type { ComponentCatalogItem, Finding, FormCheck } from './form-config-api.service';
import type { Definition, Draft, Node } from './form-config-draft';

export type ArrangementAction = 'root' | 'below' | 'inside' | 'move' | 'remove' | 'duplicate' | 'rename';

export interface StructureEdit {
  kind:
    | 'add'
    | 'move'
    | 'removal'
    | 'repair'
    | 'choice conversion'
    | 'rule'
    | 'Required condition'
    | 'rename'
    | 'settings change'
    | 'Edit and View change'
    | 'form validator change';
  apply(): () => void;
  focus?: Definition;
  undoFocus?: Definition;
  undoControl?: string;
  quietSelection?: boolean;
  message: string;
  undoMessage: string;
}

export interface ArrangementContext {
  action: ArrangementAction;
  source?: Definition;
  name?: string;
  ruleEditor: BuilderEditor;
  catalog: ComponentCatalogItem[];
  sharedFields?: FormCheck['sharedFields'];
  reusableFields?: import('./form-config-api.service').FormCatalog['reusableFields'];
  formName: string;
  current(): { draft: Draft; nodes: Node[]; generation: number } | undefined;
  label(node: Node): string;
  translate(label: string): string;
  access(node: Node): string;
  linkedVersions?(node: Node): Array<{ node: Node }>;
  counterparts(node: Node): Array<{ node: Node; mode: string }>;
  preflight(request: ArrangementPreflight): Promise<Finding | undefined>;
  commit(edit: StructureEdit): void;
  close(): void;
}
