export function emailRecordUrl(brandUrl: unknown, oid: unknown, action: 'view' | 'edit'): string | undefined {
  return typeof brandUrl === 'string' && brandUrl && typeof oid === 'string' && oid
    ? `${brandUrl}/record/${action}/${encodeURIComponent(oid)}` : undefined;
}
