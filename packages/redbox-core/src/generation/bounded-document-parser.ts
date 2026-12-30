import { spawn, type ChildProcess } from 'node:child_process';

/** Linux RLIMIT_AS covers native buffers as well as the V8 heap. */
export function startBoundedDocumentParser(script: string, addressSpaceMiB = 1024): ChildProcess {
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
  for (const name of ['LANG', 'LC_ALL', 'TZ']) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  // Native parser libraries otherwise reserve a thread/allocator arena per host CPU.
  // Text extraction does not render pages. Loading all system fonts can exhaust the address-space limit.
  Object.assign(env, {
    UV_THREADPOOL_SIZE: '1',
    RAYON_NUM_THREADS: '1',
    MALLOC_ARENA_MAX: '1',
    DISABLE_SYSTEM_FONTS_LOAD: '1',
  });
  // prlimit applies both limits in bytes before replacing itself with the IPC worker.
  const bytes = addressSpaceMiB * 1024 * 1024;
  return spawn(
    '/usr/bin/prlimit',
    [
      '--core=0:0',
      `--as=${bytes}:${bytes}`,
      '--',
      process.execPath,
      '--jitless',
      '--max-old-space-size=128',
      '--disable-wasm-trap-handler',
      script,
    ],
    {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      serialization: 'advanced',
      env,
    }
  );
}
