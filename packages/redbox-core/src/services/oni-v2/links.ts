import { posix } from 'node:path';

export function isHttpUrl(value: unknown): boolean {
  // URL also accepts shorthand like "http:filename" and normalizes backslashes.
  // Require an explicit authority for a published external link.
  if (typeof value !== 'string' || !/^https?:\/\/[^/?#]/i.test(value) || /[\\\s\p{Cc}]/u.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '';
  } catch {
    return false;
  }
}

export function previewFileHref(filename: string, id: string): string | undefined {
  if (isHttpUrl(id)) return id;
  if (!id || id.startsWith('/') || /[:\\\p{Cc}]/u.test(id) || id.split('/').includes('..')) return undefined;
  const relative = posix.relative(posix.dirname(filename), id);
  return relative.split('/').map(encodeURIComponent).join('/');
}
