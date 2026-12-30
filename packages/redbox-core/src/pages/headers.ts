export interface PageHeaderInput {
  /** Configured external URL; request and forwarded headers do not select security policy. */
  readonly publicUrl?: string;
  readonly sessionMaxAgeMs?: number;
  readonly noCache?: readonly string[];
}

export function staticNamespace(path: string): boolean {
  return (
    /^\/(?:[^/]+\/[^/]+\/)?(?:js|styles|images|fonts|angular|icons)\//.test(path) ||
    /^\/(?:locales\/|android-chrome-|apple-touch-icon|favicon-|site\.webmanifest$|favicon\.ico$|robots\.txt$)/.test(
      path
    )
  );
}

/** Only known, fingerprinted build outputs are safe to share for a year. */
export function isImmutableAssetPath(requestPath: string): boolean {
  const path = requestPath.split('?')[0];
  if (/^\/default\/default\/styles\/admin-initial\.[a-f0-9]{12}\.min\.css$/.test(path)) return true;
  // Branding delivery verifies stored font bytes before setting immutable headers.
  return /^\/(?:[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/)?angular\/[A-Za-z0-9_-]+\/browser\/(?:(?:main|polyfills|scripts|chunk)-[A-Z2-7]{8}\.js|styles-[A-Z2-7]{8}\.css)$/.test(
    path
  );
}

/** Return the actual cache decision so cookie handling respects no-store overrides. */
export function applyPageHeaders(
  req: { readonly path: string },
  res: {
    set(headers: Record<string, string>): unknown;
    set(name: string, value: string): unknown;
    removeHeader(name: string): unknown;
  },
  input: PageHeaderInput,
  staticArtifact = false
): boolean {
  const path = req.path.split('?')[0];
  const noStore = input.noCache?.some(suffix => path.endsWith(suffix));
  const immutable = staticArtifact && !noStore && isImmutableAssetPath(path);
  const seconds = (input.sessionMaxAgeMs ?? 0) / 1000;
  const maxAge = seconds > 0 ? seconds : 31536000;
  const revalidate = staticNamespace(path);
  const cacheControl = immutable
    ? 'public, max-age=31536000, immutable'
    : noStore
      ? 'no-cache, no-store'
      : revalidate
        ? 'no-cache'
        : `max-age=${maxAge}, private`;
  const expires = immutable ? Date.now() + 31536000000 : noStore || revalidate ? 0 : Date.now() + maxAge * 1000;
  res.set({ 'Cache-Control': cacheControl, Expires: new Date(expires).toUTCString() });
  // Browsers reject this secure-context policy on ordinary HTTP origins.
  if (input.publicUrl && new URL(input.publicUrl).protocol === 'https:')
    res.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  if (immutable) res.removeHeader('Pragma');
  else res.set('Pragma', 'no-cache');
  return immutable;
}
