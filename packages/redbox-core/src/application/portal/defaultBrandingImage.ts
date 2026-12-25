import path from 'node:path';
import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import type { StaticAssetsConfig } from '../../config/static_assets.config';
import type { PageArtifacts } from '../../pages/Artifacts';

export async function defaultBrandingImage(
  artifacts: PageArtifacts,
  assets: StaticAssetsConfig,
  limits: { getMaxBytes(): number; getFaviconMaxBytes(): number },
  kind: 'logo' | 'favicon'
) {
  const logo = kind === 'logo';
  const limit = logo ? limits.getMaxBytes() : limits.getFaviconMaxBytes();
  const name = logo ? 'images/' + assets.logoName : assets.faviconName;
  const file = artifacts.find(artifacts.assets, name);
  if (!file || !Number.isSafeInteger(limit) || limit <= 0)
    throw new Error('Configured branding asset is unavailable.');
  const target = await realpath(file);
  const root = artifacts.assets.find(candidate => path.resolve(candidate, name) === file);
  if (!root || !target.startsWith(await realpath(root) + path.sep))
    throw new Error('Invalid branding asset path.');
  const expected = await stat(target);
  if (!expected.isFile() || expected.size > limit) throw new Error('Invalid branding asset.');
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const current = await handle.stat();
    if (current.dev !== expected.dev || current.ino !== expected.ino || current.size !== expected.size)
      throw new Error('Branding asset changed.');
    const bytes = Buffer.alloc(current.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== current.size) throw new Error('Branding asset changed.');
    return { buffer: bytes.subarray(0, length), contentType: logo ? assets.imageType : assets.faviconType };
  } finally {
    await handle.close();
  }
}
