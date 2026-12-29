import Module = require('module');
import domPurify = require('dompurify');
import * as sinon from 'sinon';
import { createSinonStubLogger } from '../logger.test';
import { getSanitizerState, warmSanitizer } from '../../src/services/DomSanitizerService';
import { dompurify } from '../../src/config/dompurify.config';

let expect: Chai.ExpectStatic;

type SanitizerModule = typeof import('../../src/forms/DomSanitizer');
type ModuleLoader = (request: string, parent: unknown, isMain: boolean) => unknown;
type ModuleWithLoader = { _load: ModuleLoader };

const servicePath = require.resolve('../../src/forms/DomSanitizer');
const otherVersion = 'warmup-test-other-version';
const otherDomPurify = Object.assign(
  (...args: Parameters<typeof domPurify>) => domPurify(...args),
  { version: otherVersion }
);

describe('DomSanitizerService warm-up', function () {
  let log: ReturnType<typeof createSinonStubLogger>;
  const owners: SanitizerModule['Services']['DomSanitizer']['prototype'][] = [];
  let jsdomLoads: number;
  let failJsdomLoads: number;
  let useOtherVersion: boolean;
  let loadSpy: sinon.SinonStub;
  let savedModule: NodeModule | undefined;
  const loadFreshModule = () => {
    delete require.cache[servicePath];
    const module: SanitizerModule = require(servicePath);
    const owner = new module.Services.DomSanitizer({
      log, config: { dompurify: { ...dompurify, profiles: {
        ...dompurify.profiles, minimal: { ALLOWED_TAGS: ['b'] },
      } } },
    });
    owners.push(owner);
    return owner;
  };

  before(async function () {
    ({ expect } = await import('chai'));
  });

  beforeEach(function () {
    savedModule = require.cache[servicePath];
    jsdomLoads = 0;
    failJsdomLoads = 0;
    useOtherVersion = false;
    log = createSinonStubLogger(sinon);

    const moduleWithLoader = Module as typeof Module & ModuleWithLoader;
    const originalLoad = moduleWithLoader._load;
    loadSpy = sinon.stub(moduleWithLoader, '_load').callsFake((request, parent, isMain) => {
      if (request === 'dompurify' && useOtherVersion) return otherDomPurify;
      if (request === 'jsdom') {
        jsdomLoads += 1;
        if (failJsdomLoads > 0) {
          failJsdomLoads -= 1;
          throw new Error('simulated jsdom load failure');
        }
      }
      return originalLoad.call(Module, request, parent, isMain);
    });
  });

  afterEach(async function () {
    sinon.restore();
    delete require.cache[servicePath];
    if (savedModule) require.cache[servicePath] = savedModule;
    for (const owner of owners.splice(0)) await owner.close();
  });

  it('does not load JSDOM when the module is only imported', function () {
    const sanitizer = loadFreshModule();

    expect(getSanitizerState(sanitizer)).to.equal('cold');
    expect(jsdomLoads).to.equal(0);
    expect(loadSpy.calledWith('jsdom')).to.equal(false);
  });

  it('reports cold then warm and warms once, idempotently', function () {
    const sanitizer = loadFreshModule();

    expect(getSanitizerState(sanitizer)).to.equal('cold');
    expect(warmSanitizer(sanitizer)).to.equal('warm');
    const purifier = sanitizer.getPurifier();
    expect(getSanitizerState(sanitizer)).to.equal('warm');
    expect(jsdomLoads).to.equal(1);
    expect(warmSanitizer(sanitizer)).to.equal('warm');
    expect(sanitizer.getPurifier()).to.equal(purifier);
    expect(warmSanitizer(sanitizer)).to.equal('warm');
    expect(sanitizer.getPurifier()).to.equal(purifier);
    expect(jsdomLoads).to.equal(1);
    expect((log.warn as sinon.SinonStub).called).to.equal(false);
  });

  it('keeps warm-state reads side-effect free', function () {
    const sanitizer = loadFreshModule();

    getSanitizerState(sanitizer);
    getSanitizerState(sanitizer);

    expect(jsdomLoads).to.equal(0);
    expect((log.verbose as sinon.SinonStub).called).to.equal(false);
  });

  it('isolates warm-up state and purifiers across module copies and closes each owner', async function () {
    const first = loadFreshModule();
    const purifier = first.getPurifier();
    const second = loadFreshModule();
    expect(first).not.to.equal(second);
    expect(first.getSanitizerState()).to.equal('warm');
    expect(second.getSanitizerState()).to.equal('cold');
    expect(second.getPurifier()).not.to.equal(purifier);
    expect(jsdomLoads).to.equal(2);
    await first.close();
    expect(first.getSanitizerState()).to.equal('cold');
    expect(second.getSanitizerState()).to.equal('warm');
  });

  it('keeps a separate purifier for another installed DOMPurify version', function () {
    const first = loadFreshModule();
    const purifier = first.getPurifier();

    useOtherVersion = true;
    const other = loadFreshModule();
    expect(other.getSanitizerState()).to.equal('cold');
    expect(other.getPurifier()).not.to.equal(purifier);
    expect(other.getSanitizerState()).to.equal('warm');
    expect(first.getSanitizerState()).to.equal('warm');
  });

  it('propagates warm-up failure, stays cold, and recovers through lazy initialisation', function () {
    const sanitizer = loadFreshModule();
    failJsdomLoads = 1;

    expect(() => warmSanitizer(sanitizer)).to.throw('simulated jsdom load failure');
    expect(getSanitizerState(sanitizer)).to.equal('cold');
    expect(jsdomLoads).to.equal(1);
    expect(sanitizer.sanitizeWithProfile('<b>ok</b><script>x</script>', 'minimal')).to.equal('<b>ok</b>');

    expect(getSanitizerState(sanitizer)).to.equal('warm');
    expect(jsdomLoads).to.equal(2);
  });

  it('warms independently of a throwing verbose logger', function () {
    const sanitizer = loadFreshModule();
    (log.verbose as sinon.SinonStub).throws(new Error('logger unavailable'));
    expect(warmSanitizer(sanitizer)).to.equal('warm');
    expect(getSanitizerState(sanitizer)).to.equal('warm');
  });
});
