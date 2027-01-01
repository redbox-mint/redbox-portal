import assert from 'node:assert/strict';
import { partyImportApiRoutes } from '../../../src/api-routes/groups/party-import.js';
import { getPartyImportStore } from '../../../src/persistence/cache/runtime.js';
import { getBrandingRepository } from '../../../src/persistence/branding/runtime.js';
import { getReferenceRepositories } from '../../../src/persistence/reference/runtime.js';
import { migratePartyForm } from '../../../src/forms/partyFormMigration.js';
import { session, wire } from './mutationDifferentialSupport.js';
import { referenceOrigin, referenceProductionFixture } from './referenceProductionFixture.js';

describe('Party CSV import on the production host', function () {
  this.timeout(120000);

  it('migrates the stock starting form and consumes each session preview once before creating records', async () => {
    const f = await referenceProductionFixture(true, undefined, undefined, { declarations: partyImportApiRoutes });
    try {
      const repos = getReferenceRepositories(f.owner);
      const store = getPartyImportStore(f.owner);
      const branding = f.brand.id;
      const type = await repos.recordTypes.createDefinition({
        name: 'party',
        branding,
        packageType: 'party',
        searchable: true,
      });
      const stage = await repos.workflows.createDefinition({
        name: 'draft',
        recordType: type.id,
        starting: true,
        hidden: false,
        config: {
          form: 'generated-view-only',
          authorization: { editRoles: ['Admin'], viewRoles: ['Admin'] },
          workflow: { stage: 'draft', stageLabel: 'Draft' },
        },
      });
      const custom = await repos.recordTypes.createDefinition({
        name: 'party',
        branding: f.otherBrand.id,
        packageType: 'party',
      });
      const customStage = await repos.workflows.createDefinition({
        name: 'draft',
        recordType: custom.id,
        starting: true,
        hidden: false,
        config: { form: 'custom-party' },
      });
      await migratePartyForm(getBrandingRepository(f.owner), repos, f.data.reference.forms.get());
      const migrated = await repos.workflows.findStarting(type.id);
      assert.equal(migrated?.config.form, 'party-1.0-draft');
      assert.deepEqual(migrated.config.authorization, stage.config.authorization);
      const form = await repos.forms.findByName('party-1.0-draft', branding);
      assert(form);
      assert.equal(migrated.form, form.id);
      assert.equal((await repos.workflows.findStarting(custom.id))?.config.form, 'custom-party');

      // A tenant can edit the original read-only form in v6 without renaming it.
      const existing = await repos.forms.createDefinition({
        name: 'generated-view-only',
        branding: f.otherBrand.id,
        configuration: { name: 'generated-view-only' },
      });
      const edited = await repos.forms.replaceConfiguration(
        existing,
        { name: 'generated-view-only', marker: 'edited' },
        true
      );
      assert(edited);
      await repos.workflows.attachForm(customStage.id, edited.id, { form: 'generated-view-only' });
      await migratePartyForm(getBrandingRepository(f.owner), repos, f.data.reference.forms.get());
      assert.equal((await repos.workflows.findStarting(custom.id))?.form, edited.id);
      assert.equal((await repos.workflows.findStarting(type.id))?.form, form.id);
      assert.equal(await repos.forms.findByName('party-1.0-draft', f.otherBrand.id), null);

      const login = await session(f);
      const headers = {
        ...login,
        Origin: referenceOrigin,
        'Content-Type': 'application/json',
        'X-ReDBox-Api-Version': '2.0',
      };
      const post = (action: string, body: unknown, auth: Record<string, string> = headers) =>
        wire(f.url + '/default/rdmp/admin/parties/import/' + action, 'POST', auth, JSON.stringify(body));
      const csv = 'Name,Email\nParty Fixture,party-fixture@example.test\nInvalid,invalid';
      const mapping = { fullName: 0, email: 1 };
      assert.equal((await post('inspect', { csv }, { ...headers, 'X-CSRF-Token': '' })).status, 403);
      assert.equal(
        (await post('inspect', { csv }, { ...headers, Authorization: 'Bearer pilot-api-token' })).status,
        403
      );
      const inspection = await post('inspect', { csv });
      assert.equal(inspection.status, 200, inspection.text);
      assert.deepEqual(JSON.parse(inspection.text).data.headers, ['Name', 'Email']);
      assert.equal((await post('preview', { csv, mapping: { fullName: 0, email: 0 } })).status, 400);
      assert.equal((await post('inspect', { csv: 'Name,Email\nOne' })).status, 400);
      const response = await post('preview', { csv, mapping });
      assert.equal(response.status, 200, response.text);
      const preview = JSON.parse(response.text).data;
      assert.equal(preview.valid, 1);
      assert.equal(preview.invalid, 1);
      const payload = { csv, mapping, token: preview.token };
      assert.equal((await post('apply', { ...payload, csv: csv + '\nOther,other@example.org' })).status, 409);
      const simultaneous = await Promise.all([post('apply', payload), post('apply', payload)]);
      assert.deepEqual(
        simultaneous.map(r => r.status).toSorted((a, b) => a - b),
        [200, 409],
        JSON.stringify(simultaneous.map(r => r.text))
      );
      const result = JSON.parse(simultaneous.find(r => r.status === 200)!.text).data;
      assert.deepEqual(
        result.rows.map((r: { status: string }) => r.status),
        ['saved', 'skipped'],
        JSON.stringify(result)
      );
      assert.equal((await post('apply', payload)).status, 409);
      assert.equal(await store.findByName('party-import:' + preview.token), null);
      const duplicate = await post('preview', { csv, mapping });
      assert.equal(duplicate.status, 200, duplicate.text);
      assert.deepEqual(JSON.parse(duplicate.text).data.rows[0].reasons, ['duplicate-existing']);
    } finally {
      await f.close();
    }
  });
});
