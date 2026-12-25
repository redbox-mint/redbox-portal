import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Review, Runtime } from './convert';

// Mirror the archetype Dockerfile's assets/. -> .tmp/public/ copy. Exercise
// core routing offline, without opening a socket or loading the client hook.
export function verifyStaticAssets(core: Runtime, files: Review['presentation']['files'], settings: Record<string, any>) {
  const assets = [...files].filter(([name]) => name.startsWith('assets/'));
  const head = files.get('views/default/default/layout/head-extra.ejs');
  if (!assets.length && !head) return;
  const branding = new core.BrandingService.Services.Branding();
  const root = branding.getRootContext();
  const ejs = createRequire(require.resolve('@researchdatabox/redbox-core'))('ejs');
  // Only the generated head fragment is rendered. Never evaluate client EJS.
  const html = ejs.render(String(head ?? ''), { BrandingService: branding });
  const links = [...String(html).matchAll(/href="([^"]+)"/g)].map(match => match[1]);
  const urls = assets.map(([name]) => {
    const url = name.endsWith('.css') ? links.shift() : root + name.slice('assets'.length);
    if (!url || url !== root + name.slice('assets'.length)) throw Error();
    return url.slice(root.length);
  });
  if (links.length) throw Error();
  const appPath = fs.mkdtempSync(join(tmpdir(), 'hook-static-'));
  const previous = settings.appPath;
  try {
    settings.appPath = appPath;
    const publicDir = join(appPath, '.tmp/public');
    for (const [name, bytes] of assets) {
      const target = join(publicDir, name.slice('assets/'.length));
      fs.mkdirSync(dirname(target), { recursive: true });
      fs.writeFileSync(target, bytes);
    }
    const middleware = core.Config.http.middleware;
    for (const [index, [, bytes]] of assets.entries()) {
      // The reverse proxy strips the configured root before portal routing.
      const req = { url: urls[index] };
      let routed = false;
      middleware.hookStaticAssets!(req as never, {} as never, () => {
        middleware.brandingAndPortalAwareStaticRouter!(req as never, {} as never, () => { routed = true; });
      });
      if (!routed || !fs.readFileSync(join(publicDir, req.url)).equals(Buffer.from(bytes))) throw Error();
    }
  } finally {
    settings.appPath = previous;
    fs.rmSync(appPath, { recursive: true, force: true });
  }
}
