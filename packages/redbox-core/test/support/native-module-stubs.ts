import sinon, { type SinonSandbox, type SinonSpy, type SinonStub } from 'sinon';

type StubbedMethod<T> = T extends (...args: infer A) => infer R ? SinonStub<A, R> : SinonStub;
type SpiedMethod<T> = T extends (...args: infer A) => infer R ? SinonSpy<A, R> : SinonSpy;
type Slot = { invoke: Function };

const slots = new WeakMap<Function, Slot>();

export function bindModuleMethod(original: Function, update: (method: Function) => void): void {
  // Reflect Sinon replacement and restoration into the ESM live binding.
  const slot = new Proxy(
    { invoke: original },
    {
      defineProperty(target, key, descriptor) {
        const updated = Reflect.defineProperty(target, key, descriptor);
        if (updated && key === 'invoke') {
          update(target.invoke);
          slots.set(target.invoke, slot);
        }
        return updated;
      },
    }
  );
  slots.set(original, slot);
}

function moduleSlot<T extends object, K extends keyof T>(module: T, key: K): Slot {
  const method = module[key];
  const slot = typeof method === 'function' ? slots.get(method) : undefined;
  if (!slot) throw new TypeError(`Module member ${String(key)} has no test binding`);
  return slot;
}

export function stubModule<T extends object, K extends keyof T>(
  module: T,
  key: K,
  sandbox: SinonSandbox = sinon
): StubbedMethod<T[K]> {
  return sandbox.stub(moduleSlot(module, key), 'invoke') as StubbedMethod<T[K]>;
}

export function spyModule<T extends object, K extends keyof T>(
  module: T,
  key: K,
  sandbox: SinonSandbox
): SpiedMethod<T[K]> {
  return sandbox.spy(moduleSlot(module, key), 'invoke') as SpiedMethod<T[K]>;
}
