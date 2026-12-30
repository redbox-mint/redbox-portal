import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  formArrangementPath,
  inheritPdfVersionAccess,
  invalidFileLimits,
  pdfVersionAccess,
  pdfVersionPath,
  pdfVersionSourceGap,
  pdfVersionSourceKind,
  validatorSharedFields,
  type PdfVersionAccess,
  type PdfVersionKind,
} from '@researchdatabox/sails-ng-common';
import { draftText, isObject, json, type Definition, type Node } from './form-config-draft';
import {
  allowedTypes,
  fileTypeGroups,
  pdfFamilies,
  uploadAttachmentName,
  uploadListed,
} from './form-config-files-inspection';
import { FormConfigSpecialisedEdit, patchConfig, wholeNumber } from './form-config-specialised-edit';

const mib = 1024 ** 2;
const sources = [
  ['dropbox', 'Dropbox'],
  ['googleDrive', 'Google Drive'],
  ['onedrive', 'OneDrive'],
] as const;
const types = Object.entries(fileTypeGroups);
const knownTypes = new Set(types.flatMap(([, aliases]) => aliases));
const preferredTypes: Partial<Record<keyof typeof fileTypeGroups, string>> = { CSV: '.csv' };
const customPdfFamilies = new WeakMap<Definition, Set<string>>();

interface VersionAnswer {
  label: string;
  node: Node;
  kind?: PdfVersionKind;
  access: PdfVersionAccess[];
}

@Component({
  selector: 'form-config-files-edit',
  standalone: true,
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './form-config-files-edit.component.html',
  styleUrl: './form-config-specialised-edit.scss',
})
export class FormConfigFilesEdit extends FormConfigSpecialisedEdit {
  @Input() focusVersion = false;
  readonly sources = sources;
  readonly types = types;
  readonly planFamily = 'rdmp-pdf';
  private restrictions: Record<string, unknown> = {};
  allowed: string[] = [];
  any = true;
  typesEdited = false;
  enabled: unknown[] = [];
  private sourcesEdited = false;
  size = '';
  count = '';
  preSave = false;
  note = '';
  family = this.planFamily;
  recent = '';
  version = false;
  versionSource = '';
  versionSources = new Map<string, { label: string; kind: PdfVersionKind }>();
  private versionAnswers = new Map<string, VersionAnswer>();
  private listAccess?: PdfVersionAccess;
  listed = false;
  attachmentName?: string;
  private initialFamily = this.planFamily;

  get pdf(): boolean {
    return this.node.definition.component.class === 'PDFListComponent';
  }
  protected get settingLabel(): string {
    return this.pdf ? 'PDF history settings' : 'file settings';
  }
  protected override get initialFocus(): string {
    return this.focusVersion ? 'version' : 'source';
  }
  get hasCompanion(): boolean {
    return typeof this.original['companionUrl'] === 'string' && !!this.original['companionUrl'].trim();
  }
  get customTypes(): string[] {
    return this.allowed.filter(type => !knownTypes.has(type.trim().toLowerCase()));
  }
  get families(): Array<[string, string]> {
    return [
      ...pdfFamilies,
      ...[...(customPdfFamilies.get(this.node.definition) ?? [])].map((prefix): [string, string] => [
        prefix,
        'PDFs starting with ' + JSON.stringify(prefix),
      ]),
    ];
  }
  private get initialVersionSource(): string {
    return typeof this.original['versionColumnValueField'] === 'string' ? this.original['versionColumnValueField'] : '';
  }
  get hasVersionSource(): boolean {
    return this.versionSources.has(this.versionSource);
  }
  get unavailableVersionLabel(): string {
    return this.versionAnswers.get(this.versionSource)?.label ?? 'Missing answer';
  }
  private get unavailableAnswer(): VersionAnswer | undefined {
    if (this.versionSource) return this.hasVersionSource ? undefined : this.versionAnswers.get(this.versionSource);
    if (!this.versionSources.size) return [...this.versionAnswers.values()].find(answer => answer.kind === 'Number');
    return undefined;
  }
  get versionHelp(): string {
    const answer = this.unavailableAnswer;
    const gap = answer?.kind && this.listAccess && pdfVersionSourceGap(this.listAccess, answer.access);
    if (this.versionSource && !this.hasVersionSource) {
      return (
        (gap
          ? 'This answer is unavailable because ' + gap.reason + '. '
          : 'This answer cannot supply version values here. ') + 'Choose an available answer or choose None.'
      );
    }
    if (!this.versionSources.size) {
      const modes = this.listAccess?.modes ?? [];
      if (!modes.length) return 'Choose the allowed modes for this PDF list before choosing a version source.';
      const hiddenView =
        'In Edit and View, split the field and choose Hidden number for PDF history. Give both fields the same access.';
      if (gap) {
        const fix = gap.roles
          ? 'Check the allowed and denied roles for both fields and their sections.'
          : gap.mode === 'view' && answer?.node.definition.component.class !== 'ReusableComponent'
            ? hiddenView
            : 'Choose a number that is available in the same modes as the PDF list.';
        return `“${answer?.label}” is unavailable because ${gap.reason}. ${fix}`;
      }
      const add = 'Add a Text input field in the same section and set Input type to Number in Field settings.';
      if (!modes.includes('view')) return add + ' Give both fields the same access in Edit.';
      return add + ' ' + hiddenView + ' Enter the number in Edit or populate it from a workflow.';
    }
    if (!this.hasVersionSource) return 'Choose an answer to enable the version column.';
    return this.versionSources.get(this.versionSource)?.kind === 'List of versions'
      ? 'Enter lists in the order the PDFs were generated.'
      : '';
  }
  get versionSettingsLabel(): string | undefined {
    const answer = this.unavailableAnswer;
    return answer?.kind && answer.label;
  }

  versionOptionLabel(path: string, source: { label: string; kind: PdfVersionKind }): string {
    const label = source.label + ' · ' + source.kind;
    return [...this.versionSources.values()].some(
      other => other !== source && other.label === source.label && other.kind === source.kind
    )
      ? label + ' · ' + path
      : label;
  }

  showVersionSettings(): void {
    const node = this.unavailableAnswer?.node;
    if (!node) return;
    this.closed.emit();
    const shared = node.definition.component.class === 'ReusableComponent';
    const gap =
      this.unavailableAnswer?.kind &&
      this.listAccess &&
      pdfVersionSourceGap(this.listAccess, this.unavailableAnswer.access);
    const split =
      !shared &&
      gap &&
      !gap.roles &&
      gap.mode === 'view' &&
      this.editor.effectiveModes(node.definition.constraints).length === 2;
    this.editor.jump({
      severity: 'warning',
      code: shared ? 'missing-shared-definition' : split ? 'invalid-mode-transform' : 'pdf-version-access',
      pointer:
        node.pointer +
        (shared
          ? '/overrides/reusableFormName'
          : split
            ? '/overrides/formModeClasses/view'
            : '/constraints/allowModes'),
      message: '',
    });
  }

  protected initialise(): void {
    const config = this.original;
    this.restrictions = isObject(config['restrictions']) ? config['restrictions'] : {};
    const allowed = this.restrictions['allowedFileTypes'];
    this.allowed = Array.isArray(allowed) ? allowed.filter(type => typeof type === 'string') : [];
    this.any = allowed == null;
    this.enabled = Array.isArray(config['enabledSources']) ? [...config['enabledSources']] : [];
    this.size = this.restrictions['maxFileSize'] == null ? '' : String(Number(this.restrictions['maxFileSize']) / mib);
    this.count = draftText(this.restrictions['maxNumberOfFiles'] ?? '');
    this.preSave = config['allowUploadWithoutSave'] === true;
    this.note = draftText(config['uppyDashboardNote'] ?? '');
    this.initialFamily = this.family = draftText(config['startsWith'] ?? this.planFamily);
    if (this.pdf && !pdfFamilies.has(this.family)) {
      const seen = customPdfFamilies.get(this.node.definition) ?? new Set<string>();
      seen.add(this.family);
      customPdfFamilies.set(this.node.definition, seen);
    }
    this.recent = draftText(config['recentPdfLimit'] ?? '');
    this.version = config['showVersionColumn'] === true;
    this.versionSource = this.initialVersionSource;
    if (this.pdf) this.findVersionSources();
    else {
      const attachments = this.editor.draft?.attachmentFields;
      if (attachments === undefined || Array.isArray(attachments)) this.attachmentName = uploadAttachmentName(this);
      this.listed = uploadListed(this);
    }
  }

  private findVersionSources(): void {
    const locations = new Map<Node, { path: (string | null)[]; access: PdfVersionAccess }>();
    const add = (
      path: readonly (string | null)[],
      node: Node,
      label: string,
      kind?: PdfVersionKind,
      access?: PdfVersionAccess
    ) => {
      const key = pdfVersionPath(path);
      if (!key) return;
      const answer = this.versionAnswers.get(key) ?? { label, node, kind, access: [] };
      if (kind && !answer.kind) Object.assign(answer, { label, node, kind });
      if (kind && access) answer.access.push(access);
      this.versionAnswers.set(key, answer);
    };
    for (const node of this.editor.allNodes) {
      const parent = node.parent && locations.get(node.parent);
      if (node.parent && !parent) continue;
      const definition = node.definition;
      const name = definition.overrides?.replaceName ?? definition.name;
      const kind = pdfVersionSourceKind(definition);
      const path = formArrangementPath(
        parent?.path ?? [],
        { ...definition, name, model: definition.model ?? kind },
        node.pointer.endsWith('/elementTemplate')
      );
      if (definition.component.class === 'ReusableComponent') {
        const fields = this.editor.sharedFields?.[node.pointer]?.applied ?? [];
        for (const { dataModel, labels, pdfVersionSource } of validatorSharedFields(path, fields)) {
          const label = [this.editor.arrangementLabel(node), ...labels.map(item => this.editor.translate(item))].join(
            ' / '
          );
          add(
            dataModel,
            node,
            label,
            pdfVersionSource?.kind,
            pdfVersionSource && inheritPdfVersionAccess(pdfVersionSource.access, parent?.access)
          );
        }
        continue;
      }
      const access = pdfVersionAccess(definition, parent?.access);
      locations.set(node, { path, access });
      if (name && !node.pointer.endsWith('/elementTemplate')) {
        const answerPath = [...(parent?.path ?? []), name];
        add(answerPath, node, this.editor.arrangementLabel(node), kind, access);
      }
    }
    const required = (this.listAccess = locations.get(this.node)?.access ?? pdfVersionAccess(this.node.definition));
    for (const [path, { label, kind, access }] of this.versionAnswers) {
      if (kind && required.modes.length && !pdfVersionSourceGap(required, access))
        this.versionSources.set(path, { label, kind });
    }
  }

  chooseVersionSource(source: string): void {
    this.versionSource = source;
    if (!this.hasVersionSource) this.version = false;
    this.issue = '';
  }

  checked(aliases: string[]): boolean {
    return !this.any && this.allowed.some(type => aliases.includes(type.trim().toLowerCase()));
  }

  toggleAny(value: boolean): void {
    this.any = value;
    if (value) this.allowed = [];
    this.typesEdited = true;
    this.issue = '';
  }

  toggleType(label: string, aliases: string[], value: boolean): void {
    this.any = false;
    this.allowed = value
      ? [...this.allowed, preferredTypes[label as keyof typeof fileTypeGroups] ?? aliases[0]]
      : this.allowed.filter(type => !aliases.includes(type.trim().toLowerCase()));
    this.typesEdited = true;
    this.issue = '';
  }

  toggleSource(key: string, value: boolean): void {
    this.enabled = value ? [...this.enabled, key] : this.enabled.filter(source => source !== key);
    this.sourcesEdited = true;
    this.issue = '';
  }

  protected proposed() {
    const config = { ...this.original };
    if (this.pdf) {
      const recent = this.recent === '' ? undefined : wholeNumber(this.recent, 1);
      if (this.recent !== '' && recent === undefined)
        return 'Enter a whole number of at least 1, or leave it blank for the default.';
      if (this.family !== this.initialFamily) config['startsWith'] = this.family;
      if (draftText(config['recentPdfLimit'] ?? '') !== this.recent) patchConfig(config, 'recentPdfLimit', recent);
      if (this.versionSource !== this.initialVersionSource)
        patchConfig(config, 'versionColumnValueField', this.versionSource || undefined);
      if (this.version !== (config['showVersionColumn'] === true)) config['showVersionColumn'] = this.version;
      const source = this.versionSources.get(this.versionSource);
      return {
        config,
        summary: [
          (pdfFamilies.get(this.family) ?? 'PDFs starting with ' + JSON.stringify(this.family)) +
            ' attached to the record.',
          'Show the ' + (recent ?? 5) + ' most recent PDFs.',
          ...(source ? ['Read version values from ' + source.label + (/[.!?]$/.test(source.label) ? '' : '.')] : []),
          this.version ? 'Show the version column.' : 'Hide the version column.',
        ],
      };
    }
    const restrictions = { ...this.restrictions };
    if (!this.any && !this.allowed.length) return 'Select a file type or choose Any type.';
    if (this.typesEdited) restrictions['allowedFileTypes'] = this.any ? null : this.allowed;
    const size = this.size === '' ? undefined : Number(this.size) * mib;
    if (size !== undefined && (!Number.isSafeInteger(size) || size < 1))
      return 'Enter a file size greater than zero that resolves to a whole number of bytes.';
    const count = this.count === '' ? undefined : wholeNumber(this.count, 1);
    if (this.count !== '' && count === undefined)
      return 'Enter a whole number of files of at least 1, or leave it blank for the default.';
    if (size !== (this.restrictions['maxFileSize'] ?? undefined)) patchConfig(restrictions, 'maxFileSize', size);
    if (count !== (this.restrictions['maxNumberOfFiles'] ?? undefined))
      patchConfig(restrictions, 'maxNumberOfFiles', count);
    if (json(restrictions) !== json(this.restrictions)) config['restrictions'] = restrictions;
    if (this.sourcesEdited && json(this.enabled) !== json(this.original['enabledSources'] ?? []))
      config['enabledSources'] = this.enabled;
    if (this.preSave !== (this.original['allowUploadWithoutSave'] === true))
      config['allowUploadWithoutSave'] = this.preSave;
    if (this.note !== draftText(this.original['uppyDashboardNote'] ?? '')) config['uppyDashboardNote'] = this.note;
    const issue = invalidFileLimits(config, false)[0];
    if (issue) return issue.message;
    const attachments = this.editor.draft?.attachmentFields ?? [];
    const attachmentFields =
      this.attachmentName && this.listed !== uploadListed(this)
        ? this.listed
          ? [...attachments, this.attachmentName]
          : attachments.filter(name => name !== this.attachmentName)
        : undefined;
    return {
      config,
      attachmentFields,
      summary: [
        this.any ? 'Accept any file type.' : 'Accept ' + allowedTypes(this.allowed) + '.',
        size === undefined ? 'Use the default file size limit.' : 'Allow up to ' + this.size + ' MiB per file.',
        count === undefined ? 'Use the default file count limit.' : 'Allow up to ' + count + ' files.',
        this.preSave ? 'Allow uploads before or after the first save.' : 'Allow uploads after the first save.',
        'Choose files from ' +
          [
            'Device',
            ...sources.filter(([key]) => this.hasCompanion && this.enabled.includes(key)).map(([, label]) => label),
          ].join(', ') +
          '.',
        this.listed
          ? 'Uploads will be attached to this record.'
          : 'Uploads from this field won’t be attached to this record.',
      ],
    };
  }
}
