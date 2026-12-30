import { Effect } from 'effect';
import { expect } from 'chai';
import { Observable, of } from 'rxjs';
import { createActionExecutionOperation } from '../../src/action-execution/index.js';
import { RecordHookCoordinator, validateRecordHookConfiguration } from '../../src/services/record-hooks/coordinator.js';

type AnyRecord = Record<string, unknown>;

function coordinator(
  resolveHook: (hook: AnyRecord) => (...args: unknown[]) => unknown,
  logger?: {
    debug?: (...args: any[]) => void;
    info?: (...args: any[]) => void;
    warn?: (...args: any[]) => void;
    error?: (...args: any[]) => void;
  }
) {
  return new RecordHookCoordinator({
    operation: createActionExecutionOperation('onCreate'),
    dependencies: { logger },
    resolveHook: hook => resolveHook(hook as AnyRecord),
  });
}

function tick(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

describe('record-hook legacy compatibility characterization', function () {
  it('passes immutable server operation context without shifting legacy arguments or trusting candidate context', async function () {
    const actor = { username: 'user' };
    const record = { operation: 'create', metadata: { operation: 'create' } };
    const options = { operation: 'create', retained: true };
    for (const [operationMode, hookMode, expected] of [
      ['onCreate', 'onTransitionWorkflow', 'create'],
      ['onUpdate', 'onUpdate', 'update'],
      ['onTransitionWorkflow', 'onTransitionWorkflow', 'update'],
      ['onDelete', 'onDelete', 'delete'],
    ] as const) {
      const calls: unknown[][] = [];
      const instance = new RecordHookCoordinator({
        operation: createActionExecutionOperation(operationMode),
        resolveHook:
          () =>
          (...args: unknown[]) => {
            calls.push(args);
            return args[1];
          },
      });
      await instance.runPre(
        'oid-1',
        record,
        {
          hooks: { [hookMode]: { pre: [{ function: 'capture', options }] } },
        },
        hookMode,
        actor
      );
      expect(calls).to.have.length(1);
      expect(calls[0].slice(0, 5)).to.deep.equal(['oid-1', record, options, actor, undefined]);
      expect(calls[0][5]).to.deep.equal({ operation: expected });
      expect(Object.isFrozen(calls[0][5])).to.equal(true);
    }
  });

  it('preserves plain, Promise, Observable, and native Effect pre-hook values', async function () {
    const values = await Promise.all([
      coordinator(() => () => 'plain').runPre(
        null,
        {},
        { hooks: { onCreate: { pre: [{ function: 'plain' }] } } },
        'onCreate',
        {}
      ),
      coordinator(() => () => Promise.resolve('promise')).runPre(
        null,
        {},
        { hooks: { onCreate: { pre: [{ function: 'promise' }] } } },
        'onCreate',
        {}
      ),
      coordinator(() => () => of('observable')).runPre(
        null,
        {},
        { hooks: { onCreate: { pre: [{ function: 'observable' }] } } },
        'onCreate',
        {}
      ),
      coordinator(() => () => Effect.succeed('effect')).runPre(
        null,
        {},
        { hooks: { onCreate: { pre: [{ function: 'effect' }] } } },
        'onCreate',
        {}
      ),
    ]);

    expect(values.map(result => result.record)).to.deep.equal(['plain', 'promise', 'observable', 'effect']);
  });

  it('preserves sequential record threading and fail-fast omission', async function () {
    const invoked: string[] = [];
    const recordType = {
      hooks: {
        onCreate: {
          pre: [{ function: 'first' }, { function: 'second' }, { function: 'never' }],
        },
      },
    };
    const result = await coordinator(hook => {
      const name = String(hook.function);
      return (_oid, record) => {
        invoked.push(name);
        if (name === 'second') {
          throw new Error('legacy stop');
        }
        return { ...(record as AnyRecord), first: true };
      };
    }).runPre('oid-1', { initial: true }, recordType, 'onCreate', { username: 'user' });

    expect(invoked).to.deep.equal(['first', 'second']);
    expect(result.record).to.deep.equal({ initial: true, first: true });
    expect(result.report.actions.map(action => action.status)).to.deep.equal(['succeeded', 'failed', 'skipped']);
  });

  it('locks the postSync record-return and in-place response mutation quirk', async function () {
    const recordType = {
      hooks: {
        onCreate: {
          postSync: [
            { function: 'record', options: { returnType: 'record' } },
            { function: 'response', options: { returnType: 'response' } },
          ],
        },
      },
    };
    const seen: AnyRecord[] = [];
    const result = await coordinator(hook => {
      if (hook.function === 'record') {
        return (_oid, record, _options, _user, response) => {
          seen.push({ record: record as AnyRecord, response: response as AnyRecord });
          (response as AnyRecord).workspaceOid = 'workspace-1';
          return { ...(record as AnyRecord), transformed: true };
        };
      }
      return (_oid, record, _options, _user, response) => {
        seen.push({ record: record as AnyRecord, response: response as AnyRecord });
        (response as AnyRecord).workspaceData = { linked: true };
        return {
          success: false,
          message: 'legacy response',
          data: { accepted: true },
          metadata: { warning: true },
          oid: 'must-not-replace',
          secret: 'must-not-leak',
        };
      };
    }).runPostSync('oid-1', { original: true }, recordType, 'onCreate', {}, { oid: 'oid-1', success: true });

    expect(result.record).to.deep.equal({ original: true, transformed: true });
    expect(seen[1].record).to.deep.equal({ original: true, transformed: true });
    expect(result.response).to.deep.include({
      oid: 'oid-1',
      success: false,
      message: 'legacy response',
      data: { accepted: true },
      metadata: { warning: true },
      workspaceOid: 'workspace-1',
      workspaceData: { linked: true },
    });
    expect(result.response).not.to.have.property('secret');
  });

  it('preserves detached invocation order, overlap, ignored returns, and swallowed failures', async function () {
    const invoked: string[] = [];
    const completed: string[] = [];
    const errors: unknown[] = [];
    let resolveFirst!: () => void;
    let resolveSecond!: () => void;
    const recordType = {
      hooks: {
        onCreate: {
          post: [{ function: 'first' }, { function: 'second' }, { function: 'failure' }],
        },
      },
    };
    const result = coordinator(
      hook => {
        if (hook.function === 'first') {
          return () => {
            invoked.push('first');
            return new Promise<void>(resolve => {
              resolveFirst = () => {
                completed.push('first');
                resolve();
              };
            });
          };
        }
        if (hook.function === 'second') {
          return () => {
            invoked.push('second');
            return new Promise<void>(resolve => {
              resolveSecond = () => {
                completed.push('second');
                resolve();
              };
            });
          };
        }
        return () => {
          invoked.push('failure');
          throw new Error('detached failure');
        };
      },
      { error: (_message, error) => errors.push(error) }
    ).dispatchPost('oid-1', { value: true }, recordType, 'onCreate', { username: 'user' });

    expect(result.report.status).to.equal('dispatched');
    await tick();
    expect(invoked).to.deep.equal(['first', 'second', 'failure']);
    resolveSecond();
    resolveFirst();
    await tick();
    expect(completed).to.deep.equal(['second', 'first']);
    expect(errors).to.have.length(1);
  });

  it('skips one malformed detached definition and still dispatches later hooks', async function () {
    const invoked: string[] = [];
    const warnings: unknown[] = [];
    const recordType = {
      hooks: {
        onCreate: {
          post: [{ function: '' }, { function: 'valid' }],
        },
      },
    };
    const result = coordinator(
      hook => () => {
        invoked.push(String(hook.function));
        return undefined;
      },
      { warn: (_message, fields) => warnings.push(fields) }
    ).dispatchPost('oid-1', {}, recordType, 'onCreate', {});

    await tick();
    expect(result.report.actions.map(action => action.actionId)).to.have.length(1);
    expect(invoked).to.deep.equal(['valid']);
    expect(warnings).to.have.length(1);
  });

  it('captures Observable failure and synchronous detached throws without leaking the cause', async function () {
    const errors: Array<Record<string, unknown>> = [];
    const recordType = {
      hooks: {
        onCreate: {
          post: [{ function: 'observable' }, { function: 'throw' }],
        },
      },
    };
    coordinator(
      hook => () =>
        hook.function === 'observable'
          ? new Observable(subscriber => subscriber.error({ secret: 'do-not-log' }))
          : (() => {
              throw new Error('secret throw');
            })(),
      {
        error: (_message, fields) => errors.push(fields as Record<string, unknown>),
      }
    ).dispatchPost('oid-1', {}, recordType, 'onCreate', {});
    await tick();

    expect(errors).to.have.length(2);
    expect(JSON.stringify(errors)).not.to.include('secret');
  });
});

describe('nested record hook validation', () => {
  for (const nested of [[{ function: 'institution.missing' }], [null], {}]) {
    it(`rejects invalid notification callbacks before the parent hook can send (${JSON.stringify(nested)})`, () => {
      let calls = 0;
      const parent = () => {
        calls++;
      };
      const resolve = (hook: unknown) => {
        if ((hook as { function: string }).function !== 'email.sendRecordNotification')
          throw new Error('Unregistered hook');
        return parent;
      };
      expect(() =>
        validateRecordHookConfiguration(
          {
            hooks: {
              onCreate: { pre: [{ function: 'email.sendRecordNotification', options: { onNotifySuccess: nested } }] },
            },
          },
          ['onCreate'],
          resolve
        )
      ).to.throw();
      expect(calls).to.equal(0);
    });
  }
});
