import assert from 'node:assert/strict';
import { loadPortalConfiguration } from '../../src/configuration/portal.js';
import { reporting } from '../../src/config/reporting.config.js';
import { recordTypes } from './fixtures.js';

describe('Reporting portal configuration', () => {
  const env = { REDBOX_SESSION_SECRET: 'reporting-test-disposable-session-secret' };
  const extensions = (config: Record<string, unknown>) => ({
    providers: [{ name: 'reporting-test', declaration: { config } }],
  });

  it('defaults to disabled and merges limits and record type policy under an explicit opt-in', async () => {
    assert.deepEqual((await loadPortalConfiguration({ env })).reporting, reporting);
    const config = await loadPortalConfiguration({
      env: { ...env, REDBOX_REPORTING_ENABLED: 'true' },
      extensions: extensions({ reporting: { limits: { maxPageSize: 8 } }, recordtype: recordTypes }),
    });
    assert.equal(config.reporting.enabled, true);
    assert.deepEqual(config.reporting.limits, { ...reporting.limits, maxPageSize: 8 });
    assert.deepEqual(config.recordtype.rdmp.reporting, recordTypes.rdmp.reporting);
  });

  it('rejects invalid reporting limits before startup', async () => {
    await assert.rejects(
      loadPortalConfiguration({ env, extensions: extensions({ reporting: { limits: { maxPageSize: 101 } } }) }),
      /reporting/
    );
  });
});
