const { current: portal, service: domain } = require('../../helpers/portalFixture.cjs');
import supertest from 'supertest';
type Task = () => Promise<unknown>;
async function release(...tasks: Task[]) {
  const failures: unknown[] = [];
  for (const task of tasks) {
    try { await task(); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'Fixture cleanup failed');
}
const observed = new WeakMap<supertest.Agent, string>();
function sessionField(response: supertest.Response) {
  const prefix = (portal().config.redboxSession.name ?? 'redbox.v6.sid') + '=';
  const matches = ([] as string[]).concat(response.headers['set-cookie'] ?? [])
    .filter(field => field.startsWith(prefix));
  if (matches.length > 1) throw new Error('Ambiguous session cookie');
  return matches[0];
}
function remember(agent: supertest.Agent, response: supertest.Response) {
  const field = sessionField(response);
  if (field !== undefined) {
    const pair = field.split(';', 1)[0];
    if (pair.indexOf('=') === pair.length - 1) throw new Error('Unexpected empty session cookie');
    observed.set(agent, pair);
    return pair;
  }
  return undefined;
}
const sessions = new Map<supertest.Agent, string>();
async function csrfToken(agent: supertest.Agent, branding = sessions.get(agent) ?? 'default') {
  const response = await agent.get('/csrfToken').query({ branding, portal: 'rdmp' }).expect(200).catch(() => { throw new Error('CSRF handshake failed'); });
  remember(agent, response);
  const value = response.body._csrf;
  if (typeof value !== 'string' || !value.trim()) throw new Error('Missing session CSRF token');
  return value;
}
type Account = { username: string; password: string; role: 'Admin' | 'Researcher'; id: string };
const identities = new WeakMap<supertest.Agent, Pick<Account, 'id' | 'username' | 'role'>>();
function selectedAdmin() {
  const defaults = portal().config.brandingConfigurationDefaults.auth.local.default;
  const username = process.env.REDBOX_ADMIN_USER ?? defaults.adminUser;
  const password = process.env.REDBOX_ADMIN_PASSWORD ?? defaults.adminPw;
  if (!username?.trim() || !password) throw new Error('Missing local administrator settings');
  return { username, password, role: 'Admin' as const };
}
function verifyProfile(profile: any, account: Pick<Account, 'id' | 'username' | 'role'>) {
  if (!account.id || profile?.id !== account.id || profile.username !== account.username)
    throw new Error('Unexpected session identity');
  const brand = domain('BrandingService').getBrand('default');
  if (brand.id !== domain('BrandingService').getDefault().id) throw new Error('Unexpected default tenant');
  const roles = profile.roles.filter((role: any) => String(role.branding?.id ?? role.branding) === String(brand.id));
  const ids = domain('RolesService').getRoleIds(brand.roles, [account.role]);
  expect(roles.some((role: any) => role.name === account.role && ids.includes(role.id))).to.equal(true);
  if (account.role === 'Researcher') expect(roles.some((role: any) => role.name === 'Admin')).to.equal(false);
}
async function authenticate(agent: supertest.Agent, account: Account) {
  const { username, password, role, id } = account;
  const branding = 'default';
  const local = (portal().config.brandingAware('default').auth ?? portal().config.brandingConfigurationDefaults.auth).local;
  const body = { branding, portal: 'rdmp' };
  _.set(body, local.usernameField ?? 'username', username);
  _.set(body, local.passwordField ?? 'password', password);
  identities.set(agent, { username, role, id });
  const token = await csrfToken(agent, branding);
  const anonymous = observed.get(agent);
  if (!anonymous) throw new Error('Missing anonymous session handshake');
  sessions.set(agent, branding);
  const response = await agent.post('/user/login_local').set('X-Source', 'jsclient')
    .set('X-CSRF-Token', token).send(body).expect(200).catch(() => { throw new Error('Login request failed'); });
  const authenticated = remember(agent, response);
  if (!authenticated || authenticated === anonymous) throw new Error('Login did not rotate the session cookie');
  verifyProfile(response.body.user, account);
  const profile = (await agent.get('/default/rdmp/user/info').expect(200)).body.user;
  verifyProfile(profile, account);
  return profile;
}
async function closeSessions() {
  await release(...Array.from(sessions, ([agent, branding]) => async () => {
    const token = await csrfToken(agent);
    const previous = observed.get(agent);
    // Confirm the exact cookie under test worked before the logout request.
    let recognized = false;
    if (previous) {
      try {
        const profile = await supertest(portal().server).get('/' + branding + '/rdmp/user/info')
          .set('Cookie', previous).expect(200);
        verifyProfile(profile.body.user, identities.get(agent)!);
        recognized = true;
      } catch { /* Still attempt logout. */ }
    }
    const logout = await agent.post('/' + branding + '/rdmp/user/logout').set('X-CSRF-Token', token).send({}).expect(302);
    const cleared = sessionField(logout);
    const expires = cleared?.match(/;\s*expires=([^;]+)/i)?.[1];
    if (!cleared || cleared.split(';', 1)[0] !== (portal().config.redboxSession.name ?? 'redbox.v6.sid') + '=' || !expires || !(Date.parse(expires) <= Date.now()))
      throw new Error('Logout did not expire the session cookie');
    if (!previous) throw new Error('Missing previous cookie');
    try {
      const denied = await supertest(portal().server).get('/' + branding + '/rdmp/user/info')
        .set('Cookie', previous).expect(403);
      if (denied.body.message !== 'error-please-login') throw new Error('Unexpected logout denial');
    } catch {
      throw new Error('Logged-out session did not receive the expected authentication denial');
    }
    if (!recognized) throw new Error('Missing authenticated session control');
    observed.delete(agent);
    sessions.delete(agent);
  }).reverse());
}

async function administrator(): Promise<Account> {
  const admin = selectedAdmin();
  const row = await getIdentityRepositories(portal().owner).one('user', { username: admin.username });
  if (!row?.id) throw new Error('Administrator missing');
  return { ...admin, id: String(row.id) };
}

async function loginSession(input?: Account) {
  const agent = supertest.agent(portal().server);
  await authenticate(agent, input ?? await administrator());
  return agent;
}
import { firstValueFrom } from 'rxjs';
import { ConstructFormConfigVisitor } from '@researchdatabox/redbox-core/dist/visitor/construct.visitor';
import { ValidatorFormConfigVisitor } from '@researchdatabox/redbox-core/dist/forms/ValidatorFormConfigVisitor';

/** Exercise the owned construct/validator visitors with the selected form repository. */
async function validateFormRecordValues(fixture: any, record: any) {
  const form = await firstValueFrom(fixture.services.FormsService.getFormByName(
    String(record.metaMetadata?.form ?? ''), true,
    String(record.metaMetadata?.brandId ?? fixture.services.BrandingService.getDefault().id)
  )) as any;
  if (!form?.configuration) throw new Error(`Form configuration not found for form: ${record.metaMetadata?.form}`);
  const constructed = await new ConstructFormConfigVisitor(fixture.log).start({
    data: form.configuration, formMode: 'edit', record: record.metadata ?? {},
  });
  return new ValidatorFormConfigVisitor(fixture.log, {
    sanitizeWithProfile: (value, profile) => fixture.services.DomSanitizerService.sanitizeWithProfile(value, profile),
    htmlSanitizationMode: () => fixture.config.record.form?.htmlSanitizationMode ?? 'sanitize',
  }).start({ form: constructed, enabledValidationGroups: ['all'], validatorDefinitions: fixture.config.validators.definitions });
}

import { prismaDatabase, getIdentityRepositories } from '@researchdatabox/redbox-core/dist/persistence/runtime';
import { prismaModelFilter } from '@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter';
import { escapeRegExp } from 'lodash';
const collection = (name: string) => name.toLowerCase();
async function model(name: string): Promise<any> {
  const storage = [
    'IntegrationAudit',
    'BrandingConfigHistory',
    'RecordAudit',
    'Record',
    'DeletedRecord',
    'RecordSchemaArtifact',
    'RecordSchemaReference',
  ].includes(name);
  const client = storage ? await prismaDatabase(portal().owner, 'redboxStorage') : await prismaDatabase(portal().owner, 'mongodb');
  return client.orm[collection(name)];
}
function predicate(input: any = {}): any {
  if (typeof input === 'string') return { _id: input };
  return Object.fromEntries(
    Object.entries(input.where ?? input).map(([key, value]: [string, any]) => {
      if (['or', 'and'].includes(key)) return ['$' + key, value.map(predicate)];
      if (Array.isArray(value)) value = { $in: value };
      else if (value && typeof value.startsWith === 'string') value = { $regex: '^' + escapeRegExp(value.startsWith) };
      else if (value && typeof value === 'object' && typeof value.contains === 'string')
        value = { $regex: escapeRegExp(value.contains) };
      else if (value && typeof value === 'object' && !(value instanceof Date))
        value = Object.fromEntries(
          Object.entries(value).map(([op, v]) => [
            { in: '$in', nin: '$nin', '!=': '$ne', '>': '$gt', '>=': '$gte', '<': '$lt', '<=': '$lte' }[op] ?? op,
            v,
          ])
        );
      return [key === 'id' ? '_id' : key, value];
    })
  );
}
function snapshot(row: any): any {
  if (!row) return null;
  const { _id, ...values } = row;
  return { ...values, id: _id };
}
async function fixtureRows(name: string, where: any = {}, options: any = {}): Promise<any[]> {
  if (options.populate && ['User', 'Role', 'PathRule'].includes(name))
    return getIdentityRepositories(portal().owner).list(collection(name) as any, where, { populate: [options.populate] });
  const query = (await model(name)).where(prismaModelFilter(predicate(where)));
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureCreate(name: string, values: any): Promise<any> {
  const { id, ...data } = values;
  return snapshot(
    await (
      await model(name)
    ).create({
      ...data,
      ...(id ? { _id: id } : {}),
      createdAt: data.createdAt ?? new Date().toISOString(),
      updatedAt: data.updatedAt ?? new Date().toISOString(),
    })
  );
}
async function fixtureRemove(name: string, where: any): Promise<any[]> {
  if (name === 'User') {
    const users = getIdentityRepositories(portal().owner);
    const ids = [where.id].flat();
    for (const id of ids) {
      if (!id) throw new Error('Missing owned user ID');
      await users.replaceMemberships('user', id, []);
      await users.remove('user', { id });
    }
    return ids;
  }
  const rows = await fixtureRows(name, where),
    entity = await model(name);
  for (const row of rows) await entity.where(prismaModelFilter({ _id: row.id })).delete();
  return rows;
}

import { Observable, of } from 'rxjs';
import { dataRecordProjectedMetadata, dataRecordProjectionForm } from '../../../packages/redbox-core/test/fixtures/metadata-projection.fixtures';
import {
  AvailableFormComponentDefinitionFrames,
  FORM_VALIDATOR_EMAIL_REGEXP,
  FormConfigFrame,
  FormValidatorSummaryErrors,
} from '@researchdatabox/sails-ng-common';
type BasicRedboxRecord = Parameters<import('@researchdatabox/redbox-core/dist/forms/FormProjection').FormProjection['compareRecords']>[0];
type FormRecordConsistencyChange = import('@researchdatabox/sails-ng-common').RecordValueChange;
type FormModel = Partial<FormConfigFrame> & { [field: string]: unknown };
import { expect } from 'chai';

describe('The FormRecordConsistencyService', function () {
  before(function () {
  const branding = domain('BrandingService');
  const selected = branding.getBrand('default');
  if (!selected?.id || selected.name !== 'default' || String(selected.id) !== String(branding.getDefault()?.id))
    throw new Error('Records suites require the default fixture tenant');
});
  afterEach(closeSessions);
  const formConfigStandard: FormConfigFrame = {
    name: 'default-1.0-draft',
    type: 'rdmp',
    debugValue: true,
    domElementType: 'form',
    defaultComponentConfig: {
      defaultComponentCssClasses: 'row',
    },
    editCssClasses: 'redbox-form form',
    enabledValidationGroups: ['all'],
    componentDefinitions: [],
  };
  const formModelStandard: FormModel = {
    workflowStep: '',
    name: 'default-1.0-draft',
    type: 'rdmp',
    editCssClasses: 'redbox-form form',
    skipValidationOnSave: false,
    attachmentFields: undefined,
    customAngularApp: undefined,
    fields: [],
    messages: {},
    requiredFieldIndicator: '',
    viewCssClasses: '',
  };
  const formModelConfigStandard: FormModel & FormConfigFrame = {
    ...formConfigStandard,
    ...formModelStandard,
  };

  it("returns permitted Data Locations and Data Manager from the browser metadata endpoint", async function () {
    const agent = supertest.agent(portal().server);
    await authenticate(agent, await administrator());

    const brand = domain('BrandingService').getBrand('default');
    const oid = `data-location-projection-${Date.now()}`;
    const getFormByName = domain('FormsService').getFormByName;
    try {
      await fixtureCreate("Record", {
        redboxOid: oid,
        metadata: {
          ...dataRecordProjectedMetadata,
          serverOnly: { internalNote: "never exposed" },
        },
        metaMetadata: {
          type: "dataRecord",
          form: dataRecordProjectionForm.name,
          brandId: brand.id,
        },
        authorization: {
          edit: [selectedAdmin().username],
          view: [selectedAdmin().username],
          editRoles: [],
          viewRoles: [],
        },
      });
      domain('FormsService').getFormByName = function (formName, ...args) {
        return formName === dataRecordProjectionForm.name && String(args[1]) === String(brand.id)
          ? of({ configuration: dataRecordProjectionForm })
          : getFormByName.call(this, formName, ...args);
      };

      const response = await agent
        .get(`/default/rdmp/record/metadata/${oid}`)
        .set("X-Source", "jsclient")
        .expect(200);

      expect(response.body).to.deep.equal(dataRecordProjectedMetadata);
    } finally {
      domain('FormsService').getFormByName = getFormByName;
      await fixtureRemove("Record", { redboxOid: oid });
    }
  });

  it('should detect changes using compareRecords', function () {
    const original = {
      name: 'my object',
      description: "it's an object!",
      details: {
        it: 'has',
        an: 'array',
        again: 'hi',
        with: ['a', 'few', 'elements'],
        hello: ['first', 'second'],
      },
    };
    const changed = {
      name: 'updated object',
      description: "it's an object!",
      details: {
        it: 'has',
        an: 'array',
        with: ['a', 'few', 'more', 'elements', { than: 'before' }],
        hello: ['first'],
      },
    };
    const expected: FormRecordConsistencyChange[] = [
      {
        kind: 'change',
        path: ['name'],
        original: 'my object',
        changed: 'updated object',
      },
      {
        kind: 'delete',
        path: ['details', 'again'],
        original: 'hi',
        changed: undefined,
      },
      {
        kind: 'change',
        path: ['details', 'with', 2],
        original: 'elements',
        changed: 'more',
      },
      {
        kind: 'add',
        path: ['details', 'with', 3],
        original: undefined,
        changed: 'elements',
      },
      {
        kind: 'add',
        path: ['details', 'with', 4],
        original: undefined,
        changed: { than: 'before' },
      },
      {
        kind: 'delete',
        path: ['details', 'hello', 1],
        original: 'second',
        changed: undefined,
      },
    ];
    const outcome = portal().projection.compareRecords(original, changed);
    expect(outcome).to.eql(expected);
  });

  describe('mergeRecord methods', function () {
    const cases: {
      args: {
        componentDefinitions: AvailableFormComponentDefinitionFrames[];
        original: BasicRedboxRecord;
        changed: BasicRedboxRecord;
      };
      expected: BasicRedboxRecord;
    }[] = [
      {
        // no changes
        args: {
          componentDefinitions: [
            {
              name: 'repeatable_group_1',
              model: {
                class: 'RepeatableModel',
                config: { defaultValue: [{ text_1: 'hello world from repeating groups' }] },
              },
              component: {
                class: 'RepeatableComponent',
                config: {
                  elementTemplate: {
                    name: null,
                    model: {
                      class: 'GroupModel',
                      config: { newEntryValue: { text_2: 'hello world 2!' } },
                    },
                    component: {
                      class: 'GroupComponent',
                      config: {
                        wrapperCssClasses: 'col',
                        componentDefinitions: [
                          {
                            name: 'text_2',
                            model: { class: 'SimpleInputModel', config: {} },
                            component: {
                              class: 'SimpleInputComponent',
                            },
                          },
                        ],
                      },
                    },
                  },
                },
              },
            },
          ],
          // NOTE: can't specify array contents that differ from the provided form config,
          //        and none of the components in the elementTemplate or child components,
          //        can use constraints, as the values not accessible to any user will be overwritten
          //        when users without access save the form
          original: {
            redboxOid: 'abcd',
            metadata: {
              repeatable_for_admin: [
                { text_for_repeatable_for_admin: 'rpt value 1' },
                { text_for_repeatable_for_admin: 'rpt value 2' },
              ],
              repeatable_group_1: [
                {
                  text_2: 'text 2 value',
                },
                {
                  text_2: 'text 2 value 2',
                },
              ],
            },
          },
          changed: {
            redboxOid: 'abcd',
            metadata: {
              repeatable_for_admin: [
                { text_for_repeatable_for_admin: 'rpt value 1' },
                { text_for_repeatable_for_admin: 'rpt value 2' },
              ],
              repeatable_group_1: [
                {
                  text_2: 'text 2 value',
                },
                {
                  text_2: 'text 2 value 2',
                },
              ],
            },
          },
        },
        expected: {
          redboxOid: 'abcd',
          metadata: {
            repeatable_for_admin: [
              { text_for_repeatable_for_admin: 'rpt value 1' },
              { text_for_repeatable_for_admin: 'rpt value 2' },
            ],
            repeatable_group_1: [
              {
                text_2: 'text 2 value',
              },
              {
                text_2: 'text 2 value 2',
              },
            ],
          },
        },
      },
      {
        // basic allowed and prevented changes
        args: {
          componentDefinitions: [
            {
              name: 'group_1',
              model: { class: 'GroupModel', config: {} },
              component: {
                class: 'GroupComponent',
                config: {
                  componentDefinitions: [
                    {
                      name: 'text_1',
                      model: {
                        class: 'SimpleInputModel',
                        config: { defaultValue: 'hello world 1!' },
                      },
                      component: { class: 'SimpleInputComponent' },
                    },
                    {
                      name: 'group_2',
                      model: { class: 'GroupModel', config: {} },
                      component: {
                        class: 'GroupComponent',
                        config: {
                          componentDefinitions: [
                            {
                              name: 'text_2',
                              model: { class: 'SimpleInputModel', config: {} },
                              component: {
                                class: 'SimpleInputComponent',
                              },
                            },
                          ],
                        },
                      },
                    },
                  ],
                },
              },
            },
            {
              name: 'repeatable_1',
              model: {
                class: 'RepeatableModel',
                config: { defaultValue: ['hello world from repeating groups'] },
              },
              component: {
                class: 'RepeatableComponent',
                config: {
                  elementTemplate: {
                    name: null,
                    model: { class: 'SimpleInputModel', config: {} },
                    component: { class: 'SimpleInputComponent' },
                  },
                },
              },
            },
          ],
          original: {
            redboxOid: 'abcd',
            metadata: {
              group_1: {
                text_1: 'hello world 1!',
                group_2: { text_2: 'group_1 group_2 text_2' },
              },
              repeatable_1: ['hello world from repeating groups'],
            },
          },
          changed: {
            redboxOid: 'abcd',
            metadata: {
              text_0: 'text_0 this is not allowed, ignore it',
              group_1: {
                text_1: 'text_1 new value',
                text_another: 'text_another this is not allowed, ignore it',
              },
              repeatable_1: ['repeatable_1 text_rpt_1 index 0 new value', 'hello world from repeating groups'],
            },
          },
        },
        expected: {
          redboxOid: 'abcd',
          metadata: {
            group_1: {
              text_1: 'text_1 new value',
              group_2: { text_2: 'group_1 group_2 text_2' },
            },
            repeatable_1: ['repeatable_1 text_rpt_1 index 0 new value', 'hello world from repeating groups'],
          },
        },
      },
    ];
    cases.forEach(({ args, expected }) => {
      it(`should merge as expected ${JSON.stringify(expected)} for args ${JSON.stringify(args)}`, async () => {
        const clientFormConfig: FormConfigFrame = {
          name: 'client-form-config',
          type: 'rdmp',
          debugValue: true,
          domElementType: 'form',
          defaultComponentConfig: {
            defaultComponentCssClasses: 'row',
          },
          editCssClasses: 'redbox-form form',
          enabledValidationGroups: ['all'],
          componentDefinitions: args.componentDefinitions ?? [],
        };
        const result = await portal().projection.mergeRecordClientFormConfig(
          args.original,
          args.changed,
          clientFormConfig,
          'edit'
        );
        expect(result).to.eql(expected);
      });
    });

    it('fails when permittedChanges is not the expected structure', function () {
      const record = { prop1: 'value1' };
      const permittedChanges = { prop1: { prop2: { prop3: 'value1' } } };
      const func = function () {
        portal().projection.mergeRecordMetadataPermitted(record, record, permittedChanges, []);
      };
      expect(func).to.throw(Error, 'all definitions must have a property that is one');
    });
    it('fails when permittedChanges nested object is invalid', function () {
      const record = { prop1: 'value1' };
      const permittedChanges = { properties: { prop1: { wrong: 'wrong' } } };
      const func = function () {
        portal().projection.mergeRecordMetadataPermitted(record, record, permittedChanges, []);
      };
      expect(func).to.throw(Error, 'elements');
    });

    it('filters newly added nested objects and arrays when projecting metadata', async function () {
      const clientFormConfig: FormConfigFrame = {
        name: 'project-nested-metadata',
        type: 'rdmp',
        debugValue: false,
        domElementType: 'form',
        defaultComponentConfig: {},
        editCssClasses: 'redbox-form form',
        enabledValidationGroups: ['all'],
        componentDefinitions: [
          {
            name: 'parent',
            model: { class: 'GroupModel', config: {} },
            component: {
              class: 'GroupComponent',
              config: {
                componentDefinitions: [
                  {
                    name: 'visible',
                    model: { class: 'SimpleInputModel', config: {} },
                    component: { class: 'SimpleInputComponent' },
                  },
                  {
                    name: 'children',
                    model: { class: 'RepeatableModel', config: {} },
                    component: {
                      class: 'RepeatableComponent',
                      config: {
                        elementTemplate: {
                          name: null,
                          model: { class: 'GroupModel', config: {} },
                          component: {
                            class: 'GroupComponent',
                            config: {
                              componentDefinitions: [
                                {
                                  name: 'visibleChild',
                                  model: { class: 'SimpleInputModel', config: {} },
                                  component: { class: 'SimpleInputComponent' },
                                },
                              ],
                            },
                          },
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
        ],
      };

      const projected = await portal().projection.projectMetadataClientFormConfig(
        {
          parent: {
            visible: 'included',
            omitted: 'excluded',
            children: [
              { visibleChild: 'included child', omittedChild: 'excluded child' },
            ],
          },
        },
        clientFormConfig,
        'edit'
      );

      expect(projected).to.eql({
        parent: {
          visible: 'included',
          children: [{ visibleChild: 'included child' }],
        },
      });
    });
  });

  describe('buildDataModelDefault methods', function () {
    it('creates the expected default data model by using the most specific defaultValue', async function () {
      const formConfig: FormConfigFrame = {
        name: 'remove-item-constraint-roles',
        type: 'rdmp',
        debugValue: true,
        domElementType: 'form',
        defaultComponentConfig: {
          defaultComponentCssClasses: 'row',
        },
        editCssClasses: 'redbox-form form',
        enabledValidationGroups: ['all'],
        componentDefinitions: [
          {
            name: 'group_1',
            model: {
              class: 'GroupModel',
              config: {
                defaultValue: {
                  text_1: 'group_1 text_1 default',
                  group_2: { text_2: 'group_1 group_2 text_2 default' },
                },
              },
            },
            component: {
              class: 'GroupComponent',
              config: {
                componentDefinitions: [
                  {
                    name: 'text_1',
                    model: { class: 'SimpleInputModel', config: { defaultValue: 'text_1 default' } },
                    component: { class: 'SimpleInputComponent' },
                  },
                  {
                    name: 'group_2',
                    model: {
                      class: 'GroupModel',
                      config: {
                        defaultValue: {
                          text_3: 'group_2 text_3 default',
                          repeatable_2: ['group_2 repeatable_2 text_rpt_2 default'],
                        },
                      },
                    },
                    component: {
                      class: 'GroupComponent',
                      config: {
                        componentDefinitions: [
                          {
                            name: 'text_2',
                            model: { class: 'SimpleInputModel', config: {} },
                            component: {
                              class: 'SimpleInputComponent',
                            },
                          },
                          {
                            name: 'text_3',
                            model: {
                              class: 'SimpleInputModel',
                              config: { defaultValue: 'text_3 default' },
                            },
                            component: {
                              class: 'SimpleInputComponent',
                            },
                          },
                          {
                            name: 'repeatable_2',
                            model: {
                              class: 'RepeatableModel',
                              config: { defaultValue: ['text_rpt_2 default 1', 'text_rpt_2 default 2'] },
                            },
                            component: {
                              class: 'RepeatableComponent',
                              config: {
                                elementTemplate: {
                                  name: null,
                                  // Properties in the elementTemplate defaultValue are only used on the client side as the default for new items.
                                  // For the repeatable, the default is set in the RepeatableModel.
                                  model: {
                                    class: 'SimpleInputModel',
                                    config: { newEntryValue: 'elementTemplate default' },
                                  },
                                  component: { class: 'SimpleInputComponent' },
                                },
                              },
                            },
                          },
                          {
                            name: 'repeatable_3',
                            model: {
                              class: 'RepeatableModel',
                              config: {},
                            },
                            component: {
                              class: 'RepeatableComponent',
                              config: {
                                elementTemplate: {
                                  name: null,
                                  model: {
                                    class: 'GroupModel',
                                    config: {
                                      newEntryValue: {
                                        text_group_repeatable_3: 'text_group_repeatable_3 default',
                                      },
                                    },
                                  },
                                  component: {
                                    class: 'GroupComponent',
                                    config: {
                                      componentDefinitions: [
                                        {
                                          name: 'text_group_repeatable_3',
                                          model: {
                                            class: 'SimpleInputModel',
                                            config: {},
                                          },
                                          component: {
                                            class: 'SimpleInputComponent',
                                          },
                                        },
                                      ],
                                    },
                                  },
                                },
                              },
                            },
                          },
                        ],
                      },
                    },
                  },
                ],
              },
            },
          },
          {
            name: 'repeatable_1',
            model: {
              class: 'RepeatableModel',
              config: { defaultValue: [{ text_group_repeatable_1: 'hello world from repeating groups' }] },
            },
            component: {
              class: 'RepeatableComponent',
              config: {
                elementTemplate: {
                  name: null,
                  model: { class: 'GroupModel', config: {} },
                  component: {
                    class: 'GroupComponent',
                    config: {
                      componentDefinitions: [
                        {
                          name: 'text_group_repeatable_1',
                          model: { class: 'SimpleInputModel', config: {} },
                          component: {
                            class: 'SimpleInputComponent',
                          },
                        },
                      ],
                    },
                  },
                },
              },
            },
          },
        ],
      };
      const expected = {
        group_1: {
          text_1: 'text_1 default',
          group_2: {
            text_2: 'group_1 group_2 text_2 default',
            text_3: 'text_3 default',
            repeatable_2: ['text_rpt_2 default 1', 'text_rpt_2 default 2'],
          },
        },
        repeatable_1: [{ text_group_repeatable_1: 'hello world from repeating groups' }],
      };
      const result = await portal().projection.buildDataModelDefaultForFormConfig(formConfig, 'edit');
      expect(result).to.eql(expected);
    });
  });

  describe('validateRecordValues methods', async function () {
    it('passes when the record values are valid', async function () {
      const formConfig: FormModel & FormConfigFrame = {
        ...formModelConfigStandard,
        validators: [{ class: 'different-values', config: { controlNames: ['text_1', 'text_2'] } }],
        componentDefinitions: [
          {
            name: 'text_1',
            model: {
              class: 'SimpleInputModel',
              config: {
                defaultValue: 'hello world!',
                validators: [
                  { class: 'required' },
                  { class: 'minLength', config: { minLength: 10 } },
                  { class: 'maxLength', config: { maxLength: 20 } },
                ],
              },
            },
            component: { class: 'SimpleInputComponent' },
          },
          {
            name: 'text_2',
            model: {
              class: 'SimpleInputModel',
              config: {
                defaultValue: '',
                validators: [{ class: 'required' }, { class: 'requiredTrue' }],
              },
            },
            component: { class: 'SimpleInputComponent' },
          },
          {
            name: 'group_2',
            model: {
              class: 'GroupModel',
              config: {
                defaultValue: {
                  text_3: 'group_2 text_3 default',
                  repeatable_2: ['group_2 repeatable_2 text_rpt_2 default'],
                },
              },
            },
            component: {
              class: 'GroupComponent',
              config: {
                componentDefinitions: [
                  {
                    name: 'text_4',
                    model: {
                      class: 'SimpleInputModel',
                      config: {
                        validators: [
                          { class: 'min', config: { min: 5 } },
                          { class: 'max', config: { max: 15 } },
                        ],
                      },
                    },
                    component: { class: 'SimpleInputComponent' },
                  },
                  {
                    name: 'text_3',
                    model: {
                      class: 'SimpleInputModel',
                      config: {
                        defaultValue: 'text_3 default',
                        validators: [
                          {
                            class: 'pattern',
                            config: {
                              pattern: /^some.*$/,
                              description: "must start with 'some'",
                            },
                          },
                          {
                            class: 'minLength',
                            message: '@validator-error-custom-text_7',
                            config: { minLength: 3 },
                          },
                        ],
                      },
                    },
                    component: { class: 'SimpleInputComponent' },
                  },
                  {
                    name: 'repeatable_2',
                    model: {
                      class: 'RepeatableModel',
                      config: { defaultValue: ['text_rpt_2 default 1', 'text_rpt_2 default 2'] },
                    },
                    component: {
                      class: 'RepeatableComponent',
                      config: {
                        elementTemplate: {
                          name: null,
                          model: {
                            class: 'SimpleInputModel',
                            config: {
                              validators: [{ class: 'email' }],
                            },
                          },
                          component: {
                            class: 'SimpleInputComponent',
                            config: { type: 'email' },
                          },
                        },
                      },
                    },
                  },
                  {
                    name: 'repeatable_3',
                    model: {
                      class: 'RepeatableModel',
                      config: { defaultValue: ['text_rpt_2 default 1', 'text_rpt_2 default 2'] },
                    },
                    component: {
                      class: 'RepeatableComponent',
                      config: {
                        elementTemplate: {
                          name: null,
                          model: {
                            class: 'GroupModel',
                            config: {
                              newEntryValue: { repeatable_4: ['repeatable_4 default 1', 'repeatable_4 default 2'] },
                            },
                          },
                          component: {
                            class: 'GroupComponent',
                            config: {
                              componentDefinitions: [
                                {
                                  name: 'repeatable_4',
                                  model: { class: 'RepeatableModel', config: {} },
                                  component: {
                                    class: 'RepeatableComponent',
                                    config: {
                                      elementTemplate: {
                                        name: null,
                                        model: {
                                          class: 'SimpleInputModel',
                                          config: {
                                            validators: [{ class: 'required' }],
                                          },
                                        },
                                        component: {
                                          class: 'SimpleInputComponent',
                                        },
                                      },
                                    },
                                  },
                                },
                              ],
                            },
                          },
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
        ],
      };
      const record: BasicRedboxRecord = {
        metaMetadata: undefined,
        redboxOid: '',
        metadata: {
          text_1: 'text_1_value',
          text_2: true,
          group_2: {
            text_4: 10,
            text_3: 'some text',
            repeatable_2: ['example@example.com'],
          },
        },
      };
      const expected = [];

      let actual = null;
      const oldFormServiceGetFormByName = domain('FormsService').getFormByName;
      try {
        domain('FormsService').getFormByName = function (formName, editMode): Observable<any> {
          return of({ configuration: formConfig });
        };
        actual = await validateFormRecordValues(portal(), record);
      } finally {
        domain('FormsService').getFormByName = oldFormServiceGetFormByName;
      }

      expect(actual).to.eql(expected);
    });
    it('fails when the record values are not valid', async function () {
      const formConfig: FormModel & FormConfigFrame = {
        ...formModelConfigStandard,
        validators: [{ class: 'different-values', config: { controlNames: ['text_1', 'text_2'] } }],
        componentDefinitions: [
          {
            name: 'text_1',
            model: {
              class: 'SimpleInputModel',
              config: {
                defaultValue: 'hello world!',
                validators: [
                  { class: 'minLength', config: { minLength: 20 } },
                  { class: 'maxLength', config: { maxLength: 10 } },
                ],
              },
            },
            component: { class: 'SimpleInputComponent' },
          },
          {
            name: 'text_2',
            model: {
              class: 'SimpleInputModel',
              config: {
                defaultValue: '',
                validators: [{ class: 'required' }, { class: 'requiredTrue' }],
              },
            },
            component: { class: 'SimpleInputComponent' },
            layout: { class: 'DefaultLayout', config: { label: '@text_2_custom_label' } },
          },
          {
            name: 'group_2',
            model: {
              class: 'GroupModel',
              config: {
                defaultValue: {
                  text_3: 'group_2 text_3 default',
                  repeatable_2: [{ text_rpt_2: 'group_2 repeatable_2 text_rpt_2 default' }],
                },
              },
            },
            component: {
              class: 'GroupComponent',
              config: {
                componentDefinitions: [
                  {
                    name: 'text_4',
                    model: {
                      class: 'SimpleInputModel',
                      config: {
                        validators: [
                          { class: 'min', config: { min: 5 } },
                          { class: 'max', config: { max: 15 } },
                        ],
                      },
                    },
                    component: { class: 'SimpleInputComponent' },
                  },
                  {
                    name: 'text_5',
                    model: {
                      class: 'SimpleInputModel',
                      config: {
                        validators: [{ class: 'required' }],
                      },
                    },
                    component: { class: 'SimpleInputComponent' },
                  },
                  {
                    name: 'text_3',
                    model: {
                      class: 'SimpleInputModel',
                      config: {
                        defaultValue: 'text_3 default',
                        validators: [
                          {
                            class: 'pattern',
                            config: {
                              pattern: /^other.*$/,
                              description: "must start with 'other'",
                            },
                          },
                          {
                            class: 'minLength',
                            message: '@validator-error-custom-text_7',
                            config: { minLength: 50 },
                          },
                        ],
                      },
                    },
                    component: { class: 'SimpleInputComponent' },
                  },
                  {
                    name: 'repeatable_2',
                    model: {
                      class: 'RepeatableModel',
                      config: {
                        defaultValue: [
                          { repeatable_2_item1: 'text_rpt_2 default 1' },
                          { repeatable_2_item2: 'text_rpt_2 default 2' },
                        ],
                      },
                    },
                    component: {
                      class: 'RepeatableComponent',
                      config: {
                        elementTemplate: {
                          name: null,
                          model: {
                            class: 'SimpleInputModel',
                            config: {
                              validators: [{ class: 'email' }],
                            },
                          },
                          component: {
                            class: 'SimpleInputComponent',
                          },
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
        ],
      };
      const record: BasicRedboxRecord = {
        metaMetadata: undefined,
        redboxOid: '',
        metadata: {
          text_1: 'text_1_value',
          text_2: 'text_1_value',
          group_2: {
            text_4: 10,
            text_3: 'some text',
            repeatable_2: ['not an email'],
            text_5: '',
          },
        },
      };
      const expected: FormValidatorSummaryErrors[] = [
        {
          id: 'text_1',
          message: null,
          lineagePaths: {
            formConfig: ['componentDefinitions', '0'],
            dataModel: ['text_1'],
            angularComponents: ['text_1'],
            angularComponentsJsonPointer: '/text_1',
          },
          errors: [
            {
              class: 'minLength',
              message: '@validator-error-min-length',
              params: {
                actualLength: 12,
                requiredLength: 20,
              },
            },
            {
              class: 'maxLength',
              message: '@validator-error-max-length',
              params: {
                actualLength: 12,
                requiredLength: 10,
              },
            },
          ],
        },
        {
          id: 'text_2',
          message: '@text_2_custom_label',
          lineagePaths: {
            formConfig: ['componentDefinitions', '1'],
            dataModel: ['text_2'],
            angularComponents: ['text_2'],
            angularComponentsJsonPointer: '/text_2',
          },
          errors: [
            {
              class: 'requiredTrue',
              message: '@validator-error-required-true',
              params: {
                actual: 'text_1_value',
                required: true,
              },
            },
          ],
        },
        {
          id: 'text_5',
          message: null,
          lineagePaths: {
            formConfig: ['componentDefinitions', '2', 'component', 'config', 'componentDefinitions', '1'],
            dataModel: ['group_2', 'text_5'],
            angularComponents: ['group_2', 'text_5'],
            angularComponentsJsonPointer: '/group_2/text_5',
          },
          errors: [
            {
              message: '@validator-error-required',
              class: 'required',
              params: {
                actual: '',
                required: true,
              },
            },
          ],
        },
        {
          id: 'text_3',
          message: null,
          lineagePaths: {
            formConfig: ['componentDefinitions', '2', 'component', 'config', 'componentDefinitions', '2'],
            dataModel: ['group_2', 'text_3'],
            angularComponents: ['group_2', 'text_3'],
            angularComponentsJsonPointer: '/group_2/text_3',
          },
          errors: [
            {
              class: 'pattern',
              message: '@validator-error-pattern',
              params: {
                actual: 'some text',
                description: "must start with 'other'",
                requiredPattern: '^other.*$',
              },
            },
            {
              class: 'minLength',
              message: '@validator-error-custom-text_7',
              params: {
                actualLength: 9,
                requiredLength: 50,
              },
            },
          ],
        },
        {
          id: null,
          message: null,
          lineagePaths: {
            formConfig: [
              'componentDefinitions',
              '2',
              'component',
              'config',
              'componentDefinitions',
              '3',
              'component',
              'config',
              'elementTemplate',
            ],
            dataModel: ['group_2', 'repeatable_2', 0],
            angularComponents: ['group_2', 'repeatable_2', 0],
            angularComponentsJsonPointer: '/group_2/repeatable_2/0',
          },
          errors: [
            {
              class: 'email',
              message: '@validator-error-email',
              params: {
                actual: 'not an email',
                description: 'email must be in format (name)@(domain.tld)',
                requiredPattern: FORM_VALIDATOR_EMAIL_REGEXP,
              },
            },
          ],
        },
        {
          id: 'default-1.0-draft',
          message: null,
          lineagePaths: {
            formConfig: [],
            dataModel: [],
            angularComponents: [],
            angularComponentsJsonPointer: '',
          },
          errors: [
            {
              class: 'different-values',
              message: '@validator-error-different-values',
              params: {
                controlCount: 2,
                controlNames: ['text_1', 'text_2'],
                valueCount: 1,
                values: ['text_1_value'],
              },
            },
          ],
        },
      ];

      let actual = null;
      const oldFormServiceGetFormByName = domain('FormsService').getFormByName;
      try {
        domain('FormsService').getFormByName = function (formName, editMode): Observable<any> {
          return of({ configuration: formConfig });
        };
        actual = await validateFormRecordValues(portal(), record);
      } finally {
        domain('FormsService').getFormByName = oldFormServiceGetFormByName;
      }

      const normalizeErrorResults = (results: any[]) => {
        return (results || []).map((item: any) => {
          const copy = _.cloneDeep(item);
          for (const err of copy.errors ?? []) {
            const pattern = err?.params?.requiredPattern;
            if (typeof pattern === 'string' && pattern.startsWith('/') && pattern.endsWith('/')) {
              err.params.requiredPattern = pattern.slice(1, -1);
            }
          }
          delete copy.parents;
          delete copy.lineagePaths;
          return copy;
        });
      };

      expect(normalizeErrorResults(actual)).to.eql(normalizeErrorResults(expected));
    });
  });

  describe('buildSchemaForFormConfig methods', function () {
    it('builds the expected schema', async function () {
      const formConfig: FormModel & FormConfigFrame = {
        ...formModelConfigStandard,
        componentDefinitions: [
          {
            name: 'text_1',
            model: {
              class: 'SimpleInputModel',
              config: {
                defaultValue: 'hello world!',
                validators: [
                  { class: 'required' },
                  { class: 'minLength', config: { minLength: 10 } },
                  { class: 'maxLength', config: { maxLength: 20 } },
                ],
              },
            },
            component: { class: 'SimpleInputComponent' },
          },
          {
            name: 'text_2',
            model: {
              class: 'SimpleInputModel',
              config: {
                defaultValue: '',
                validators: [{ class: 'required' }, { class: 'requiredTrue' }],
              },
            },
            component: { class: 'SimpleInputComponent' },
          },
          {
            name: 'group_2',
            model: {
              class: 'GroupModel',
              config: {
                defaultValue: {
                  text_3: 'group_2 text_3 default',
                  repeatable_2: ['group_2 repeatable_2 text_rpt_2 default'],
                },
              },
            },
            component: {
              class: 'GroupComponent',
              config: {
                componentDefinitions: [
                  {
                    name: 'text_4',
                    model: {
                      class: 'SimpleInputModel',
                      config: {
                        validators: [
                          { class: 'min', config: { min: 5 } },
                          { class: 'max', config: { max: 15 } },
                        ],
                      },
                    },
                    component: { class: 'SimpleInputComponent' },
                  },
                  {
                    name: 'text_3',
                    model: {
                      class: 'SimpleInputModel',
                      config: {
                        defaultValue: 'text_3 default',
                        validators: [
                          {
                            class: 'pattern',
                            config: {
                              pattern: /^some.*$/,
                              description: "must start with 'some'",
                            },
                          },
                          {
                            class: 'minLength',
                            message: '@validator-error-custom-text_7',
                            config: { minLength: 3 },
                          },
                        ],
                      },
                    },
                    component: { class: 'SimpleInputComponent' },
                  },
                  {
                    name: 'repeatable_2',
                    model: {
                      class: 'RepeatableModel',
                      config: { defaultValue: ['text_rpt_2 default 1', 'text_rpt_2 default 2'] },
                    },
                    component: {
                      class: 'RepeatableComponent',
                      config: {
                        elementTemplate: {
                          name: null,
                          model: {
                            class: 'SimpleInputModel',
                            config: {
                              validators: [{ class: 'email' }],
                            },
                          },
                          component: {
                            class: 'SimpleInputComponent',
                            config: { type: 'email' },
                          },
                        },
                      },
                    },
                  },
                  {
                    name: 'repeatable_3',
                    model: {
                      class: 'RepeatableModel',
                      config: { defaultValue: ['text_rpt_2 default 1', 'text_rpt_2 default 2'] },
                    },
                    component: {
                      class: 'RepeatableComponent',
                      config: {
                        elementTemplate: {
                          name: null,
                          model: {
                            class: 'GroupModel',
                            config: {
                              newEntryValue: {
                                repeatable_4: ['repeatable_4 default 1', 'repeatable_4 default 2'],
                              },
                            },
                          },
                          component: {
                            class: 'GroupComponent',
                            config: {
                              componentDefinitions: [
                                {
                                  name: 'repeatable_4',
                                  model: { class: 'RepeatableModel', config: {} },
                                  component: {
                                    class: 'RepeatableComponent',
                                    config: {
                                      elementTemplate: {
                                        name: null,
                                        model: {
                                          class: 'SimpleInputModel',
                                          config: {
                                            validators: [{ class: 'required' }],
                                          },
                                        },
                                        component: {
                                          class: 'SimpleInputComponent',
                                        },
                                      },
                                    },
                                  },
                                },
                              ],
                            },
                          },
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
        ],
      };
      const expected = {
        properties: {
          text_1: { type: 'string' },
          text_2: { type: 'string' },
          group_2: {
            properties: {
              text_3: { type: 'string' },
              text_4: { type: 'string' },
              repeatable_2: {
                elements: {
                  type: 'string',
                },
              },
              repeatable_3: {
                elements: {
                  properties: {
                    repeatable_4: {
                      elements: {
                        type: 'string',
                      },
                    },
                  },
                },
              },
            },
          },
        },
      };

      const actual = await portal().projection.buildSchemaForFormConfig(formConfig, 'edit');
      expect(actual).to.eql(expected);
    });
  });
});
