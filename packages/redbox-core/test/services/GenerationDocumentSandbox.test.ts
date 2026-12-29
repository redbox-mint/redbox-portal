import { expect } from 'chai';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { startBoundedDocumentParser } from '../../src/services/generation/bounded-document-parser';

const linuxDescribe = process.platform === 'linux' ? describe : describe.skip;
linuxDescribe('Generation document process memory isolation', function () {
  this.timeout(20000);
  let directory: string;
  let script: string;

  before(async () => {
    directory = await mkdtemp(join(tmpdir(), 'generation-parser-probe-'));
    // The semicolon and spaces must remain literal filename characters.
    script = join(directory, 'parser probe; literal.cjs');
    await writeFile(
      script,
      `
      const fs = require('node:fs');
      const { inflateRawSync } = require('node:zlib');
      const vmKiB = Number(fs.readFileSync('/proc/self/status', 'utf8').match(/^VmSize:\\s+(\\d+)/m)[1]);
      const limits = fs.readFileSync('/proc/self/limits', 'utf8');
      process.send({ ready: true, vmKiB, limits, pools: [process.env.UV_THREADPOOL_SIZE, process.env.RAYON_NUM_THREADS, process.env.MALLOC_ARENA_MAX],
        credentialPresent: ['REDBOX_PARSER_PROBE_SECRET', 'AWS_SECRET_ACCESS_KEY', 'OPENAI_API_KEY'].some(name => process.env[name] !== undefined),
        runtimeEnv: Object.fromEntries(['NODE_OPTIONS', 'NODE_PATH', 'TS_NODE_PROJECT', 'TS_NODE_COMPILER_OPTIONS', 'TS_NODE_TRANSPILE_ONLY', 'LANG', 'LC_ALL', 'TZ', 'DISABLE_SYSTEM_FONTS_LOAD'].map(name => [name, process.env[name]]))
      });
      process.once('message', input => {
        process.send({ inflating: true });
        const expanded = inflateRawSync(input.bytes);
        process.send({ expandedBytes: expanded.length });
        process.disconnect();
      });
    `
    );
  });

  after(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  async function probe(addressSpaceMiB = 1024, bytes?: Buffer, heapOnly = false) {
    const parser = heapOnly
      ? spawn(process.execPath, ['--jitless', '--max-old-space-size=128', '--disable-wasm-trap-handler', script], {
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
          serialization: 'advanced',
          env: { ...process.env, UV_THREADPOOL_SIZE: '1', RAYON_NUM_THREADS: '1', MALLOC_ARENA_MAX: '1' },
        })
      : startBoundedDocumentParser(script, addressSpaceMiB);
    expect(parser.spawnargs).to.include('--jitless');
    expect(parser.spawnargs).to.include('--max-old-space-size=128');
    expect(parser.spawnargs).to.include('--disable-wasm-trap-handler');
    expect(parser.spawnargs.at(-1)).to.equal(script);
    return new Promise<{
      ready?: { vmKiB: number; limits: string; pools: string[]; credentialPresent?: boolean; runtimeEnv?: Record<string, string> };
      expandedBytes?: number;
      inflating: boolean;
      code: number | null;
      signal: string | null;
    }>((resolve, reject) => {
      let ready:
        | { vmKiB: number; limits: string; pools: string[]; credentialPresent?: boolean; runtimeEnv?: Record<string, string> }
        | undefined;
      let expandedBytes: number | undefined;
      let inflating = false;
      const timer = setTimeout(() => {
        parser.kill('SIGKILL');
        reject(new Error('Parser probe timed out'));
      }, 10000);
      parser.on(
        'message',
        (message: {
          ready?: boolean;
          vmKiB: number;
          limits: string;
          pools: string[];
          expandedBytes?: number;
          inflating?: boolean;
          credentialPresent?: boolean;
          runtimeEnv?: Record<string, string>;
        }) => {
          if (message.ready) {
            ready = {
              vmKiB: message.vmKiB,
              limits: message.limits,
              pools: message.pools,
              credentialPresent: message.credentialPresent,
              runtimeEnv: message.runtimeEnv,
            };
            if (bytes) parser.send!({ bytes });
            else parser.kill('SIGKILL');
          } else if (message.inflating) inflating = true;
          else expandedBytes = message.expandedBytes;
        }
      );
      parser.once('error', error => {
        clearTimeout(timer);
        parser.kill('SIGKILL');
        reject(error);
      });
      parser.once('exit', (code, signal) => {
        clearTimeout(timer);
        resolve({ ready, expandedBytes, inflating, code, signal });
      });
    });
  }

  it('starts a real constrained child with literal arguments and bounded native pools', async () => {
    const result = await probe();
    expect(result.ready?.limits).to.match(/^Max core file size\s+0\s+0\s+bytes/m);
    expect(result.ready?.limits).to.match(/^Max address space\s+1073741824\s+1073741824\s+bytes/m);
    expect(result.ready?.vmKiB).to.be.greaterThan(0);
    expect(result.ready?.vmKiB).to.be.lessThan(1024 * 1024);
    expect(result.ready?.pools).to.deep.equal(['1', '1', '1']);
  });

  it('omits portal credentials while preserving the parser runtime environment', async () => {
    const runtime = {
      NODE_OPTIONS: '--no-warnings',
      NODE_PATH: '/tmp/parser-probe-runtime-path',
      TS_NODE_PROJECT: '/tmp/parser-probe-tsconfig.json',
      TS_NODE_COMPILER_OPTIONS: '{"module":"CommonJS"}',
      TS_NODE_TRANSPILE_ONLY: 'true',
      LANG: 'C.UTF-8',
      LC_ALL: 'C.UTF-8',
      TZ: 'UTC',
    };
    const values = {
      ...runtime,
      DISABLE_SYSTEM_FONTS_LOAD: '',
      REDBOX_PARSER_PROBE_SECRET: 'synthetic-private-provider-credential',
      AWS_SECRET_ACCESS_KEY: 'synthetic-aws-secret',
      OPENAI_API_KEY: 'synthetic-provider-key',
    };
    const previous = new Map(Object.keys(values).map(name => [name, process.env[name]]));
    try {
      Object.assign(process.env, values);
      const result = await probe();
      expect(result.ready?.credentialPresent).to.equal(false);
      // NYC legitimately appends its own --require preload when wrapping spawn.
      expect(result.ready?.runtimeEnv?.NODE_OPTIONS).to.include(runtime.NODE_OPTIONS);
      expect({ ...result.ready?.runtimeEnv, NODE_OPTIONS: runtime.NODE_OPTIONS }).to.deep.equal({
        ...runtime, DISABLE_SYSTEM_FONTS_LOAD: '1',
      });
      expect(result.ready?.pools).to.deep.equal(['1', '1', '1']);
    } finally {
      for (const [name, value] of previous) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it('contains external-buffer decompression failure without terminating the caller', async () => {
    const baseline = await probe();
    expect(baseline.ready).not.to.equal(undefined);
    // Only 8 MiB of expanded data: use a smaller test-only AS budget instead of a large allocation.
    const compressed = deflateRawSync(Buffer.alloc(8 * 1024 * 1024, 32));
    expect(compressed.length).to.be.lessThan(16384);
    const control = await probe(1024, compressed, true);
    expect(control.expandedBytes).to.equal(8 * 1024 * 1024);
    expect(control.code).to.equal(0);
    const budgetMiB = Math.ceil(baseline.ready!.vmKiB / 1024) + 4;
    const result = await probe(budgetMiB, compressed);
    expect(result.ready).not.to.equal(undefined);
    expect(result.inflating).to.equal(true);
    expect(result.expandedBytes).to.equal(undefined);
    expect(result.signal !== null || result.code !== 0).to.equal(true);
  });
});
