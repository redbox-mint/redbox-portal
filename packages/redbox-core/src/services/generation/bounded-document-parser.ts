import { spawn, type ChildProcess } from 'node:child_process';

/** Linux RLIMIT_AS covers native buffers as well as the V8 heap. */
export function startBoundedDocumentParser(script: string, addressSpaceMiB = 1024, environment: Readonly<NodeJS.ProcessEnv> = process.env): ChildProcess {
  if (
    process.platform !== 'linux' ||
    !Number.isSafeInteger(addressSpaceMiB) ||
    addressSpaceMiB <= 0 ||
    addressSpaceMiB > 1024
  ) {
    throw new Error('Bounded document parsing requires a supported Linux runtime');
  }
  const env: NodeJS.ProcessEnv = {};
  // Carry parser runtime settings, without copying portal/provider credentials.
  for (const name of [
    'NODE_OPTIONS',
    'NODE_PATH',
    'TS_NODE_PROJECT',
    'TS_NODE_COMPILER_OPTIONS',
    'TS_NODE_TRANSPILE_ONLY',
    'LANG',
    'LC_ALL',
    'TZ',
  ]) {
    if (Object.hasOwn(environment, name) && environment[name] !== undefined) env[name] = environment[name];
  }
  // PDF.js extracts text without system fonts, but its canvas dependency loads
  // them on import. Large host font collections can exhaust the address space.
  env.DISABLE_SYSTEM_FONTS_LOAD = '1';
  // Native parser libraries otherwise reserve a thread/allocator arena per host CPU.
  Object.assign(env, { UV_THREADPOOL_SIZE: '1', RAYON_NUM_THREADS: '1', MALLOC_ARENA_MAX: '1' });
  // prlimit sets both hard and soft limits in bytes before executing Node directly.
  return spawn(
    '/usr/bin/prlimit',
    [
      '--core=0',
      `--as=${addressSpaceMiB * 1024 * 1024}`,
      '--',
      process.execPath,
      '--jitless',
      '--max-old-space-size=128',
      '--disable-wasm-trap-handler',
      ...(script.endsWith('.ts')
        ? ['--no-experimental-strip-types', '--require', 'ts-node/register/transpile-only']
        : []),
      script,
    ],
    {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      serialization: 'advanced',
      env,
    }
  );
}
