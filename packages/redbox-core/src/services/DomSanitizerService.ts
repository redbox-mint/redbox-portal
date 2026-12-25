import { Services as core } from '../CoreService';
import domPurify = require('dompurify');
import type { DomPurifyInstance, DomSanitizerInput } from '../forms/DomSanitizer';
import { Services as Owned } from '../forms/DomSanitizer';
export * from '../forms/DomSanitizer';

type WindowLike = {
  document?: unknown;
};

const isDomPurifyInstance = (candidate: unknown): candidate is DomPurifyInstance => {
  if (!candidate || (typeof candidate !== 'object' && typeof candidate !== 'function')) {
    return false;
  }
  const record = candidate as Record<string, unknown>;
  return typeof record.sanitize === 'function' &&
    typeof record.addHook === 'function' &&
    typeof record.removeHook === 'function';
};

/** Use a supplied browser window or lazily cache a JSDOM window for sanitisation. */
const getWindow = () => {
  const globalCache = globalThis as typeof globalThis & {
    window?: WindowLike;
    DOMPurify?: DomPurifyInstance;
    __domSanitizerWindow?: WindowLike;
  } & Record<string, unknown>;
  const globalWindow = globalCache.window;
  if (globalWindow && typeof globalWindow.document !== 'undefined') {
    return globalWindow;
  }

  const cacheKey = '__domSanitizerWindow';
  if (!globalCache[cacheKey]) {
    const { JSDOM } = require('jsdom') as typeof import('jsdom');
    const { window } = new JSDOM('', { pretendToBeVisual: true });
    globalCache[cacheKey] = window;
  }

  return globalCache[cacheKey] as WindowLike;
};

const instantiateDomPurify = (factoryModule: unknown): DomPurifyInstance | null => {
  if (!factoryModule) {
    return null;
  }

  const windowRef = getWindow();

  const tryGet = (candidate: unknown) => (isDomPurifyInstance(candidate) ? candidate : null);
  const moduleRecord = (typeof factoryModule === 'object' || typeof factoryModule === 'function')
    ? (factoryModule as Record<string, unknown>)
    : null;

  const candidates = [
    () => tryGet(factoryModule),
    () => tryGet(moduleRecord?.default),
    () => tryGet(moduleRecord?.DOMPurify),
    () => {
      const createDOMPurify = moduleRecord?.createDOMPurify;
      if (typeof createDOMPurify === 'function') {
        return tryGet((createDOMPurify as (window: WindowLike) => unknown)(windowRef));
      }
      return null;
    },
    () => {
      if (typeof factoryModule === 'function') {
        return tryGet((factoryModule as (window: WindowLike) => unknown)(windowRef));
      }
      return null;
    },
    () => {
      const defaultExport = moduleRecord?.default;
      if (typeof defaultExport === 'function') {
        return tryGet((defaultExport as (window: WindowLike) => unknown)(windowRef));
      }
      return null;
    },
  ];

  for (const resolver of candidates) {
    try {
      const instance = resolver();
      if (instance) {
        return instance;
      }
    } catch (error) {
      sails?.log?.silly?.('DomSanitizerService:: DOMPurify instantiation attempt failed', error);
    }
  }

  return null;
};

const initialiseDOMPurify = (): DomPurifyInstance => {
  const instanceFromDomPurify = instantiateDomPurify(domPurify);
  if (instanceFromDomPurify) {
    return instanceFromDomPurify;
  }

  throw new Error('DomSanitizerService: Failed to initialise DOMPurify with hook support');
};

// Mounted hooks can load core through a second package path. Share the state of
// the warm-up of the common DOM window while keeping each module's hooks local.
const warmUpKey = Symbol.for(`@researchdatabox/redbox-core/domSanitizerWarmUp/${domPurify.version}`);
const state = globalThis as typeof globalThis & {
  [warmUpKey]?: { attempted: boolean; ready: boolean };
};
const warmUpState = (state[warmUpKey] ??= { attempted: false, ready: false });
let purifier: DomPurifyInstance | undefined;

/** Cache the purifier on first use, leaving failed initialisation available for retry. */
const getDOMPurify = (): DomPurifyInstance => {
  if (!purifier) {
    purifier = initialiseDOMPurify();
    warmUpState.ready = true;
  }
  return purifier;
};

/**
 * Report readiness of the shared DOM window for this DOMPurify version.
 * Another module copy can still initialise its own purifier on first use.
 */
export function getSanitizerState(): 'cold' | 'warm' {
  return warmUpState.ready ? 'warm' : 'cold';
}

/**
 * Initialise the common JSDOM window and this module's purifier at startup.
 * Attempt warm-up once per DOMPurify version and leave lazy initialisation
 * available if the attempt fails.
 */
export function warmSanitizer(): 'cold' | 'warm' {
  if (warmUpState.ready || warmUpState.attempted) {
    return getSanitizerState();
  }
  warmUpState.attempted = true;
  const started = process.hrtime.bigint();
  try {
    getDOMPurify();
  } catch (error) {
    try {
      sails.log.warn('DomSanitizerService:: sanitizer warm-up failed; falling back to lazy initialisation', error);
    } catch {
      // Leave the lazy fallback available even if the logger is unavailable.
    }
    return 'cold';
  }
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  try {
    sails.log.verbose(`DomSanitizerService:: sanitizer warmed in ${elapsedMs.toFixed(1)}ms`);
  } catch {
    // Diagnostics must not prevent startup.
  }
  return 'warm';
}

// Preserve the global export for hooks without creating a DOM on module import.
Object.defineProperty(globalThis, 'DOMPurify', {
  configurable: true,
  enumerable: true,
  get: getDOMPurify,
  set: (value: unknown) => {
    Object.defineProperty(globalThis, 'DOMPurify', {
      configurable: true,
      enumerable: true,
      writable: true,
      value,
    });
  },
});

const createDOMPurifyForCall = (): DomPurifyInstance => {
  const windowRef = getWindow();
  const moduleRecord = (typeof domPurify === 'object' || typeof domPurify === 'function')
    ? (domPurify as unknown as Record<string, unknown>)
    : null;

  const createDOMPurify = (typeof moduleRecord?.createDOMPurify === 'function' && moduleRecord.createDOMPurify) ||
    (typeof domPurify === 'function' && domPurify) ||
    (typeof moduleRecord?.default === 'function' && moduleRecord.default) ||
    null;

  if (typeof createDOMPurify === 'function') {
    try {
      const instance = (createDOMPurify as (window: WindowLike) => unknown)(windowRef);
      if (isDomPurifyInstance(instance)) {
        return instance;
      }
    } catch (error) {
      sails?.log?.silly?.('DomSanitizerService:: per-call DOMPurify creation failed, falling back', error);
    }
  }

  const fallback = instantiateDomPurify(domPurify);
  if (fallback) {
    return fallback;
  }

  throw new Error('DomSanitizerService: Failed to initialise DOMPurify instance for sanitize call');
};

export namespace Services {
  export class DomSanitizer extends core.Core.Service {
    // Preserve the prototype methods exposed by the previous PopulateExportedMethods decorator.
    protected override _exportedMethods = [
      'getMaxBytes',
      'sanitizeWithProfile',
      'sanitizeEmail',
      'getDOMPurifyConfig',
      'validateHrefAttributes',
      'inspectSvgStructure',
      'sanitize',
    ];
    private readonly owner: Owned.DomSanitizer;

    constructor(input?: DomSanitizerInput) {
      super();
      const service = this;
      this.owner = new Owned.DomSanitizer(
        input ?? {
          get config() {
            return sails.config;
          },
          get log() {
            return service.logger;
          },
          sharedPurifier: getDOMPurify,
          freshPurifier: createDOMPurifyForCall,
        },
      );
    }

    public getMaxBytes(
      ...args: Parameters<Owned.DomSanitizer['getMaxBytes']>
    ): ReturnType<Owned.DomSanitizer['getMaxBytes']> {
      return this.owner.getMaxBytes(...args);
    }

    public sanitizeWithProfile(
      ...args: Parameters<Owned.DomSanitizer['sanitizeWithProfile']>
    ): ReturnType<Owned.DomSanitizer['sanitizeWithProfile']> {
      return this.owner.sanitizeWithProfile(...args);
    }

    public sanitizeEmail(
      ...args: Parameters<Owned.DomSanitizer['sanitizeEmail']>
    ): ReturnType<Owned.DomSanitizer['sanitizeEmail']> {
      return this.owner.sanitizeEmail(...args);
    }

    public sanitize(...args: Parameters<Owned.DomSanitizer['sanitize']>): ReturnType<Owned.DomSanitizer['sanitize']> {
      return this.owner.sanitize(...args);
    }

    public getDOMPurifyConfig(
      ...args: Parameters<Owned.DomSanitizer['getDOMPurifyConfig']>
    ): ReturnType<Owned.DomSanitizer['getDOMPurifyConfig']> {
      return this.owner.getDOMPurifyConfig(...args);
    }

    public validateHrefAttributes(
      ...args: Parameters<Owned.DomSanitizer['validateHrefAttributes']>
    ): ReturnType<Owned.DomSanitizer['validateHrefAttributes']> {
      return this.owner.validateHrefAttributes(...args);
    }

    public inspectSvgStructure(
      ...args: Parameters<Owned.DomSanitizer['inspectSvgStructure']>
    ): ReturnType<Owned.DomSanitizer['inspectSvgStructure']> {
      return this.owner.inspectSvgStructure(...args);
    }

    public close(...args: Parameters<Owned.DomSanitizer['close']>): ReturnType<Owned.DomSanitizer['close']> {
      return this.owner.close(...args);
    }

    public getPurifier(
      ...args: Parameters<Owned.DomSanitizer['getPurifier']>
    ): ReturnType<Owned.DomSanitizer['getPurifier']> {
      return this.owner.getPurifier(...args);
    }
  }
}

export default Services;

declare global {
  let DomSanitizerService: Services.DomSanitizer;
}
