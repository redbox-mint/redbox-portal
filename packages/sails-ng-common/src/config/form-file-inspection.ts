import { formModeTransformDefaults } from './form-view-transforms';
import { allowsFormMode, formRoleAccess, hasUncoveredFormRoles, type FormRoleAccess } from './form-visibility';
import { formModesConfig, type FormModesConfig } from './shared.outline';

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function versionEntry(value: unknown): string | number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) return value.trim();
  return undefined;
}

/** PDF history displays the newest attachment first. Lists are stored oldest first. */
export function pdfVersionAt(value: unknown, index: number): string | number | undefined {
  if (Array.isArray(value)) return versionEntry(value[value.length - index - 1]);
  const scalar = versionEntry(value);
  if (scalar === undefined) return undefined;
  const latest = Number(scalar);
  return Number.isFinite(latest) ? latest - index : undefined;
}

export type PdfVersionKind = 'Number' | 'List of versions';

/** Use a numeric input or a field whose configuration describes an ordered list of scalar versions. */
export function pdfVersionSourceKind(definition: { component?: unknown; model?: unknown }): PdfVersionKind | undefined {
  const component = object(definition.component);
  const config = object(component.config);
  const model = object(definition.model);
  if (component.class === 'SimpleInputComponent' && (!model.class || model.class === 'SimpleInputModel')) {
    if (config.type === 'number') return 'Number';
    if (config.type === 'hidden') {
      const modelConfig = object(model.config);
      const value = modelConfig.value ?? modelConfig.defaultValue;
      if (Array.isArray(value) && value.length && value.every((item) => versionEntry(item) !== undefined))
        return 'List of versions';
      if (pdfVersionAt(value, 0) !== undefined && !Array.isArray(value)) return 'Number';
    }
  }
  if (component.class === 'RepeatableComponent' && (!model.class || model.class === 'RepeatableModel')) {
    const item = object(config.elementTemplate);
    const input = object(item.component);
    const type = object(input.config).type ?? 'text';
    const itemModel = object(item.model).class;
    if (
      input.class === 'SimpleInputComponent' &&
      (!itemModel || itemModel === 'SimpleInputModel') &&
      (type === 'number' || type === 'text' || pdfVersionSourceKind(item) === 'Number')
    )
      return 'List of versions';
  }
  return undefined;
}

export interface PdfVersionAccess {
  modes: readonly FormModesConfig[];
  roles: FormRoleAccess;
}

/** View transforms to saved content remove Angular form controls from the projected tree. */
export function pdfVersionAccess(
  definition: { component?: unknown; constraints?: unknown; overrides?: unknown; layout?: unknown },
  parent?: PdfVersionAccess,
): PdfVersionAccess {
  const component = object(definition.component).class;
  const constraints = object(definition.constraints);
  const allowed = Array.isArray(constraints.allowModes) ? constraints.allowModes : undefined;
  const overrides = object(definition.overrides);
  const transforms = object(overrides.formModeClasses);
  const modes = (parent?.modes ?? formModesConfig).filter((mode) => {
    if (!allowsFormMode(constraints, mode)) return false;
    const transform = object(transforms[mode]);
    if (mode === 'view' && component === 'GroupComponent' && object(definition.layout).class === 'ActionRowLayout')
      return true;
    const target =
      transform.component ??
      formModeTransformDefaults(
        String(component),
        mode,
        transform.template,
        allowed,
        overrides.__forceViewTransform === true,
      )?.component;
    return target !== 'ContentComponent';
  });
  return { modes, roles: formRoleAccess(constraints, parent?.roles) };
}

export function inheritPdfVersionAccess(access: PdfVersionAccess, parent?: PdfVersionAccess): PdfVersionAccess {
  if (!parent) return access;
  return {
    modes: access.modes.filter((mode) => parent.modes.includes(mode)),
    roles: {
      required: [...parent.roles.required, ...access.roles.required],
      denied: [...parent.roles.denied, ...access.roles.denied],
    },
  };
}

export function pdfVersionSourceGap(pdf: PdfVersionAccess, sources: readonly PdfVersionAccess[]) {
  for (const mode of pdf.modes) {
    const available = sources.filter((source) => source.modes.includes(mode));
    if (
      !hasUncoveredFormRoles(
        pdf.roles,
        available.map((source) => source.roles),
      )
    )
      continue;
    const where = mode === 'view' ? 'View' : 'Edit';
    const roles = available.length > 0;
    const reason = roles
      ? `some roles that can see the PDF list in ${where} cannot read this answer`
      : `the PDF list cannot read this answer in ${where}`;
    return { mode, roles, reason };
  }
  return undefined;
}

/** FormGroup.get splits a string path at periods. A repeatable item needs a runtime index. */
export function pdfVersionPath(path: readonly (string | null)[]): string | undefined {
  if (path.length && path.every((part) => part && !part.includes('.'))) return path.join('.');
  return undefined;
}

const uploadSources = { dropbox: 'Dropbox', googleDrive: 'Google Drive', onedrive: 'OneDrive' };

export const fileLimits = {
  minFileSize: 'Minimum file size',
  maxFileSize: 'Maximum file size',
  maxTotalFileSize: 'Maximum combined file size',
  minNumberOfFiles: 'Minimum number of files',
  maxNumberOfFiles: 'Maximum number of files',
} as const;

export function invalidFileLimits(
  config: Record<string, unknown>,
  pdf: boolean,
): Array<{ path: string; message: string }> {
  const positive = (value: unknown, minimum: number) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;
  if (pdf)
    return config.recentPdfLimit === undefined || positive(config.recentPdfLimit, 1)
      ? []
      : [{ path: '/recentPdfLimit', message: 'Recent PDFs must be a whole number of at least 1.' }];

  if (config.restrictions != null && (typeof config.restrictions !== 'object' || Array.isArray(config.restrictions)))
    return [{ path: '/restrictions', message: 'File restrictions need a JSON object with types, size and count.' }];
  const restrictions = object(config.restrictions);
  const issues = Object.entries(fileLimits).flatMap(([key, label]) => {
    const value = restrictions[key];
    const minimum = key.startsWith('min') ? 0 : 1;
    return value == null || positive(value, minimum)
      ? []
      : [
          {
            path: '/restrictions/' + key,
            message: `${label} must be a whole number of at least ${minimum}.`,
          },
        ];
  });
  for (const [min, max] of [
    ['minFileSize', 'maxFileSize'],
    ['minNumberOfFiles', 'maxNumberOfFiles'],
  ]) {
    const lower = restrictions[min];
    const upper = restrictions[max];
    if (typeof lower === 'number' && typeof upper === 'number' && lower > upper)
      issues.push({ path: '/restrictions/' + max, message: 'The maximum must be at least the minimum.' });
  }
  const types = restrictions.allowedFileTypes;
  if (
    types != null &&
    (!Array.isArray(types) || !types.length || types.some((type) => typeof type !== 'string' || !type.trim()))
  )
    issues.push({
      path: '/restrictions/allowedFileTypes',
      message: 'Allowed types need at least one file type or Any type.',
    });
  return issues;
}

export function inspectFiles(config: Record<string, unknown>, pdf: boolean) {
  if (pdf)
    return {
      family: config.startsWith ?? 'rdmp-pdf',
      recent: config.recentPdfLimit ?? 5,
      version: config.showVersionColumn === true ? 'Shown' : 'Hidden',
      ...(config.showVersionCounter === true ? { counter: 'Shown' } : {}),
    };
  const restrictions = object(config.restrictions);
  const sources = Array.isArray(config.enabledSources) ? config.enabledSources : [];
  const cloud = Object.entries(uploadSources)
    .filter(([key]) => sources.includes(key))
    .map(([, label]) => label);
  const companion = typeof config.companionUrl === 'string' && !!config.companionUrl.trim();
  return {
    types: restrictions.allowedFileTypes,
    limits: Object.entries(fileLimits).map(([key, label]) => ({
      label,
      value: restrictions[key],
      bytes: key.endsWith('Size'),
    })),
    timing: config.allowUploadWithoutSave === true ? 'Before or after the first save' : 'After the first save',
    sources: ['Device', ...(companion ? cloud : [])],
    inactiveSources: companion ? [] : cloud,
  };
}
