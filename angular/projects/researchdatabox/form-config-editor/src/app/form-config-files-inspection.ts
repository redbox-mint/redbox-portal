import { draftText } from './form-config-draft';
import { inspectFiles } from '@researchdatabox/sails-ng-common';
import type { Inspection, InspectionContext } from './form-config-specialised-inspection.component';

export const fileTypeGroups = {
  PDF: ['application/pdf', '.pdf'],
  CSV: ['text/csv', 'application/csv', '.csv'],
  Text: ['text/plain', '.txt'],
  Word: [
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.doc',
    '.docx',
  ],
  Excel: [
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.xls',
    '.xlsx',
  ],
  PowerPoint: [
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.ppt',
    '.pptx',
  ],
  JSON: ['application/json', '.json'],
  XML: ['application/xml', 'text/xml', '.xml'],
  ZIP: ['application/zip', 'application/x-zip-compressed', '.zip'],
  JPEG: ['image/jpeg', '.jpg', '.jpeg'],
  PNG: ['image/png', '.png'],
  GIF: ['image/gif', '.gif'],
  TIFF: ['image/tiff', '.tif', '.tiff'],
  Images: ['image/*'],
  Audio: ['audio/*'],
  Video: ['video/*'],
};
export const pdfFamilies = new Map([
  ['rdmp-pdf', 'Plan PDFs'],
  ['publication-pdf', 'Publication PDFs'],
  ['dataPublication-pdf', 'Data publication PDFs'],
  ['dataset-pdf', 'Dataset PDFs'],
]);
const fileTypeNames = new Map(
  Object.entries(fileTypeGroups).flatMap(([label, types]) => types.map(type => [type, label] as const))
);

export function allowedTypes(types: unknown): string {
  if (types == null) return 'Any type';
  if (!Array.isArray(types) || !types.length || !types.every(type => typeof type === 'string' && type.trim()))
    return 'See Advanced';
  return types.map(type => fileTypeNames.get(type.trim().toLowerCase()) ?? type).join(', ');
}

function size(bytes: number): string {
  for (const [unit, divisor] of [
    ['GiB', 1024 ** 3],
    ['MiB', 1024 ** 2],
    ['KiB', 1024],
  ] as const) {
    if (bytes >= divisor) {
      const amount = bytes / divisor;
      return Number.isInteger(amount) ? amount + ' ' + unit : bytes.toLocaleString() + ' bytes';
    }
  }
  return bytes.toLocaleString() + ' bytes';
}

export function inspect({ node, editor }: InspectionContext): Inspection {
  const config = node.definition.component.config ?? {};
  const settings = inspectFiles(config, node.definition.component.class === 'PDFListComponent');
  if (!settings.limits) {
    const prefix = draftText(settings.family);
    return {
      rawLabel: 'PDF history field JSON',
      sections: [
        {
          rows: [
            { label: 'PDF family', value: pdfFamilies.get(prefix) ?? 'PDFs starting with ' + JSON.stringify(prefix) },
            { label: 'Recent files shown', value: draftText(settings.recent) },
            { label: 'Version column', value: settings.version },
            ...(settings.counter ? [{ label: 'Version counter', value: settings.counter }] : []),
            { label: 'Source and storage', value: 'Generated PDFs attached to the record' },
            { label: 'Access', value: editor.accessSummary(node) },
          ],
        },
      ],
    };
  }
  const pickerNote = editor.translate(draftText(config['uppyDashboardNote'] ?? '@form-file-upload-max-size'));
  const listed = uploadListed({ node, editor });
  return {
    rawLabel: 'Upload field JSON',
    note: 'These limits apply to the file picker.',
    sections: [
      {
        rows: [
          { label: 'Allowed types', value: allowedTypes(settings.types) },
          ...settings.limits
            .filter(
              limit => limit.value != null || (limit.label.startsWith('Maximum') && !limit.label.includes('combined'))
            )
            .map(({ label, value, bytes }) => ({
              label,
              value:
                value == null
                  ? label === 'Maximum file size'
                    ? 'Uses the portal default (1 GB per file)'
                    : 'Uses the picker default'
                  : typeof value === 'number' && value >= 0
                    ? bytes
                      ? size(value)
                      : String(value)
                    : 'See Advanced',
            })),
          { label: 'Upload starts', value: settings.timing },
          { label: 'Sources', value: settings.sources.join(', ') },
          ...(pickerNote ? [{ label: 'Message in the upload picker', value: pickerNote }] : []),
          ...(settings.inactiveSources.length
            ? [
                {
                  label: 'Cloud sources unavailable',
                  value:
                    new Intl.ListFormat('en').format(settings.inactiveSources) +
                    (settings.inactiveSources.length === 1 ? ' needs' : ' need') +
                    ' a server connection for cloud uploads.',
                },
              ]
            : []),
          {
            label: 'Storage',
            value: listed
              ? 'Record attachments. The portal links pending files to the record on save.'
              : 'Files uploaded here won’t be attached to the record.',
          },
          { label: 'Access', value: editor.accessSummary(node) },
        ],
      },
    ],
  };
}

export function uploadListed({ node, editor }: InspectionContext): boolean {
  const storedName = uploadAttachmentName({ node, editor });
  return (
    !!storedName && Array.isArray(editor.draft?.attachmentFields) && editor.draft.attachmentFields.includes(storedName)
  );
}

export function uploadAttachmentName({ node, editor }: InspectionContext): string | undefined {
  const storedName = node.definition.overrides?.replaceName ?? node.definition.name;
  const nested =
    (node.parent && editor.previewAnswerPointer(node.parent) !== '/') ||
    editor.lineage(node).some(part => part.pointer.endsWith('/elementTemplate'));
  return nested ? undefined : storedName || undefined;
}
