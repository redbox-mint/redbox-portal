import type { OniMetadataConfig } from '../../configmodels/OniPublishing.js';
import { RBValidationError } from '../../model/RBValidationError.js';
import type { OniAttachment } from './types.js';

export const CANONICAL_JSONLD_FILENAME = 'ro-crate-metadata.json';
export const LEGACY_JSONLD_FILENAME = 'ro-crate-metadata.jsonld';

function invalidPath(input: unknown, conflict?: string): never {
  const path = String(input);
  const message =
    conflict === undefined
      ? "Invalid Oni output path '" + path + "'"
      : "Oni output path '" + path + "' conflicts with '" + conflict + "'";
  throw new RBValidationError({
    message,
    displayErrors: [
      {
        code: conflict === undefined ? 'oni-output-path-invalid' : 'oni-output-path-collision',
        title: 'Invalid Oni publication output',
        detail: message,
        meta: { path, conflict },
      },
    ],
  });
}

function optionalPath(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (typeof value !== 'string') invalidPath(value);
  return value.trim() || undefined;
}

// FlyDrive constructs normalized DriveFile entries when moving the workspace
// into OCFL. Reject proposed paths that cannot survive that round trip.
export function validateOutputPath(path: string): void {
  if (typeof path !== 'string' || path.startsWith('..') || /[^A-Za-z0-9_!. /-]/.test(path)) {
    invalidPath(path);
  }
  for (const segment of path.split('/')) {
    if (!segment || segment.trim() !== segment || segment.endsWith('.') || segment.includes('  ')) {
      invalidPath(path);
    }
  }
}

export function validateOutputPaths(paths: Iterable<string>, existing = new Set<string>()): void {
  const files = new Set<string>();
  const directories = new Map<string, string>();
  for (const path of [...existing, ...paths]) {
    if (!existing.has(path)) validateOutputPath(path);
    let prefix = '';
    for (const segment of path.split('/')) {
      if (prefix) directories.set(prefix, path);
      prefix = prefix ? prefix + '/' + segment : segment;
      if (files.has(prefix)) invalidPath(path, prefix);
    }
    if (directories.has(path)) invalidPath(path, directories.get(path));
    files.add(path);
  }
}

export function planOniOutputs(metadata: OniMetadataConfig, attachments: OniAttachment[] = []) {
  const descriptors = new Set([metadata.jsonldFilename]);
  if (metadata.writeLegacyJsonld === true) {
    descriptors.add(CANONICAL_JSONLD_FILENAME);
    descriptors.add(LEGACY_JSONLD_FILENAME);
  }
  const preview = optionalPath(metadata.htmlPreviewFilename);
  const snapshot = optionalPath(metadata.datapubFilename);
  const cratePaths = [...descriptors];
  if (preview) cratePaths.push(preview);
  const paths = [...cratePaths, ...attachments.map(attachment => attachment.logicalPath)];
  if (snapshot) paths.push(snapshot);
  validateOutputPaths(paths);
  return { descriptors, preview, snapshot, cratePaths };
}

export type OniOutputPlan = ReturnType<typeof planOniOutputs>;
