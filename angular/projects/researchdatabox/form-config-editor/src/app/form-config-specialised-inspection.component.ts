import {
  afterNextRender,
  Injector,
  ChangeDetectorRef,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  Input,
  OnChanges,
  SimpleChanges,
} from '@angular/core';
import type { Finding, Presentations } from './form-config-api.service';
import { type Node } from './form-config-draft';
import type { FormConfigEditorComponent } from './form-config-editor.component';
import { selectJsonValue } from './form-config-json-location';
import { FormConfigInspectionRaw } from './form-config-inspection-raw.component';
import { FormConfigLookupEdit } from './form-config-lookup-edit.component';
import { FormConfigModePair } from './form-config-mode-pair.component';
import { FormConfigFilesEdit } from './form-config-files-edit.component';

interface SummaryRow {
  label: string;
  value: string;
  note?: string;
  rules?: Node;
}

export interface InspectionSection {
  title?: string;
  rows?: SummaryRow[];
  items?: string[];
  itemsTitle?: string;
  detail?: string;
  pointer?: string;
}

export interface Inspection {
  sections: InspectionSection[];
  note?: string;
  rawLabel?: string;
}

export interface InspectionContext {
  node: Node;
  editor: FormConfigEditorComponent;
}

const inspectors: Record<string, () => Promise<{ inspect: (context: InspectionContext) => Inspection }>> = {
  'Suggestions and stored answer': () => import('./form-config-lookup-inspection'),
  'Shared fields': () => import('./form-config-shared-inspection'),
  'File settings': () => import('./form-config-files-inspection'),
  'PDF history settings': () => import('./form-config-files-inspection'),
  'Edit and View': () => import('./form-config-versions-inspection'),
};

@Component({
  selector: 'form-config-specialised-inspection',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [FormConfigInspectionRaw, FormConfigLookupEdit, FormConfigFilesEdit, FormConfigModePair],
  templateUrl: './form-config-specialised-inspection.component.html',
  styleUrl: './form-config-specialised-inspection.component.scss',
})
export class FormConfigSpecialisedInspection implements OnChanges {
  @Input({ required: true }) node!: Node;
  @Input({ required: true }) editor!: FormConfigEditorComponent;
  @Input({ required: true }) title!: string;
  @Input({ required: true }) location!: string;
  @Input() sharedFields?: unknown;
  @Input() stage?: unknown;
  @Input() presentations?: Presentations;
  @Input() jump?: Finding;
  private readonly injector = inject(Injector);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly host: ElementRef<HTMLElement> = inject(ElementRef);
  private request = 0;
  private inspect?: (context: InspectionContext) => Inspection;
  inspection?: Inspection;
  failed = false;
  editing = false;
  focusVersion = false;

  get editLabel(): string | undefined {
    return this.title === 'Suggestions and stored answer'
      ? 'Edit lookup settings'
      : this.title === 'File settings'
        ? 'Edit file settings'
        : this.title === 'PDF history settings'
          ? 'Edit PDF history settings'
          : undefined;
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['title'] || (changes['node'] && changes['node'].previousValue?.definition !== this.node.definition))
      this.editing = false;
    if (changes['title'] || (changes['node'] && changes['node'].previousValue?.pointer !== this.node.pointer)) {
      this.inspect = undefined;
      this.inspection = undefined;
    }
    void this.load();
  }

  closeEditor(): void {
    if (this.inspect) this.inspection = this.inspect(this);
    this.editing = false;
    this.focusVersion = false;
    this.editor.focusElement(this.location + '-edit', { defer: true, location: true });
  }

  get problems() {
    const codes = (
      {
        'Suggestions and stored answer': [
          'missing-lookup-source',
          'required-choice-without-choices',
          'invalid-lookup-mapping',
          'invalid-lookup-option',
          'invalid-lookup-options',
          'empty-option-value',
          'lookup-suggestions-unreachable',
          'lookup-search-unverified',
          'lookup-shape-view-template',
        ],
        'Shared fields': ['missing-shared-definition', 'duplicate-projected-field-name'],
        'File settings': ['invalid-file-limit', 'unlisted-file-upload'],
        'PDF history settings': ['invalid-file-limit', 'invalid-pdf-version-source'],
        'Edit and View': ['broken-edit-view-pair', 'invalid-mode-transform', 'lookup-shape-view-template'],
      } as Record<string, string[]>
    )[this.title];
    return this.editor.groupedFindings(
      [this.node, ...this.editor.inspectionVersions(this.node).map(version => version.node)]
        .flatMap(node => this.editor.nodeFindings(node))
        .filter(finding => codes.includes(finding.code))
    );
  }

  showLocation(finding: Finding): void {
    if (finding.code === 'invalid-pdf-version-source' && this.title === 'PDF history settings') {
      this.focusVersion = true;
      if (this.editing) this.editor.focusElement(this.location + '-edit-version', { location: true });
      else this.editing = true;
      return;
    }
    if (finding.code === 'unlisted-file-upload') {
      this.editing = true;
      return;
    }
    if (finding.code === 'lookup-shape-view-template') {
      this.editor.jump({ ...finding, code: 'invalid-mode-transform' });
      return;
    }
    if (finding.code === 'missing-lookup-source' && !finding.pointer.startsWith(this.node.pointer + '/')) {
      this.editor.jump(finding);
      return;
    }
    const inspector = this.inspection;
    if (!inspector) return;
    const mode = finding.pointer.split('/formModeClasses/')[1]?.split('/')[0];
    const index = inspector.sections.findIndex(
      section =>
        section.pointer &&
        finding.pointer.startsWith(section.pointer) &&
        (!mode || section.title?.toLowerCase() === mode)
    );
    const id = this.location + '-raw' + (index < 0 ? '' : '-' + index);
    const input = this.host.nativeElement.querySelector('#' + id);
    if (!input) return;
    for (let parent = input.parentElement; parent && parent !== this.host.nativeElement; parent = parent.parentElement)
      if (parent instanceof HTMLDetailsElement) parent.open = true;
    this.editor.focusElement(id, {
      location: true,
      onFocus: element => {
        const pointer = inspector.sections[index]?.pointer ?? this.node.pointer;
        selectJsonValue(element as HTMLTextAreaElement, finding.pointer.slice(pointer.length));
      },
    });
  }

  async load(): Promise<void> {
    const request = ++this.request;
    this.failed = false;
    try {
      const { inspect } = await inspectors[this.title]();
      if (request === this.request) {
        this.inspect = inspect;
        this.inspection = inspect(this);
        const jump = this.jump;
        if (
          jump &&
          (this.title === 'Edit and View') === jump.pointer.includes('/formModeClasses/') &&
          jump.pointer.startsWith(this.node.pointer + '/')
        ) {
          afterNextRender(
            () => {
              if (request !== this.request || this.jump !== jump || this.editor.inspectionJump !== jump) return;
              this.editor.inspectionJump = undefined;
              this.showLocation(jump);
            },
            { injector: this.injector }
          );
        }
      }
    } catch {
      if (request === this.request) this.failed = true;
    } finally {
      this.cdr.markForCheck();
    }
  }
}
