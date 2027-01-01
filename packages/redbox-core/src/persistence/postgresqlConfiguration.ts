export function isPostgresqlUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const url = URL.parse(value);
  return Boolean(url && ['postgres:', 'postgresql:'].includes(url.protocol) && url.hostname && url.pathname.length > 1);
}
