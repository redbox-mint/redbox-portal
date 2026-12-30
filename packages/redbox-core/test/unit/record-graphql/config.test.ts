import assert from 'node:assert/strict';
import { loadPortalConfiguration } from '../../../src/configuration/portal.js';
import { recordGraphql } from '../../../src/config/recordGraphql.config.js';

describe('Portal record GraphQL configuration', () => {
  const env = { REDBOX_SESSION_SECRET: 'fixture-configuration-secret-at-least-32-characters' };
  it('defaults to disabled and accepts an explicit switch and shared cursor secret', async () => {
    assert.deepEqual((await loadPortalConfiguration({ env })).recordGraphql, recordGraphql);
    const cursorSecret = 'fixture-graphql-cursor-secret-at-least-32-characters';
    const config = await loadPortalConfiguration({
      env: {
        ...env,
        REDBOX_RECORD_GRAPHQL_ENABLED: 'true',
        REDBOX_RECORD_GRAPHQL_CURSOR_SECRET: cursorSecret,
      },
    });
    assert.deepEqual(config.recordGraphql, { ...recordGraphql, enabled: true, cursorSecret });
  });
  it('rejects malformed configuration during startup', async () => {
    await assert.rejects(
      loadPortalConfiguration({ env: { ...env, REDBOX_RECORD_GRAPHQL_ENABLED: 'bad' } }),
      /recordGraphql/
    );
    await assert.rejects(
      loadPortalConfiguration({ env: { ...env, REDBOX_RECORD_GRAPHQL_CURSOR_SECRET: 'short' } }),
      /recordGraphql/
    );
  });
});
