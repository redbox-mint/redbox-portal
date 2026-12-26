type Install = (name: string, value: unknown, writable?: boolean) => void;

export function withGlobals<T>(run: (install: Install) => T): T {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  function install(name: string, value: unknown, writable = true) {
    if (!saved.has(name)) saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable, value });
  }
  function restore() {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
  let result: T | undefined;
  try {
    result = run(install);
    return result instanceof Promise ? result.finally(restore) as T : result;
  } finally {
    if (!(result instanceof Promise)) restore();
  }
}
