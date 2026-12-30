import assert from 'node:assert/strict';
import { of } from 'rxjs';
import { nothingLogger, type FormModesConfig } from '@researchdatabox/sails-ng-common';
import { getForm, type FormDeliveryInput } from '../../../src/http/actions/formDelivery.js';
import { getMeta, type RecordReadInput } from '../../../src/http/actions/recordReads.js';
import type { ReferenceRequest } from '../../../src/http/actions/reference.js';
import {
  buildNestedViewForm,
  nestedViewFixture,
  type ViewFixtureNode,
} from '../../fixtures/nested-view-metadata.fixtures.js';

type Fixture = ReturnType<typeof nestedViewFixture>;
async function view(
  { data, metadata }: Fixture,
  roles = ['Researcher'],
  admin?: {
    enabled?: boolean;
    authorization?: string;
    session?: string;
    edit?: boolean;
    scope?: { roles?: string[]; action?: string };
  }
) {
  const form = { name: data.name, configuration: data };
  const record = {
    redboxOid: 'sample',
    metaMetadata: { type: 'dataset', brandId: 'brand', form: data.name },
    authorization: { view: ['reader'] },
    metadata,
  };
  const request = {
    context: {
      actor: { id: 'reader', username: 'reader', roles: roles.map(name => ({ name, brandId: 'brand' })) },
      brand: { id: 'brand', name: 'default' },
    },
    params: { name: 'dataset', oid: record.redboxOid },
    headers: { authorization: admin?.authorization },
    session: { passport: { user: admin?.session } },
    query: { apiVersion: '2.0' },
  } as unknown as ReferenceRequest;
  const forms = {
    getForm: async () => form,
    getFormByName: () => of(form),
    buildClientFormConfig: (
      configuration: object,
      mode: FormModesConfig,
      userRoles: string[],
      saved: Record<string, unknown>
    ) => buildNestedViewForm(configuration, mode, userRoles, saved),
    discoverValidationOperations: async () => [],
  };
  const contextVariables = { evaluateContextVariables: () => ({}) };
  const delivery = {
    forms,
    recordTypes: { get: () => of({ name: 'dataset', integrationStatus: admin?.scope }) },
    figshareAdministrationEnabled: () => admin?.enabled === true,
    prehydrate: { build: async () => undefined },
    loadRecord: async () => record,
    canEdit: async () => admin?.edit === true,
    canView: async () => true,
    fingerprint: async () => 'fingerprint',
  };
  const reads = {
    forms,
    contextVariables,
    log: nothingLogger,
    storage: { getRecords: async () => [], getDeletedRecords: async () => [], getMeta: async () => record },
  };
  const delivered = await getForm({ delivery, contextVariables } as unknown as FormDeliveryInput, request);
  const read = await getMeta(
    reads as unknown as RecordReadInput,
    request,
    { query: {} } as Parameters<typeof getMeta>[2],
    true
  );
  assert.equal(delivered.status, 200);
  assert.equal(read.status, 200);
  const body = delivered.body as { meta: { runtimeContext: { record: { metadata: Record<string, unknown> } } } };
  const projected = body.meta.runtimeContext.record.metadata;
  assert.deepEqual((read.body as { data: unknown }).data, projected);
  return {
    figshare: Reflect.get(body.meta, 'figshareAdministration'),
    projected,
    serialized: JSON.stringify([delivered.body, read.body]),
  };
}

describe('Browser metadata for view forms', () => {
  it('only offers Figshare administration to an eligible session administrator with record edit access', async () => {
    const fixture = nestedViewFixture(true);
    const eligible = { session: 'reader', edit: true, enabled: true };
    assert.equal((await view(fixture, ['Admin'], eligible)).figshare, true);
    assert.equal((await view(fixture, ['Researcher'], eligible)).figshare, undefined);
    for (const override of [
      { session: 'other' },
      { authorization: 'Bearer sample' },
      { edit: false },
      { enabled: false },
      { scope: { roles: ['Publisher'] } },
      { scope: { action: 'triggerService' } },
    ]) {
      assert.equal((await view(fixture, ['Admin'], { ...eligible, ...override })).figshare, undefined);
    }
  });

  for (const retain of [true, false]) {
    for (const roles of [['Researcher'], ['Admin']]) {
      it(`returns the same permitted values for ${roles.join(',')} in the view context and metadata response, retain=${retain}`, async () => {
        const fixture = nestedViewFixture(retain);
        const { projected, serialized } = await view(fixture, roles);
        assert.deepEqual(projected, fixture.expected(roles));
        assert.doesNotMatch(serialized, /mode-secret|server-secret|top-level-secret/);
        if (!roles.includes('Admin')) assert.doesNotMatch(serialized, /role-secret|service-result|irds-result/);
      });
    }
    it(`delivers intact nested option objects, retain=${retain}`, async () => {
      const fixture = nestedViewFixture(retain);
      const fields = fixture.data.componentDefinitions as unknown as ViewFixtureNode[];
      const leaf = {
        name: 'school',
        component: { class: 'TypeaheadInputComponent', config: { valueMode: 'optionObject' } },
        model: { class: 'TypeaheadInputModel' },
      };
      const school = { label: 'School of Testing', value: 'TEST', sourceType: 'static', extra: { saved: true } };
      for (const group of [fields[0], fields[1].component.config.elementTemplate]) {
        const children = group.component.config.componentDefinitions;
        const nested = children.find(field => field.name === 'nested')!;
        for (const definitions of [children, nested.component.config.componentDefinitions])
          definitions.push(structuredClone(leaf) as unknown as ViewFixtureNode);
      }
      for (const item of [fixture.metadata.parent, ...fixture.metadata.rows]) {
        Object.assign(item, { school });
        Object.assign(item.nested, { school });
      }
      const { projected, serialized } = await view(fixture);
      for (const item of [projected.parent, ...(projected.rows as object[])])
        assert.partialDeepStrictEqual(item as object, { school, nested: { school } });
      assert.doesNotMatch(serialized, /role-secret|mode-secret|server-secret/);
    });
    for (const value of ['workspace-secret', ['workspace-secret'], 42, false, null, { saved: 'workspace-secret' }]) {
      it(`excludes static content at all levels for ${JSON.stringify(value)}, retain=${retain}`, async () => {
        const fixture = nestedViewFixture(retain);
        const fields = fixture.data.componentDefinitions as unknown as ViewFixtureNode[];
        const row = fields[1].component.config.elementTemplate;
        const display = {
          name: 'workspaces',
          component: { class: 'ContentComponent', config: { content: 'Relationships' } },
        };
        for (const definitions of [
          fields,
          fields[0].component.config.componentDefinitions,
          row.component.config.componentDefinitions,
        ]) {
          definitions.push(display as unknown as ViewFixtureNode);
        }
        for (const target of [fixture.metadata, fixture.metadata.parent, fixture.metadata.rows[0]])
          Object.assign(target, { workspaces: value });
        const { projected, serialized } = await view(fixture);
        assert.deepEqual(projected, fixture.expected(['Researcher']));
        assert.doesNotMatch(serialized, /workspace-secret/);
      });
    }
  }
  for (const roles of [
    ['Researcher', 'Guest'],
    ['Admin', 'Librarians', 'Researcher', 'Guest'],
  ]) {
    for (const scenario of ['leaf', 'rows', 'malformed-top', 'malformed-nested', 'fallback']) {
      it(`preserves typeahead objects alongside filtered ${scenario} values for ${roles.join(',')}`, async () => {
        const fixture = nestedViewFixture(scenario.startsWith('malformed'));
        const saved = fixture.metadata;
        const steward = { name: 'School of Testing', code: 'TEST', extra: { saved: true } };
        Object.assign(saved, { information_steward: steward, workspaces: [{ restricted: 'workspace-secret' }] });
        const fields: object[] = fixture.data.componentDefinitions;
        fields.push(
          {
            name: 'information_steward',
            component: { class: 'TypeaheadInputComponent', config: { displayField: 'name' } },
            model: { class: 'TypeaheadInputModel' },
          },
          { name: 'workspaces', component: { class: 'ContentComponent', config: { content: 'Relationships' } } }
        );
        const malformed = [{ public: 'visible', restricted: 'malformed-role-secret' }];
        if (scenario === 'rows')
          Object.assign(saved, { rows: [{ public: '', restricted: 'first-role-secret' }, { public: 'second' }] });
        if (scenario === 'malformed-top') Object.assign(saved, { parent: malformed });
        if (scenario === 'malformed-nested') Object.assign(saved.parent, { nested: malformed });
        if (scenario === 'fallback') Object.assign(saved, { parent: { restricted: 'fallback-role-secret' } });
        const { projected, serialized } = await view(fixture, roles);
        assert.doesNotMatch(serialized, /workspace-secret|malformed-role-secret|server-secret|mode-secret/);
        if (!roles.includes('Admin')) {
          assert.doesNotMatch(serialized, /role-secret|service-result|irds-result/);
          if (scenario === 'rows') assert.deepEqual(projected.rows, [{ public: 'second' }]);
        }
        assert.deepEqual(projected.information_steward, steward);
        assert.equal(Object.hasOwn(projected, 'workspaces'), false);
      });
    }
  }
  for (const nested of [true, false]) {
    for (const value of [
      [{ restricted: 'malformed-role-secret' }],
      ['malformed-role-secret'],
      'malformed-role-secret',
      42,
      false,
      null,
    ]) {
      it(`omits malformed group ${JSON.stringify(value)}, nested=${nested}`, async () => {
        const fixture = nestedViewFixture(false);
        if (nested) Object.assign(fixture.metadata.parent, { nested: value });
        else Object.assign(fixture.metadata, { parent: value });
        const { projected, serialized } = await view(fixture);
        assert.equal(
          Object.hasOwn(nested ? (projected.parent as object) : projected, nested ? 'nested' : 'parent'),
          false
        );
        assert.doesNotMatch(serialized, /malformed-role-secret/);
      });
    }
  }
});
