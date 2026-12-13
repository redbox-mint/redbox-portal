import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { nothingLogger } from '@researchdatabox/sails-ng-common';
import { firstValueFrom } from 'rxjs';
import { recordServiceChronicle } from '../../src/utilities/serviceChronicle';
import { Services } from '../../src/CoreService';
import { PopulateExportedMethods } from '../../src/decorator/PopulateExportedMethods.decorator';
import { RequestChronicleHelper } from '../../src/utilities/RequestChronicle';
import { runWithRequestChronicle } from '../../src/utilities/RequestChronicleContext';

class Probe extends Services.Core.Service {
  register() { return this.registerSailsHook('on', 'ready', () => {}); }
  record(errors: unknown[] = []) { this.updateChronicle({ operation: 'probe' }, errors, 'info'); }
  trigger() { return this.metTriggerCondition(null, {}, { forceRun: true }); }
  query(work: () => Promise<number>) { return this.getObservable<number>(work); }
}

describe('Core service ownership', () => {
  let host: PropertyDescriptor | undefined;
  let mode: string | undefined;
  beforeEach(() => {
    host = Object.getOwnPropertyDescriptor(globalThis, 'sails');
    mode = process.env.sails_redbox__mochaTesting;
    delete process.env.sails_redbox__mochaTesting;
  });
  afterEach(() => {
    if (host) Object.defineProperty(globalThis, 'sails', host);
    else Reflect.deleteProperty(globalThis, 'sails');
    if (mode === undefined) delete process.env.sails_redbox__mochaTesting;
    else process.env.sails_redbox__mochaTesting = mode;
  });

  it('leaves imports and hooks to the explicit owner and keeps logger receivers isolated', async () => {
    const calls: string[] = [];
    Object.defineProperty(globalThis, 'sails', {
      configurable: true,
      get() { calls.push('host'); throw new Error('unexpected host lookup'); },
    });
    class Owned extends Probe {
      protected override async processDynamicImports() { calls.push('import'); }
      protected override onDynamicImportsCompleted() { calls.push('ready'); }
    }
    const logger = (name: string) => ({ ...nothingLogger, name, info() { calls.push(this.name); } });
    const first = new Owned(logger('first'));
    const second = new Owned(logger('second'));
    assert.equal(first.register(), false);
    first.record();
    second.record();
    await setImmediate();
    assert.deepEqual(calls, ['first', 'second']);
  });

  it('uses callable loggers as receivers for standalone and owned writes without invoking them', async () => {
    const calls: string[] = [];
    const logger = Object.assign(() => calls.push('invoked'), nothingLogger, {
      info() { calls.push(this === logger ? 'info' : 'unbound'); },
      error() { calls.push(this === logger ? 'error' : 'unbound'); },
    });
    const failure = new Error('controlled');
    recordServiceChronicle(logger, { operation: 'direct' }, [], 'info');
    recordServiceChronicle(logger, { operation: 'direct' }, [failure]);
    assert.deepEqual(calls, ['info', 'error']);

    Object.defineProperty(globalThis, 'sails', { configurable: true, get() { calls.push('host'); } });
    class Owned extends Probe {
      protected override async processDynamicImports() { calls.push('import'); }
      protected override onDynamicImportsCompleted() { calls.push('ready'); }
    }
    const service = new Owned(logger);
    service.record();
    service.record([failure]);
    await setImmediate();
    assert.deepEqual(calls, ['info', 'error', 'info', 'error']);
  });

  it('keeps host startup for forwarded repository and options arguments even when verbose fails', async () => {
    const calls: string[] = [];
    Object.defineProperty(globalThis, 'sails', { configurable: true, value: {
      log: { ...nothingLogger, verbose() { throw new Error('transport'); } },
      on(event: string) { calls.push(event); },
    } });
    class Legacy extends Probe {
      protected override async processDynamicImports() { calls.push('import'); }
      protected override onDynamicImportsCompleted() { calls.push('complete'); }
    }
    for (const argument of [() => ({}), { log: nothingLogger }, null]) {
      const service: Legacy = Reflect.construct(Legacy, [argument]);
      assert.equal(service.register(), true);
      await setImmediate();
      assert.deepEqual(calls.splice(0), ['import', 'ready', 'complete']);
    }
  });

  it('records active errors without resolving a broken logger and isolates local logging failures', () => {
    const service = new Probe(nothingLogger);
    let reads = 0;
    Object.defineProperty(service, 'logger', { get() { reads++; throw new Error('logger unavailable'); } });
    const helper = RequestChronicleHelper.fromReq(nothingLogger, { options: {} } as Sails.Req);
    helper.start();
    runWithRequestChronicle(helper, () => service.record([new Error('retained')]));
    assert.equal(reads, 0);
    assert.equal(helper.data.operation, 'probe');
    assert.equal(helper.data.errors?.length, 1);
    service.record();
    assert.equal(service.trigger(), 'true');
    assert.equal(reads, 2);
  });

  it('keeps optional config and bound production exports while rejecting protected and missing names', () => {
    const errors: unknown[] = [];
    const logger = { ...nothingLogger, error(message: unknown) { errors.push(message); } };
    assert.equal(Object.hasOwn(new Probe(logger).exports(), '_config'), false);
    assert.deepEqual(errors, []);
    class Configured extends Probe {
      protected override _exportedMethods = ['label', '_hidden', 'missing', 'constructor'];
      _config = { label: 'example' };
      label() { return this._config.label; }
      get _hidden(): never { throw new Error('protected getter'); }
    }
    const service = new Configured(logger);
    const methods = service.exports();
    assert.deepEqual(Object.keys(methods).sort(), ['_config', 'convertToType', 'label']);
    assert.equal(methods._config, service._config);
    const label = methods.label;
    assert.equal(typeof label === 'function' && label(), 'example');
    assert.equal(errors.length, 3);
  });

  it('shares a lazy rejection across concurrent and later subscribers', async () => {
    const service = new Probe(nothingLogger);
    let attempts = 0;
    const failure = new Error('repository');
    const result = service.query(async () => { attempts++; throw failure; });
    assert.equal(attempts, 0);
    const check = () => assert.rejects(firstValueFrom(result), error => error === failure);
    await Promise.all([check(), check()]);
    await check();
    assert.equal(attempts, 1);
  });

  it('omits constructor data shadowing a decorated method but allows declared data and overrides', () => {
    @PopulateExportedMethods
    class Reports extends Probe {
      constructor() {
        super(nothingLogger);
        Object.defineProperty(this, 'config', { value: { internal: true } });
      }
      config() { return 'public'; }
      summary() { return 'base'; }
    }
    class Hook extends Reports {
      publicLabel = 'declared';
      constructor() {
        super();
        this._exportedMethods.push('publicLabel');
      }
      override summary() { return this.publicLabel; }
    }
    const methods = new Hook().exports();
    assert.equal(Object.hasOwn(methods, 'config'), false);
    assert.equal(methods.publicLabel, 'declared');
    const summary = methods.summary;
    assert.equal(typeof summary === 'function' && summary(), 'declared');
  });

  it('preserves decorated class names and respects accessor shadows in both export modes', () => {
    @PopulateExportedMethods
    class Reports extends Probe {
      title = 'report';
      read() { return this.title; }
      hiddenByHook() { return 'base'; }
      _private() { return 'private'; }
      get unsafe(): never { throw new Error('getter'); }
    }
    class Hook extends Reports {}
    Object.defineProperty(Hook.prototype, 'hiddenByHook', { get() { throw new Error('shadow'); } });
    assert.equal(Reports.name, 'Reports');
    const hook = new Hook(nothingLogger);
    for (const testing of ['false', 'true']) {
      process.env.sails_redbox__mochaTesting = testing;
      const methods = hook.exports();
      const read = methods.read;
      assert.equal(typeof read === 'function' && read(), 'report');
      assert.equal(Object.hasOwn(methods, 'hiddenByHook'), false);
      assert.equal(Object.hasOwn(methods, 'unsafe'), false);
      assert.equal(Object.hasOwn(methods, '_private'), testing === 'true');
      assert.equal(Object.hasOwn(methods, 'trigger'), testing === 'true');
    }
  });
});
