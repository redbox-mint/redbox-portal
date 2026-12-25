'use strict';

// Suites share this identity, but never capture its contents at import time.
const portalFixture = {};
let active;

function current() {
  if (!active || !active.ready) throw new Error('Express fixture is not ready');
  return portalFixture;
}

function service(name) {
  const { services } = current();
  if (!Object.hasOwn(services, name) || services[name] == null)
    throw new Error('Unbound Express service: ' + name);
  return services[name];
}

// Replace only an explicit fixture slot. Production objects that captured a
// collaborator at construction are not implicitly rewired.
function replace(name, value) {
  const previous = service(name);
  if (value == null) throw new TypeError('A replacement is required');
  const services = current().services;
  services[name] = value;
  let restored = false;
  return () => {
    if (restored) return;
    if (services[name] !== value) throw new Error('Restore fixture replacements in reverse order');
    services[name] = previous;
    restored = true;
  };
}

function session({ create, bind, persistenceStatus }) {
  let portal, startWork, closeWork, releaseWork;
  const resources = [];
  const state = { ready: false };
  function release() {
    return releaseWork ??= Promise.resolve().then(async () => {
      state.ready = false;
      const errors = [];
      for (const dispose of resources.reverse()) {
        try { await dispose(); } catch (error) { errors.push(error); }
      }
      if (portal) {
        try {
          // ExpressHost.failed already awaits stop on initialize/activate failure.
          const status = portal.host.status();
          if (status.stopFailed) throw new Error('Express host rollback failed');
          if (!status.stopped) await portal.host.stop();
        } catch (error) { errors.push(error); }
        try {
          const status = persistenceStatus(portal.owner);
          if (status.pools !== 0) throw new Error('Express integration owner still has pools');
          console.log('Express integration owner drained:', JSON.stringify(status));
        } catch (error) { errors.push(error); }
      }
      if (active === state) {
        for (const key of Object.keys(portalFixture)) delete portalFixture[key];
        active = undefined;
      }
      if (errors.length) throw new AggregateError(errors, 'Express fixture cleanup failed');
    });
  }
  function start() {
    if (closeWork || releaseWork) return Promise.reject(new Error('Express fixture is closed'));
    if (startWork) return startWork;
    if (active) return Promise.reject(new Error('Express fixture already in use'));
    active = state;
    return startWork = Promise.resolve().then(async () => {
      try {
        portal = await create();
        await portal.host.initialize();
        await portal.host.activate();
        await bind(portal, portalFixture, dispose => {
          if (releaseWork) throw new Error('Express fixture is closing');
          resources.push(dispose);
        });
        state.ready = true;
        return portalFixture;
      } catch (failure) {
        try { await release(); } catch (cleanup) {
          throw new AggregateError([failure, cleanup], 'Express fixture setup and cleanup failed');
        }
        throw failure;
      }
    });
  }
  function close() {
    return closeWork ??= Promise.resolve().then(async () => {
      // The failed start already awaits rollback and reports both errors.
      if (startWork) await startWork.catch(() => {});
      await release();
    });
  }
  return { start, close };
}

// Virtual handler probes only. Never install handlers on the listening portal.
function scopedRoutes(own) {
  const handlers = new Map();
  let closed = false;
  own(() => { closed = true; handlers.clear(); });
  function check(path) {
    if (closed) throw new Error('Fixture routes closed');
    if (typeof path !== 'string' || !/^\/__fixture\/[a-z0-9-]+$/.test(path))
      throw new Error('Expected literal fixture path');
  }
  return {
    bind(path, handler) {
      check(path);
      if (typeof handler !== 'function' || handlers.has(path)) throw new Error('Invalid fixture binding');
      handlers.set(path, handler);
    },
    unbind(path) { check(path); handlers.delete(path); },
    invoke(path, ...args) {
      check(path);
      const handler = handlers.get(path);
      if (!handler) throw new Error('Unknown fixture route');
      return handler(...args);
    },
  };
}

module.exports = { portalFixture, current, service, replace, session, scopedRoutes };
