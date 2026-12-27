import assert from 'node:assert/strict';
import sinon from 'sinon';

/** Restore partial installations too, without touching another fixture's stubs. */
export function retainedMounts(build: (sandbox: sinon.SinonSandbox) => readonly { callCount: number }[]) {
  const sandbox = sinon.createSandbox();
  try {
    const stubs = build(sandbox);
    return () => {
      try {
        for (const stub of stubs) assert.equal(stub.callCount, 1, 'Retained production mount must run exactly once');
      } finally {
        sandbox.restore();
      }
    };
  } catch (error) {
    sandbox.restore();
    throw error;
  }
}
