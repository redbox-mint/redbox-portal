import { brandingFixtures, configurationFixtures, referenceFixtures } from "../helpers/serviceRepositories";
import * as sinon from "sinon";
import { from } from "rxjs";
import { createSinonStubLogger } from "../logger.test";

let brandingStub: sinon.SinonStub | undefined;
let configurationStub: sinon.SinonStub | undefined;
let referenceStub: sinon.SinonStub | undefined;

/** Fresh inputs for a domain without installing framework globals. */
function domainDefaults() {
  const collaborators: Record<string, unknown> = {};
  return {
    config: {
      appPath: '/app',
      custom_cache: { cacheExpiry: 3600, checkPeriod: 600 },
      auth: {
        defaultBrand: 'default',
        defaultPortal: 'portal',
        roles: [{ name: 'Admin' }, { name: 'Maintainer' }, { name: 'Researcher' }, { name: 'Guest' }],
      },
      http: {
        rootContext: '',
      },
      appUrl: 'http://localhost:1500',
      environment: 'development',
      figshareDev: {
        enabled: false,
        mode: 'live',
      },
    },
    log: createSinonStubLogger(sinon),
    collaborators,
  };
}

type DomainDefaults = ReturnType<typeof domainDefaults>;
export function createDomainFixture(): DomainDefaults;
export function createDomainFixture<T extends object>(overrides: T): Omit<DomainDefaults, keyof T> & T;
export function createDomainFixture(overrides: object = {}) {
  return { ...domainDefaults(), ...overrides };
}

/**
 * Creates an observable from a promise for use with getObservable mocks
 */
export function toObservable(value: any) {
  return from(Promise.resolve(value));
}

/**
 * Creates a query object that mimics fixture chainable queries.
 * The exec method uses Node-style callback: callback(error, result)
 */
export function createQueryObject(result: any, error: any = null): any {
  const queryObj = {
    exec: function (callback: (err: any, result: any) => void) {
      if (error) {
        callback(error, null);
      } else {
        callback(null, result);
      }
    },
    // Make it Thenable so await works
    then: function (onFulfilled: any, onRejected: any) {
      const query = error ? Promise.reject(error) : Promise.resolve(result);
      return query.then(onFulfilled, onRejected);
    },
    // Support chaining methods
    fetch: sinon.stub().returnsThis(),
    populate: sinon.stub().returnsThis(),
    where: sinon.stub().returnsThis(),
    sort: sinon.stub().returnsThis(),
    limit: sinon.stub().returnsThis(),
    skip: sinon.stub().returnsThis(),
    select: sinon.stub().returnsThis(),
    set: sinon.stub().returnsThis(),
    meta: sinon.stub().returnsThis(),
  };
  return queryObj;
}

/**
 * Creates a fixture operation spies with proper query chain support
 * for use with CoreService.getObservable()
 */
export function createMockModel(name: string): any {
  return {
    find: sinon.stub().returns(createQueryObject([])),
    findOne: sinon.stub().returns(createQueryObject(null)),
    create: sinon.stub().returns(createQueryObject({})),
    update: sinon.stub().returns(createQueryObject([])),
    updateOne: sinon.stub().returns(createQueryObject({})),
    destroy: sinon.stub().returns(createQueryObject([])),
  };
}

/**
 * Helper to configure a model method to return specific data.
 * Use this instead of .resolves() for model methods.
 *
 * Example:
 *   configureModelMethod(mockModel.find, [{ id: 1 }]);
 *   configureModelMethod(mockModel.findOne, { id: 1 });
 *   configureModelMethod(mockModel.create, null, new Error('Failed'));
 */
export function configureModelMethod(stub: sinon.SinonStub, result: any, error: any = null): void {
  stub.returns(createQueryObject(result, error));
}

/** Keep the default Sinon sandbox for suites that restore their own fixtures. */
export function installRepositoryFixtures(): void {
  restoreRepositoryFixtures();
  try {
    brandingStub = sinon.stub(require('../../src/persistence/branding/runtime'), 'getBrandingRepository').callsFake(brandingFixtures);
    configurationStub = sinon.stub(require('../../src/persistence/configuration/runtime'), 'getConfigurationRepositories').callsFake(configurationFixtures);
    referenceStub = sinon.stub(require('../../src/persistence/reference/runtime'), 'getReferenceRepositories').callsFake(referenceFixtures);
  } catch (error) {
    restoreRepositoryFixtures();
    throw error;
  }
}

export function restoreRepositoryFixtures(): void {
  // A suite can call sinon.restore() itself, then a different suite can stub the same getter.
  if (brandingStub && require('../../src/persistence/branding/runtime').getBrandingRepository === brandingStub) {
    brandingStub.restore();
  }
  brandingStub = undefined;
  if (configurationStub && require('../../src/persistence/configuration/runtime').getConfigurationRepositories === configurationStub) {
    configurationStub.restore();
  }
  configurationStub = undefined;
  if (referenceStub && require('../../src/persistence/reference/runtime').getReferenceRepositories === referenceStub) {
    referenceStub.restore();
  }
  referenceStub = undefined;
}

/** Native Mongo lock metadata shared by multiple simulated portal processes. */
export function createBundleLockCollection() {
  type Lock = { owner?: string; expiresAt: Date; cacheToken?: string };
  type Filter = { _id: string; owner?: string; expiresAt?: { $lte?: Date; $gt?: Date } };
  const documents = new Map<string, Lock>();
  const matches = (lock: Lock, filter: Filter) =>
    (filter.owner === undefined || lock.owner === filter.owner) &&
    (filter.expiresAt?.$lte === undefined || lock.expiresAt <= filter.expiresAt.$lte) &&
    (filter.expiresAt?.$gt === undefined || lock.expiresAt > filter.expiresAt.$gt);
  return {
    documents,
    findOne: async (filter: Filter) => {
      const lock = documents.get(filter._id);
      return lock && matches(lock, filter) ? { ...lock } : null;
    },
    updateOne: async (filter: Filter, update: { $set?: Partial<Lock>; $unset?: { owner?: string }; $max?: { expiresAt: Date } }, options?: { upsert?: boolean }) => {
      const lock = documents.get(filter._id);
      const matched = lock !== undefined && matches(lock, filter);
      if (!matched && !options?.upsert) return { matchedCount: 0 };
      if (!matched && lock) throw Object.assign(new Error('Duplicate key'), { code: 11000 });
      const next = { ...(lock ?? { expiresAt: new Date(0) }), ...update.$set };
      if (update.$max && next.expiresAt < update.$max.expiresAt) next.expiresAt = update.$max.expiresAt;
      if (update.$unset?.owner !== undefined) delete next.owner;
      documents.set(filter._id, next);
      return { matchedCount: matched ? 1 : 0 };
    }
  };
}
