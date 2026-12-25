import { resource } from './presentation';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import { hash, json, readJson, safePath } from './files';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const schema = z.strictObject({
  version: z.literal(1),
  from: z.string(),
  to: z.string(),
  planHash: digest,
  summaryHash: digest,
  files: z.record(z.string(), z.strictObject({ hash: digest, mode: z.number().int().min(0).max(511) }).nullable()),
});
export type Manifest = z.infer<typeof schema>;
export const registryFiles = [
  'package.json',
  'src/index.ts',
  'src/form-config/index.ts',
  'test/unit/index.test.ts',
  'test/integration/hook-registration.test.ts',
];
export const examples = [
  'src/api/controllers/index.ts',
  'src/api/services/index.ts',
  'src/api/controllers/ExampleController.ts',
  'src/api/services/ExampleService.ts',
];

export function managed(file: string) {
  return (
    file === 'src/migrations/records.ts' || file === 'src/migrations/branding.ts' || resource(file) || file === 'Dockerfile' || registryFiles.includes(file) ||
    examples.includes(file) ||
    /^src\/(?:api\/services|(?:lib|helpers)(?:\/[\w-]+)*)\/[\w-]+\.ts$/.test(file) ||
    /^src\/(config|form-config)\/[a-zA-Z0-9_-][\w.-]*\.ts$/.test(file)
  );
}

export function loadManifest(out: string, from: string, to: string) {
  const file = safePath(path.join(out, 'manifest.json'));
  if (!fs.existsSync(file)) return;
  const { manifest, checksum } = readJson(file);
  const parsed = schema.safeParse(manifest);
  if (
    !parsed.success ||
    hash(json(manifest)) !== checksum ||
    manifest.from !== from ||
    manifest.to !== to ||
    !Object.keys(manifest.files).every(managed)
  )
    throw Error('Invalid migration manifest');
  return parsed.data;
}
