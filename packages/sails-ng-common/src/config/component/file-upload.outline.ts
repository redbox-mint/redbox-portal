import {
  FieldComponentConfigFrameKindType,
  FieldComponentConfigKindType,
  FieldComponentDefinitionFrameKindType,
  FieldComponentDefinitionKindType,
  FieldModelConfigFrameKindType,
  FieldModelConfigKindType,
  FieldModelDefinitionFrameKindType,
  FieldModelDefinitionKindType,
  FormComponentDefinitionFrameKindType,
  FormComponentDefinitionKindType,
} from '../shared.outline.js';
import {
  FieldComponentConfigFrame,
  FieldComponentConfigOutline,
  FieldComponentDefinitionFrame,
  FieldComponentDefinitionOutline,
} from '../field-component.outline.js';
import {
  FieldModelConfigFrame,
  FieldModelConfigOutline,
  FieldModelDefinitionFrame,
  FieldModelDefinitionOutline,
} from '../field-model.outline.js';
import { FormComponentDefinitionFrame, FormComponentDefinitionOutline } from '../form-component.outline.js';
import { AvailableFieldLayoutDefinitionFrames, AvailableFieldLayoutDefinitionOutlines } from '../dictionary.outline.js';

/* File Upload Component */
export const FileUploadComponentName = 'FileUploadComponent' as const;
export type FileUploadComponentNameType = typeof FileUploadComponentName;

export type FileUploadSourceType = 'dropbox' | 'googleDrive' | 'onedrive';

export interface FileUploadAttachmentValue {
  type: 'attachment';
  /** Stable logical identity used to reconcile save completion. */
  attachmentId?: string;
  location: string;
  uploadUrl: string;
  fileId: string;
  name: string;
  mimeType?: string;
  notes?: string;
  size?: number;
  pending?: boolean;
}

export type FileUploadModelValueType = FileUploadAttachmentValue[];

export interface FileUploadRestrictions extends Record<string, unknown> {
  minFileSize?: number | null;
  maxFileSize?: number | null;
  maxTotalFileSize?: number | null;
  minNumberOfFiles?: number | null;
  maxNumberOfFiles?: number | null;
  allowedFileTypes?: string[] | null;
  requiredMetaFields?: string[];
}

export interface FileUploadFieldComponentConfigFrame extends FieldComponentConfigFrame {
  restrictions?: FileUploadRestrictions;
  enabledSources?: FileUploadSourceType[];
  companionUrl?: string;
  allowUploadWithoutSave?: boolean;
  uppyDashboardNote?: string;
  tusHeaders?: Record<string, string>;
}

export interface FileUploadFieldComponentConfigOutline
  extends FileUploadFieldComponentConfigFrame, FieldComponentConfigOutline {}

export interface FileUploadFieldComponentDefinitionFrame extends FieldComponentDefinitionFrame {
  class: FileUploadComponentNameType;
  config?: FileUploadFieldComponentConfigFrame;
}

export interface FileUploadFieldComponentDefinitionOutline
  extends FileUploadFieldComponentDefinitionFrame, FieldComponentDefinitionOutline {
  class: FileUploadComponentNameType;
  config?: FileUploadFieldComponentConfigOutline;
}

/* File Upload Model */
export const FileUploadModelName = 'FileUploadModel' as const;
export type FileUploadModelNameType = typeof FileUploadModelName;

export interface FileUploadFieldModelConfigFrame extends FieldModelConfigFrame<FileUploadModelValueType> {}

export interface FileUploadFieldModelConfigOutline
  extends FileUploadFieldModelConfigFrame, FieldModelConfigOutline<FileUploadModelValueType> {}

export interface FileUploadFieldModelDefinitionFrame extends FieldModelDefinitionFrame<FileUploadModelValueType> {
  class: FileUploadModelNameType;
  config?: FileUploadFieldModelConfigFrame;
}

export interface FileUploadFieldModelDefinitionOutline
  extends FileUploadFieldModelDefinitionFrame, FieldModelDefinitionOutline<FileUploadModelValueType> {
  class: FileUploadModelNameType;
  config?: FileUploadFieldModelConfigOutline;
}

/* File Upload Form Component */
export interface FileUploadFormComponentDefinitionFrame extends FormComponentDefinitionFrame {
  component: FileUploadFieldComponentDefinitionFrame;
  model?: FileUploadFieldModelDefinitionFrame;
  layout?: AvailableFieldLayoutDefinitionFrames;
}

/**
 * Configures attachment upload and the associated persisted file metadata.
 *
 * @extensionPoint Use `FileUploadComponent` with `FileUploadModel` for local or provider-backed attachments.
 * @see https://github.com/redbox-mint/redbox-portal/wiki/Configuring-Record-Forms
 */
export interface FileUploadFormComponentDefinitionOutline
  extends FileUploadFormComponentDefinitionFrame, FormComponentDefinitionOutline {
  component: FileUploadFieldComponentDefinitionOutline;
  model?: FileUploadFieldModelDefinitionOutline;
  layout?: AvailableFieldLayoutDefinitionOutlines;
}

export type FileUploadTypes =
  | { kind: FieldComponentConfigFrameKindType; class: FileUploadFieldComponentConfigFrame }
  | { kind: FieldComponentDefinitionFrameKindType; class: FileUploadFieldComponentDefinitionFrame }
  | { kind: FieldModelConfigFrameKindType; class: FileUploadFieldModelConfigFrame }
  | { kind: FieldModelDefinitionFrameKindType; class: FileUploadFieldModelDefinitionFrame }
  | { kind: FormComponentDefinitionFrameKindType; class: FileUploadFormComponentDefinitionFrame }
  | { kind: FieldComponentConfigKindType; class: FileUploadFieldComponentConfigOutline }
  | { kind: FieldComponentDefinitionKindType; class: FileUploadFieldComponentDefinitionOutline }
  | { kind: FieldModelConfigKindType; class: FileUploadFieldModelConfigOutline }
  | { kind: FieldModelDefinitionKindType; class: FileUploadFieldModelDefinitionOutline }
  | { kind: FormComponentDefinitionKindType; class: FileUploadFormComponentDefinitionOutline };
