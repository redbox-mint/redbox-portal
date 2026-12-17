import { Services } from '../CoreService';

/**
 * Install an owned class on a Core service without binding its methods to a
 * second receiver. Calls between methods must dispatch through hook overrides.
 * Owners use ordinary prototype methods and per-instance data fields.
 */
export function ownedService<Input, Owner extends object>(
  Domain: new (input: Input) => Owner,
  dependencies: () => Input
): new () => Services.Core.Service & Owner {
  class Adapter extends Services.Core.Service {
    constructor() {
      super();
      Object.assign(this, new Domain(dependencies()));
    }
  }
  for (let prototype = Domain.prototype; prototype !== Object.prototype; prototype = Object.getPrototypeOf(prototype)) {
    for (const name of Object.getOwnPropertyNames(prototype)) {
      if (Object.hasOwn(Adapter.prototype, name)) continue;
      if (name === 'getObservable' || name === 'updateChronicle' || name === 'sleep') continue;
      Object.defineProperty(Adapter.prototype, name, Object.getOwnPropertyDescriptor(prototype, name)!);
    }
  }
  return Adapter as new () => Services.Core.Service & Owner;
}
