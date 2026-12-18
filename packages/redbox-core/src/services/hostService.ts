import { Services } from '../CoreService';

/**
 * Keep Core's lifecycle and the domain's methods on one receiver. Domain
 * constructors must only initialise state, never capture the temporary
 * instance in callbacks. Hooks can then override any prototype method.
 * Each adapter explicitly selects the existing registry surface.
 */
export function hostService<Args extends unknown[], Domain extends object>(
  Owner: new (...args: Args) => Domain
): new (...args: Args) => Services.Core.Service & Domain {
  class Host extends Services.Core.Service {
    constructor(...args: Args) {
      super();
      Object.assign(this, new Owner(...args));
    }
  }
  const descriptors = Object.getOwnPropertyDescriptors(Owner.prototype);
  Reflect.deleteProperty(descriptors, 'constructor');
  Object.defineProperties(Host.prototype, descriptors);
  return Host as new (...args: Args) => Services.Core.Service & Domain;
}

/** Preserve the shutdown chain installed by earlier host services. */
export function drainBeforeShutdown(service: { drain(): Promise<void> }): void {
  const previous = sails.config.beforeShutdown;
  sails.config.beforeShutdown = callback => {
    void service.drain().then(() => {
      if (!previous) return callback();
      try {
        previous(callback);
      } catch (error) {
        callback(error);
      }
    }, callback);
  };
}
