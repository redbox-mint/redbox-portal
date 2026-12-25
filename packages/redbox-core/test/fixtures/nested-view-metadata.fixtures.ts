import {
  FormConfigFrame, FormConfigOutline, FormModesConfig, nothingLogger, QuestionTreeOutcomeInfoKey,
  QuestionTreeFormComponentDefinitionFrame, AvailableFormComponentDefinitionFrames,
  GroupFormComponentDefinitionFrame, SimpleInputFormComponentDefinitionFrame,
} from '@researchdatabox/sails-ng-common';

export function fixtureConfig(node: unknown): Record<PropertyKey, unknown> {
  if (!node || typeof node !== 'object' || !('component' in node)) throw new Error('Missing component');
  const component = node.component;
  if (!component || typeof component !== 'object' || !('config' in component)) throw new Error('Missing config');
  const config = component.config;
  if (!isObject(config)) throw new Error('Invalid component config');
  return config;
}

function isObject(value: unknown): value is Record<PropertyKey, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function fixtureChildren(node: unknown): Record<PropertyKey, unknown>[] {
  const children: unknown = fixtureConfig(node).componentDefinitions;
  if (!Array.isArray(children) || !children.every(isObject)) throw new Error('Missing child definitions');
  return children;
}

export function fixtureChild(node: unknown, name: string) {
  const child = fixtureChildren(node).find(field => field.name === name);
  if (!child) throw new Error('Missing fixture child');
  return child;
}
import { reusableFormDefinitions } from '../../src/config/reusableFormDefinitions.config';
import { ConstructFormConfigVisitor } from '../../src/visitor/construct.visitor';
import { ClientFormConfigVisitor } from '../../src/visitor/client.visitor';

/** Both controller paths and the service use real construction and authorization. */
export async function buildNestedViewForm(
  data: FormConfigFrame, formMode: FormModesConfig, userRoles: string[], record: Record<string, unknown>,
  beforeClient?: (form: FormConfigOutline) => void
) {
  const form = await new ConstructFormConfigVisitor(nothingLogger).start({ data, formMode, record, reusableFormDefs: reusableFormDefinitions });
  if (typeof beforeClient === 'function') beforeClient(form);
  return new ClientFormConfigVisitor(nothingLogger).start({ form, formMode, userRoles });
}

export function questionTreeViewFixture(retainContainers = false) {
  const tree = (): QuestionTreeFormComponentDefinitionFrame => ({
    name: 'tree',
    component: {
      class: 'QuestionTreeComponent',
      config: {
        questions: ['question_1', 'question_2', 'question_3'].map(id => ({
          id,
          label: id,
          answersMin: 1,
          answersMax: 1,
          answers: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }],
          rules: { op: 'true' },
        })),
      },
    },
    model: { class: 'QuestionTreeModel', config: {} },
  });
  const answers = () => ({
    question_1: 'yes', question_2: 'no', question_3: 'yes', unknown: 'secret',
    [QuestionTreeOutcomeInfoKey]: 'secret',
  });
  const data: FormConfigFrame = {
    name: 'question-tree-authorization',
    componentDefinitions: [tree(), {
      name: 'parent',
      component: { class: 'GroupComponent', config: { componentDefinitions: [tree()] } },
      model: { class: 'GroupModel', config: {} },
      ...(retainContainers ? { constraints: { allowModes: ['view', 'edit'] } } : {}),
    }, {
      name: 'rows',
      component: { class: 'RepeatableComponent', config: { elementTemplate: {
        name: '',
        component: { class: 'GroupComponent', config: { componentDefinitions: [tree()] } },
        model: { class: 'GroupModel', config: {} },
      } } },
      model: { class: 'RepeatableModel', config: {} },
      ...(retainContainers ? { constraints: { allowModes: ['view', 'edit'] } } : {}),
    }],
  };
  // The DSL generates the question controls during construction. Apply their
  // constraints before the real client visitor performs authorization.
  const beforeClient = (form: FormConfigOutline) => {
    const [treeNode, parent, rows] = form.componentDefinitions;
    const template = fixtureConfig(rows).elementTemplate;
    for (const node of [treeNode, fixtureChild(parent, 'tree'), fixtureChild(template, 'tree')]) {
      fixtureChild(node, 'question_2').constraints = { authorization: { allowRoles: ['Admin'] } };
      fixtureChild(node, 'question_3').constraints = { allowModes: ['edit'] };
    }
  };
  return { data, metadata: { tree: answers(), parent: { tree: answers() }, rows: [{ tree: answers() }] }, beforeClient };
}

export function nestedViewFixture(retainContainers: boolean) {
  const leaf = (name: string, extra = {}): SimpleInputFormComponentDefinitionFrame => ({
    name,
    component: { class: 'SimpleInputComponent', config: {} },
    model: { class: 'SimpleInputModel', config: {} },
    ...extra,
  });
  const children = () => [
    leaf('public'),
    leaf('restricted', { constraints: { authorization: { allowRoles: ['Admin'] } } }),
    leaf('editOnly', { constraints: { allowModes: ['edit'] } }),
  ];
  const group = (name: string, componentDefinitions: AvailableFormComponentDefinitionFrames[]): GroupFormComponentDefinitionFrame => ({
    name,
    component: { class: 'GroupComponent', config: { componentDefinitions } },
    model: { class: 'GroupModel', config: {} },
    ...(retainContainers ? { constraints: { allowModes: ['view', 'edit'] } } : {}),
  });
  const objectLeaf: SimpleInputFormComponentDefinitionFrame = {
    ...leaf('servicenow_teams_result', { constraints: { authorization: { allowRoles: ['Admin'] } } }),
    component: { class: 'SimpleInputComponent', config: { type: 'hidden' } },
  };
  const row = (prefix: string) => ({
    public: `${prefix}-visible`,
    restricted: `${prefix}-role-secret`,
    editOnly: `${prefix}-mode-secret`,
    serverOnly: `${prefix}-server-secret`,
  });
  const metadata = {
    parent: { ...row('parent'), nested: row('nested') },
    rows: [0, 1].map(i => ({ ...row(`row${i}`), nested: row(`row${i}-nested`) })),
    'storage-data-requirements': ['teams', 'irds'],
    objectLeaf: {
      arbitrary: { nested: ['intact', { value: true }] },
      name: 'serverOnly',
      component: { class: 'ContentComponent' },
    },
    servicenow_teams_result: { result: { sys_id: 'service-result', teams: ['one', 'two'] } },
    servicenow_irds_result: { result: { sys_id: 'irds-result', data: { status: 'success' } } },
    // A nested component name must not select this top-level field.
    public: 'top-level-secret',
    serverOnly: 'top-level-server-secret',
  };
  const data: FormConfigFrame = {
    name: 'nested-authorization',
    type: 'dataset',
    componentDefinitions: [
      group('parent', [...children(), group('nested', children())]),
      {
        name: 'rows',
        component: {
          class: 'RepeatableComponent',
          config: {
            elementTemplate: group('', [...children(), group('nested', children())]),
          },
        },
        model: { class: 'RepeatableModel', config: {} },
        ...(retainContainers ? { constraints: { allowModes: ['view', 'edit'] } } : {}),
      },
      {
        name: 'storage-data-requirements',
        component: {
          class: 'CheckboxInputComponent',
          config: {
            options: [
              { value: 'teams', label: 'Teams' },
              { value: 'irds', label: 'IRDS' },
            ],
          },
        },
        model: { class: 'CheckboxInputModel', config: {} },
      },
      leaf('objectLeaf', retainContainers ? { constraints: { allowModes: ['view', 'edit'] } } : {}),
      objectLeaf,
      { ...objectLeaf, name: 'servicenow_irds_result' },
      leaf('visibilityTarget', {
        expressions: ['layout.visible', 'component.visible', 'field.visible'].map(target => ({
          name: target,
          config: { target, runInViewMode: true, template: '$exists(formData.`storage-data-requirements`)' },
        })),
      }),
    ],
  };
  const expected = (roles: string[]) => {
    const allowedRow = (value: ReturnType<typeof row>) => ({
      public: value.public,
      ...(roles.includes('Admin') ? { restricted: value.restricted } : {}),
    });
    return {
      parent: { ...allowedRow(metadata.parent), nested: allowedRow(metadata.parent.nested) },
      rows: metadata.rows.map(value => ({ ...allowedRow(value), nested: allowedRow(value.nested) })),
      'storage-data-requirements': metadata['storage-data-requirements'],
      objectLeaf: metadata.objectLeaf,
      ...(roles.includes('Admin')
        ? {
            servicenow_teams_result: metadata.servicenow_teams_result,
            servicenow_irds_result: metadata.servicenow_irds_result,
          }
        : {}),
    };
  };
  return { data, metadata, expected };
}
