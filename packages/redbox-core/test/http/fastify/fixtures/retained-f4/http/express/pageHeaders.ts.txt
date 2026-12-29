import type { RequestHandler, Request, Response } from 'express';

export interface PageHeaderInput {
  /** Configured external URL; request and forwarded headers do not select security policy. */
  readonly publicUrl?: string;
  readonly sessionMaxAgeMs?: number;
  readonly noCache?: readonly string[];
}

export function isImmutableAssetPath(requestPath: string): boolean {
  const pathname = requestPath.split('?')[0];
  if (/^\/default\/default\/styles\/admin-initial\.[a-f0-9]{12}\.min\.css$/.test(pathname)) return true;
  // Only bundled default fonts carry the checked-in SHA-256 suffix. Uploaded
  // brand typefaces and other stable font URLs keep the existing cache policy.
  if (/^\/(?:[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/)?fonts\/google\/[a-z0-9-]+-[a-f0-9]{12}\.woff2$/.test(pathname)) return true;
  return /^\/(?:[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/)?angular\/[A-Za-z0-9_-]+\/browser\/(?:(?:main|polyfills|scripts|chunk)-[A-Z2-7]{8}\.js|styles-[A-Z2-7]{8}\.css)$/.test(pathname);
}

/** Public caching is enabled only after a declared static artifact has resolved. */
export function applyPageHeaders(
  req: Pick<Request, 'path'>,
  res: Pick<Response, 'set' | 'removeHeader'>,
  input: PageHeaderInput,
  staticArtifact = false
): boolean {
  const excluded = input.noCache?.some(suffix => req.path.endsWith(suffix));
  const immutable = staticArtifact && !excluded && isImmutableAssetPath(req.path);
  const seconds = input.sessionMaxAgeMs === undefined ? 31536000 : input.sessionMaxAgeMs / 1000;
  const noCache = excluded && (staticArtifact || seconds > 0);
  const maxAge = seconds > 0 ? seconds : 31536000;
  res.set({
    'Cache-Control': immutable
      ? 'public, max-age=31536000, immutable'
      : noCache
        ? 'no-cache, no-store'
        : staticArtifact
          ? 'no-cache'
          : `max-age=${maxAge}, private`,
    Expires: new Date(immutable ? Date.now() + 31536000000 : staticArtifact || noCache ? 0 : Date.now() + maxAge * 1000).toUTCString(),
  });
  // Browsers reject this secure-context policy on ordinary HTTP origins.
  if (input.publicUrl && new URL(input.publicUrl).protocol === 'https:')
    res.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  if (immutable) res.removeHeader('Pragma');
  else res.set('Pragma', 'no-cache');
  return immutable;
}

export function pageResponseHeaders(input: PageHeaderInput): RequestHandler {
  return (req, res, next) => {
    applyPageHeaders(req, res, input);
    next();
  };
}
