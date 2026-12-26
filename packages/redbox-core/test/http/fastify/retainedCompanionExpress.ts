// The refreshed Express reference includes its original logging boundary and send-token helper.
export async function retainedCompanionExpress() {
  const reference = require('./fixtures/retained-f2.cjs').retainedModules();
  const implementation = reference.load('http/express/companion');
  return {
    ...implementation,
    revision: '9e1fc2e02',
    sha256: reference.hashes.companion,
    close: reference.close,
  };
}
