import { PassThrough, Readable, Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { ReadableStream, WritableStream } from 'node:stream/web';
import { posix as pathPosix, relative } from 'node:path';
import type { Services as StorageManagerServices } from '../../storage/StorageManager.js';

type OcflStoreConstructor = new (options: Record<string, unknown>) => object;

type StoreOptions = {
  disk: StorageManagerServices.IDisk;
  root: string;
  workspace: string;
  prefix?: string;
  keyEncoding?: 'flydrive' | 'raw';
};

type DiskWithDriver = StorageManagerServices.IDisk & {
  driver?: StorageManagerServices.IDisk;
};

type DiskEntry = {
  key?: string;
  prefix?: string;
  name?: string;
  isFile?: boolean;
  isDirectory?: boolean;
  contentLength?: number;
  etag?: string;
  lastModified?: Date;
};

type DirectoryEntryInfo = {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
};

async function listDiskEntries(
  disk: StorageManagerServices.IDisk,
  prefix: string,
  options: { recursive: boolean }
): Promise<unknown[]> {
  const entries: unknown[] = [];
  let paginationToken: string | undefined;
  do {
    const listing = await disk.listAll(prefix, paginationToken ? { ...options, paginationToken } : options);
    entries.push(...listing.objects);
    paginationToken = listing.paginationToken;
  } while (paginationToken);
  return entries;
}

function normalizePrefix(prefix = ''): string {
  const value = String(prefix).replace(/^\/+|\/+$/g, '');
  if (value.includes('\\') || value.includes('\0') || value.split('/').includes('..')) {
    throw new Error('OCFL keys must stay within their configured storage prefix');
  }
  return value;
}

function encodeFlydriveKey(key: string): string {
  return key.replace(/%/g, '%25').replace(/=/g, '%3D');
}

function decodeFlydriveKey(key: string): string {
  return key.replace(/%3D/g, '=').replace(/%25/g, '%');
}

function normalizeKey(filePath: string, options: { preserveEquals?: boolean } = {}): string {
  const key = String(filePath).replace(/^\/+/, '');
  return options.preserveEquals === true ? key : encodeFlydriveKey(key);
}

function decodeKey(filePath: string, options: { preserveEquals?: boolean } = {}): string {
  return options.preserveEquals === true ? filePath : decodeFlydriveKey(filePath);
}

function withPrefix(prefix: string, filePath: string, options: { preserveEquals?: boolean } = {}): string {
  const key = normalizeKey(filePath, options);
  if ([prefix, key].some(value => value.includes('\\') || value.includes('\0') || value.split('/').includes('..'))) {
    throw new Error('OCFL keys must stay within their configured storage prefix');
  }
  if (!prefix) {
    return key;
  }
  return key ? `${prefix}/${key}` : prefix;
}

function stripBasePath(basePath: string, filePath: string, options: { preserveEquals?: boolean } = {}): string {
  if (!basePath) {
    return normalizeKey(filePath, options);
  }
  const rel = relative(basePath, filePath);
  return rel === '' ? '' : rel;
}

function toError(code: string, filePath: string): NodeJS.ErrnoException {
  const error = new Error(`${code}: ${filePath}`) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

function isDiskEntry(value: unknown): value is DiskEntry {
  return value != null && typeof value === 'object';
}

function getEntryKey(value: unknown): string {
  if (!isDiskEntry(value)) {
    return '';
  }
  return String(value.key ?? value.prefix ?? '');
}

const MISSING_FILE_CODES = new Set([
  'ENOENT',
  'NOSUCHKEY',
  'NOTFOUND',
  'FILENOTFOUND',
  'E_FILE_NOT_FOUND',
  'E_OBJECT_NOT_FOUND',
]);
const FLYDRIVE_WRAPPER_CODES = new Set([
  'E_CANNOT_READ_FILE',
  'CANNOT_READ_FILE',
  'E_CANNOT_GET_METADATA',
  'E_CANNOT_CHECK_FILE_EXISTENCE',
]);

function driverErrorCode(value: unknown): string {
  // A non-string code (e.g. a numeric provider error) must still block a missing-file fallback.
  const code = String(value);
  return value == null ? '' : code.toUpperCase();
}

// A 404 alone can also mean that the bucket or endpoint is missing. Only
// driver-specific object errors authorize creation, even under a FlyDrive wrapper.
export function isMissingObjectError(error: unknown): boolean {
  const seen = new Set<object>();
  let current = error;
  let missing = false;
  while (current != null && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const err = current as {
      code?: unknown;
      Code?: unknown;
      name?: unknown;
      cause?: unknown;
      status?: unknown;
      statusCode?: unknown;
      response?: { status?: unknown };
      $metadata?: { httpStatusCode?: unknown };
    };
    const code = driverErrorCode(err.Code ?? err.code);
    const name = driverErrorCode(err.name);
    const wrapper = FLYDRIVE_WRAPPER_CODES.has(code);
    // FlyDrive's Exception sets status=500 even for an underlying ENOENT.
    const status = Number(err.$metadata?.httpStatusCode ?? err.response?.status ?? err.statusCode ?? err.status);
    const defaultWrapperStatus = wrapper && name === 'EXCEPTION' && status === 500 && err.status === 500;
    if (status >= 400 && status !== 404 && !defaultWrapperStatus) return false;
    if (!wrapper && code && !MISSING_FILE_CODES.has(code)) return false;
    if (
      name &&
      name !== 'ERROR' &&
      name !== 'EXCEPTION' &&
      !MISSING_FILE_CODES.has(name) &&
      !FLYDRIVE_WRAPPER_CODES.has(name)
    )
      return false;
    if (MISSING_FILE_CODES.has(code) || MISSING_FILE_CODES.has(name)) missing = true;
    current = err.cause;
  }
  return missing;
}

export function createStorageManagerOcflStoreClass(
  OcflStore: OcflStoreConstructor,
  onReadFailure?: (error: unknown) => void
) {
  return class StorageManagerOcflStore extends OcflStore {
    readonly prefix: string;
    readonly disk: StorageManagerServices.IDisk;
    readonly ioDisk: StorageManagerServices.IDisk;
    readonly root: string;
    readonly workspace: string;
    readonly keyEncoding: 'flydrive' | 'raw';

    constructor(options: StoreOptions) {
      super(options as unknown as Record<string, unknown>);
      this.prefix = normalizePrefix(options.prefix);
      this.disk = options.disk;
      const keyEncoding = options.keyEncoding ?? 'flydrive';
      const underlyingDriver = (options.disk as DiskWithDriver).driver;
      // Both encodings may contain characters rejected by Disk's URL-oriented
      // normalizer (including the percent signs in the existing encoded layout).
      // Retain the on-disk representation and use the owned driver's key API.
      this.ioDisk = underlyingDriver ?? options.disk;
      this.root = options.root;
      this.workspace = options.workspace;
      this.keyEncoding = keyEncoding;
    }

    keyFor(filePath: string): string {
      const keyOptions = { preserveEquals: this.keyEncoding === 'raw' };
      const rootRel = stripBasePath(this.root, filePath, keyOptions);
      const workspaceRel = stripBasePath(this.workspace, filePath, keyOptions);
      if (filePath === this.root || rootRel === '') {
        return this.prefix;
      }
      if (filePath === this.workspace || workspaceRel === '') {
        return withPrefix(this.prefix, '__workspace__');
      }
      const rootKey = rootRel && !rootRel.startsWith('..');
      const workspaceKey = workspaceRel && !workspaceRel.startsWith('..');
      if (rootKey) {
        return withPrefix(this.prefix, rootRel, keyOptions);
      }
      if (workspaceKey) {
        return withPrefix(this.prefix, pathPosix.join('__workspace__', workspaceRel), keyOptions);
      }
      return withPrefix(this.prefix, normalizeKey(filePath, keyOptions), keyOptions);
    }

    async stat(filePath: string): Promise<{
      size: number;
      mtime: Date;
      atime: Date;
      ctime: Date;
      birthtime: Date;
      isFile: () => boolean;
      isDirectory: () => boolean;
    }> {
      const key = this.keyFor(filePath);
      try {
        const meta = await this.ioDisk.getMetaData(key);
        const lastModified = meta.lastModified ?? new Date();
        return {
          size: meta.contentLength || 0,
          mtime: lastModified,
          atime: lastModified,
          ctime: lastModified,
          birthtime: lastModified,
          isFile: () => true,
          isDirectory: () => false,
        };
      } catch (error) {
        if (!isMissingObjectError(error)) {
          throw error;
        }
      }

      if (await this.hasDirectoryEntries(filePath)) {
        const now = new Date();
        return {
          size: 0,
          mtime: now,
          atime: now,
          ctime: now,
          birthtime: now,
          isFile: () => false,
          isDirectory: () => true,
        };
      }
      throw toError('ENOENT', filePath);
    }

    async createReadStream(filePath: string): Promise<Readable> {
      return this.ioDisk.getStream(this.keyFor(filePath));
    }

    async createWriteStream(filePath: string): Promise<Writable> {
      const key = this.keyFor(filePath);
      const uploadStream = new PassThrough();
      const upload = this.ioDisk.putStream(key, uploadStream);
      const writable = new Writable({
        write(chunk: unknown, encoding: BufferEncoding, callback: (error?: Error | null) => void) {
          uploadStream.write(chunk, encoding, callback);
        },
        final(callback: (error?: Error | null) => void) {
          uploadStream.end();
          upload.then(
            () => callback(),
            error => callback(error instanceof Error ? error : new Error(String(error)))
          );
        },
        destroy(error: Error | null, callback: (error?: Error | null) => void) {
          uploadStream.destroy(error ?? undefined);
          // Stream destruction is not proof that the disk finished abort cleanup.
          // Keep pipeline/Web Writable completion joined to the actual upload.
          upload.then(
            () => callback(error),
            reason => callback(error ?? (reason instanceof Error ? reason : new Error(String(reason))))
          );
        },
      });
      upload.catch(error => writable.destroy(error instanceof Error ? error : new Error(String(error))));
      return writable;
    }

    async createReadable(filePath: string): Promise<ReadableStream> {
      return Readable.toWeb(await this.createReadStream(filePath));
    }

    async createWritable(filePath: string): Promise<WritableStream> {
      const writable = await this.createWriteStream(filePath);
      const writer = Writable.toWeb(writable).getWriter();
      return new WritableStream({
        write: chunk => writer.write(chunk),
        close: () => writer.close(),
        abort: async reason => {
          // Node's toWeb abort resolves before _destroy's callback. Join that
          // callback as well so OCFL cannot release an upload still cleaning up.
          const completion = finished(writable).catch(() => {});
          try {
            await writer.abort(reason);
          } finally {
            await completion;
          }
        },
      });
    }

    async readFile(
      filePath: string,
      options?: { encoding?: BufferEncoding } | BufferEncoding
    ): Promise<string | Uint8Array> {
      const key = this.keyFor(filePath);
      try {
        if (options === 'utf8' || (typeof options === 'object' && options?.encoding)) {
          return await this.ioDisk.get(key);
        }
        return await this.ioDisk.getBytes(key);
      } catch (error) {
        if (isMissingObjectError(error)) {
          throw toError('ENOENT', filePath);
        }
        onReadFailure?.(error);
        throw error;
      }
    }

    async writeFile(
      filePath: string,
      data: string | Uint8Array | Readable | ReadableStream,
      options?: Record<string, unknown>
    ): Promise<void> {
      const key = this.keyFor(filePath);
      if (data instanceof ReadableStream) {
        await this.ioDisk.putStream(key, Readable.fromWeb(data), options);
        return;
      }
      if (data instanceof Readable) {
        await this.ioDisk.putStream(key, data, options);
        return;
      }
      await this.ioDisk.put(key, data, options);
    }

    async copyFile(source: string, target: string): Promise<void> {
      await this.ioDisk.copy(this.keyFor(source), this.keyFor(target));
    }

    async opendir(filePath: string): Promise<{
      path: string;
      read: () => Promise<{ name: string; isDirectory: () => boolean; isFile: () => boolean } | null>;
      close: () => Promise<void>;
    }> {
      const entries = await this.readDirectoryEntries(filePath);
      let index = 0;
      return {
        path: filePath,
        async read() {
          const entry = entries[index++];
          if (!entry) {
            return null;
          }
          return {
            name: entry.name,
            isDirectory: () => entry.isDirectory,
            isFile: () => entry.isFile,
          };
        },
        async close() {},
      };
    }

    async hasDirectoryEntries(filePath: string): Promise<boolean> {
      const prefix = this.keyFor(filePath);
      const directoryPrefix = prefix ? `${prefix.replace(/\/+$/, '')}/` : '';
      const listing = await this.ioDisk.listAll(directoryPrefix, { recursive: false });
      for (const item of listing.objects) {
        if (getEntryKey(item)) {
          return true;
        }
      }
      return false;
    }

    async readDirectoryEntries(filePath: string): Promise<DirectoryEntryInfo[]> {
      const keyOptions = { preserveEquals: this.keyEncoding === 'raw' };
      const prefix = this.keyFor(filePath);
      const directoryPrefix = prefix ? `${prefix.replace(/\/+$/, '')}/` : '';
      const entries = await listDiskEntries(this.ioDisk, directoryPrefix, { recursive: false });
      const names = new Map<string, DirectoryEntryInfo>();
      for (const item of entries) {
        const key = getEntryKey(item);
        if (!key) {
          continue;
        }
        const rel = key.startsWith(directoryPrefix) ? key.slice(directoryPrefix.length) : key;
        const decodedRel = decodeKey(rel, keyOptions);
        const slashIndex = decodedRel.indexOf('/');
        const name = slashIndex === -1 ? decodedRel : decodedRel.slice(0, slashIndex);
        if (!name) {
          continue;
        }
        const diskEntry = isDiskEntry(item) ? item : {};
        const isDirectory = diskEntry.isDirectory === true || decodedRel.endsWith('/') || slashIndex !== -1;
        const isFile = diskEntry.isFile === true || !isDirectory;
        const existing = names.get(name);
        names.set(name, {
          name,
          isDirectory: (existing?.isDirectory ?? false) || isDirectory,
          isFile: (existing?.isFile ?? false) || isFile,
        });
      }
      return [...names.values()];
    }

    async readdir(filePath: string): Promise<string[]> {
      return (await this.readDirectoryEntries(filePath)).map(entry => entry.name);
    }

    async list(
      dirPath: string,
      { recursive = false }: { recursive?: boolean } = {}
    ): Promise<
      AsyncGenerator<{
        name: string;
        path: string;
        size: number;
        lastModified: Date;
      }>
    > {
      const keyOptions = { preserveEquals: this.keyEncoding === 'raw' };
      const prefix = this.keyFor(dirPath);
      const directoryPrefix = prefix ? `${prefix.replace(/\/+$/, '')}/` : '';
      const entries = await listDiskEntries(this.ioDisk, directoryPrefix, { recursive });
      async function* iterator() {
        for (const item of entries) {
          const key = getEntryKey(item);
          if (!key || key.endsWith('/')) {
            continue;
          }
          const rel = key.startsWith(directoryPrefix) ? key.slice(directoryPrefix.length) : key;
          const decodedRel = decodeKey(rel, keyOptions);
          const entry = isDiskEntry(item) ? item : {};
          yield {
            name: pathPosix.basename(decodedRel),
            path: decodedRel,
            size: entry.contentLength ?? 0,
            lastModified: entry.lastModified ?? new Date(),
          };
        }
      }
      return iterator();
    }

    async mkdir(filePath: string): Promise<string> {
      return filePath;
    }

    async move(source: string, target: string): Promise<void> {
      const sourceKey = this.keyFor(source);
      const targetKey = this.keyFor(target);
      if (await this.ioDisk.exists(sourceKey)) {
        await this.ioDisk.move(sourceKey, targetKey);
        return;
      }

      const directoryPrefix = sourceKey ? `${sourceKey.replace(/\/+$/, '')}/` : '';
      const items = await listDiskEntries(this.ioDisk, directoryPrefix, { recursive: true });
      if (items.length === 0) {
        throw toError('ENOENT', source);
      }
      for (const item of items) {
        const key = getEntryKey(item);
        if (!key) {
          continue;
        }
        const rel = key.startsWith(directoryPrefix) ? key.slice(directoryPrefix.length) : key;
        if (directoryPrefix && !key.startsWith(directoryPrefix)) {
          continue;
        }
        await this.ioDisk.move(key, rel ? `${targetKey}/${rel}` : targetKey);
      }
    }

    async remove(filePath: string): Promise<void> {
      const key = this.keyFor(filePath);
      if (await this.ioDisk.exists(key)) {
        await this.ioDisk.delete(key);
        return;
      }
      await this.ioDisk.deleteAll(key ? `${key}/` : '');
    }
  };
}
