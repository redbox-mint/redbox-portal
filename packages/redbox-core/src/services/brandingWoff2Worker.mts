import { parentPort, workerData } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';
import type { BrandingTypefaceInspection } from '../model/BrandingTypeface.js';

const port = parentPort;
if (!port) throw new Error('Font decoder must run in a worker');
const { decoder, bytes } = workerData as { decoder: string; bytes: Uint8Array };

// The pinned Emscripten decoder grows its exported memory through this
// JS method. Bound linear memory separately from the worker's V8 heap.
const grow = WebAssembly.Memory.prototype.grow;
WebAssembly.Memory.prototype.grow = function (pages) {
  if (this.buffer.byteLength + pages * 65536 > 64 * 1024 * 1024) throw new RangeError('Decoder memory budget');
  return grow.call(this, pages);
};

async function inspectFont(): Promise<BrandingTypefaceInspection> {
  const { default: decompress }: { default: (bytes: Uint8Array) => Promise<Uint8Array> } = await import(
    pathToFileURL(decoder).href
  );
  const raw = await decompress(bytes);
  const font = Buffer.from(raw);
  if (font.length < 12) throw new Error('Missing sfnt header');
  const count = font.readUInt16BE(4);
  if (!count || 12 + count * 16 > font.length) throw new Error('Invalid sfnt directory');
  const tables = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    const entry = 12 + i * 16;
    const tag = font.toString('ascii', entry, entry + 4);
    const offset = font.readUInt32BE(entry + 8),
      length = font.readUInt32BE(entry + 12);
    if (tables.has(tag) || offset < 12 + count * 16 || offset + length > font.length)
      throw new Error('Invalid sfnt table');
    tables.set(tag, font.subarray(offset, offset + length));
  }
  const requiredTables = { head: 54, hhea: 36, maxp: 6, hmtx: 4, cmap: 4, name: 6, 'OS/2': 78, post: 32 };
  for (const [tag, minimum] of Object.entries(requiredTables)) {
    if ((tables.get(tag)?.length ?? 0) < minimum) throw new Error('Missing or truncated ' + tag);
  }
  if (tables.get('head')!.readUInt32BE(12) !== 0x5f0f3cf5) throw new Error('Invalid head magic');
  if (!tables.has('glyf') && !tables.has('CFF ') && !tables.has('CFF2')) throw new Error('Missing outlines');
  const inspection: BrandingTypefaceInspection = {};
  const os2 = tables.get('OS/2')!;
  const head = tables.get('head')!;
  const weight = os2.readUInt16BE(4);
  if (weight >= 1 && weight <= 1000) inspection.embeddedWeight = weight;
  const selection = os2.readUInt16BE(62);
  inspection.embeddedStyle = selection & 1 || selection & 512 || head.readUInt16BE(44) & 2 ? 'italic' : 'normal';
  const names = tables.get('name')!;
  const storage = names.readUInt16BE(4);
  const choices = new Map<'family' | 'subfamily', { value: string; score: number }>();
  // Advisory extraction: cap record scanning and each decoded string.
  for (let i = 0; i < Math.min(names.readUInt16BE(2), 512); i++) {
    const at = 6 + i * 12;
    if (at + 12 > names.length) break;
    const platform = names.readUInt16BE(at),
      encoding = names.readUInt16BE(at + 2),
      language = names.readUInt16BE(at + 4);
    const id = names.readUInt16BE(at + 6),
      length = names.readUInt16BE(at + 8);
    const offset = storage + names.readUInt16BE(at + 10);
    if (![1, 2, 16, 17].includes(id) || ![0, 3].includes(platform) || offset + length > names.length) continue;
    if (platform === 3 && ![0, 1, 10].includes(encoding)) continue;
    const bytes = names.subarray(offset, offset + Math.min(length, 512));
    let value = '';
    for (let j = 0; j + 1 < bytes.length; j += 2) value += String.fromCharCode(bytes.readUInt16BE(j));
    value = value
      .replace(/[\x00-\x1f\x7f]/g, '')
      .trim()
      .slice(0, 256);
    const field = id === 1 || id === 16 ? 'family' : 'subfamily';
    const score = (id >= 16 ? 4 : 0) + (language === 0x409 ? 2 : 0) + (platform === 3 ? 1 : 0);
    const previous = choices.get(field);
    if (value && (!previous || score > previous.score)) choices.set(field, { value, score });
  }
  for (const [field, choice] of choices) inspection[field] = choice.value;
  return inspection;
}

void inspectFont().then(
  inspection => port.postMessage(inspection),
  () => port.postMessage(false)
);
