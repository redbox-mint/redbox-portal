// eslint-disable-next-line @typescript-eslint/no-explicit-any -- required for mixin pattern per TS handbook
export function PopulateExportedMethods<T extends { new (...args: any[]): {} }>(constructor: T) {
  const ExtendedClass = class extends constructor {
    _exportedMethods: string[] = Object.getOwnPropertyNames(constructor.prototype).filter(prop => {
      if (prop === 'constructor' || prop[0] === '_') return false;
      // A constructor field or hook accessor may shadow the declared method.
      let owner: object | null = this;
      while (owner && owner !== Object.prototype) {
        const descriptor = Object.getOwnPropertyDescriptor(owner, prop);
        if (descriptor) return typeof descriptor.value === 'function';
        owner = Object.getPrototypeOf(owner);
      }
      return false;
    });
  };

  // Preserve the class name for diagnostics.
  Object.defineProperty(ExtendedClass, 'name', {
    value: constructor.name,
    configurable: true
  });

  return ExtendedClass;
}
