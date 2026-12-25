import type { Readable } from 'node:stream';

/** The caller keeps its error observer installed until this barrier settles. */
export async function destroyExportSource(stream: Readable): Promise<void> {
  try {
    if (!stream.destroyed) stream.destroy();
  } finally {
    // Readable.from can finish destruction in a microtask. Let Node deliver
    // queued errors before testing closed or scheduling any timed wait.
    await new Promise(resolve => setImmediate(resolve));
    // A delayed _destroy callback marks closed even when emitClose is false.
    if (stream.destroyed && !stream.closed) {
      while (!stream.closed) await new Promise(resolve => setTimeout(resolve, 20));
      await new Promise(resolve => setImmediate(resolve));
    }
  }
}
