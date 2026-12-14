import assert from 'node:assert/strict';
import { firstValueFrom } from 'rxjs';
import * as sinon from 'sinon';
import { SOLR_EXACT_ACL_FIELDS, type SolrCoreSchema } from '../../src/config/solr.config';
import { loadPortalConfiguration } from '../../src/configuration/portal';
import { Services as Solr } from '../../src/services/SolrSearchService';
import { Services as WorkspaceTypes } from '../../src/services/WorkspaceTypesService';

const load = (config: Record<string, unknown>) =>
  loadPortalConfiguration({
    env: { REDBOX_SESSION_SECRET: 'validation-defaults-disposable-session-secret' },
    extensions: { providers: [{ name: 'institution', root: '.', declaration: { apiVersion: 1, config } }] },
  });

describe('runtime-supplied startup defaults', () => {
  it('accepts omitted Solr schema lists and field-type flags in the real reconciliation consumer', async () => {
    const field = { name: 'institution', type: 'string' };
    const options = { host: 'solr.invalid', port: 8983, core: 'institution' };
    const loadSchema = (schema: unknown) => load({ solr: { cores: { institution: { options, schema } } } });
    const service = new Solr.SolrSearchService();
    const empty = { 'add-field': [], 'add-dynamic-field': [], 'add-copy-field': [] };
    const schemas: SolrCoreSchema[] = [{}, empty, { 'add-field': [field] }];
    for (const schema of schemas) {
      const config = await loadSchema(schema);
      const core = config.solr.cores.institution;
      assert.deepEqual(core.schema, schema);
      const fields = [...(schema['add-field'] ?? []), ...SOLR_EXACT_ACL_FIELDS];
      assert.deepEqual(service['getMissingSchemaDefinitions']('institution', core, {}), {
        ...empty,
        'add-field': fields,
      });
      assert.deepEqual(service['getMissingSchemaDefinitions']('institution', core, { fields }), empty);
    }
    const live = { ...field, indexed: true, stored: true };
    assert.equal(service['schemaFieldsMatch'](field, live), true);
    assert.equal(service['schemaFieldsMatch']({ ...field, stored: false }, live), false);
    assert.equal(service['schemaFieldsMatch']({ ...field, indexed: false }, live), false);
    for (const schema of [
      { 'add-field': [{ ...field, indexed: 'false' }] },
      { 'add-dynamic-field': [{ ...field, stored: 1 }] },
      { 'add-copy-field': [{ source: 'title' }] },
      { 'add-field': false },
    ])
      await assert.rejects(loadSchema(schema), /invalid domain data/);
  });

  it('accepts omitted workspace display fields that the service and UI treat as optional', async () => {
    const workspace = { name: 'institution', label: 'Institution workspace' };
    const loadWorkspace = (institution: unknown) => load({ workspacetype: { institution } });
    const createDefinition = sinon.stub().resolves({ id: 'created' });
    const runtime = require('../../src/persistence/reference/runtime');
    const repositories = sinon
      .stub(runtime, 'getReferenceRepositories')
      .returns({ workspaceTypes: { createDefinition } });
    try {
      const service = new WorkspaceTypes.WorkspaceTypes();
      for (const input of [workspace, { ...workspace, externallyProvisioned: false }]) {
        const config = await loadWorkspace(input);
        assert.deepEqual(config.workspacetype.institution, input);
        await firstValueFrom(service.create({ id: 'brand' }, config.workspacetype.institution));
        assert.deepEqual(createDefinition.lastCall.args, [
          {
            branding: 'brand',
            subtitle: undefined,
            description: undefined,
            logo: undefined,
            externallyProvisioned: undefined,
            ...input,
          },
        ]);
      }
      sinon.assert.calledTwice(createDefinition);
    } finally {
      repositories.restore();
    }
    for (const input of [
      { ...workspace, logo: false },
      { ...workspace, description: 1 },
      { ...workspace, subtitle: [] },
      { ...workspace, externallyProvisioned: 'false' },
      { name: workspace.name },
      { label: workspace.label },
    ])
      await assert.rejects(loadWorkspace(input), /invalid domain data/);
  });
});
