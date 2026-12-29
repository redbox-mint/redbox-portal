import { deepStrictEqual, strictEqual } from 'node:assert';
import {
  allowsFormMode,
  allowsFormRoles,
  formRoleAccess,
  formVisibilityAccess,
  formVisibilityBinding,
  formVisibilityRules,
  hasUncoveredFormRoles,
  widensFormVisibility,
} from '../../src/config/form-visibility';

describe('Projected field access', () => {
  it('keeps access closed for invalid roles and malformed mode restrictions', () => {
    const unrecognisedRole = formRoleAccess({ authorization: { allowRoles: ['', 42] } });
    strictEqual(allowsFormRoles(unrecognisedRole, ['Admin']), false);
    strictEqual(hasUncoveredFormRoles(unrecognisedRole, []), false);
    strictEqual(allowsFormMode({ denyModes: 'view' }, 'view'), false);
    strictEqual(allowsFormMode({ denyModes: 'view' }, 'edit'), true);
    strictEqual(allowsFormMode({ denyModes: {} }, 'view'), false);
  });
});

describe('formVisibilityBinding', () => {
  const edit = {
    name: 'title',
    model: { class: 'SimpleInputModel' },
    constraints: { allowModes: ['edit'] },
  };
  const heading = {
    name: 'ContentComponent-fields-0',
    component: {
      class: 'ContentComponent',
      config: { content: 'title', template: '<h1>{{get formData content ""}}</h1>' },
    },
    constraints: { allowModes: ['view'], denyModes: ['view'] },
  };

  it('matches a View heading to its rendered source even when the View version is hidden', () => {
    const group = { name: 'presentation', component: { class: 'GroupComponent' } };
    deepStrictEqual(formVisibilityBinding(edit, []), { key: '["title"]', mode: 'edit' });
    deepStrictEqual(formVisibilityBinding(heading, [group]), { key: '["title"]', mode: 'view' });
  });

  it('resolves a nested source against the record data path and preserves literal lookup keys', () => {
    const project = { name: 'project', component: { class: 'GroupComponent' } };
    const nested = {
      ...heading,
      component: {
        ...heading.component,
        config: { ...heading.component.config, content: 'project.title' },
      },
    };
    deepStrictEqual(formVisibilityBinding(edit, [project]), { key: '["project","title"]', mode: 'edit' });
    deepStrictEqual(formVisibilityBinding(nested, []), { key: '["project","title"]', mode: 'view' });
    nested.component.config.template = '{{lookup formData content}}';
    deepStrictEqual(formVisibilityBinding(nested, []), { key: '["project.title"]', mode: 'view' });
  });

  it('does not pair static content even if its name and content match an Edit field', () => {
    for (const template of ['', '<h1>{{content}}</h1>']) {
      const staticHeading = {
        ...heading,
        name: 'title',
        component: {
          ...heading.component,
          config: { ...heading.component.config, template },
        },
      };
      strictEqual(formVisibilityBinding(staticHeading, []), undefined);
    }
  });

  it('pairs both-mode fields through layout-only ancestors and honors the effective name', () => {
    const both = { ...edit, name: 'other', constraints: {}, overrides: { replaceName: 'title' } };
    const tab = { name: 'details', component: { class: 'TabContentComponent' } };
    deepStrictEqual(formVisibilityBinding(both, [tab]), { key: '["title"]', mode: 'all' });
    deepStrictEqual(formVisibilityBinding({ ...heading, constraints: {} }, []), { key: '["title"]', mode: 'all' });
    strictEqual(formVisibilityBinding({ ...both, overrides: { replaceName: null } }, [tab]), undefined);
  });

  it('distinguishes repeatable rows and literal dotted names from root fields and nested paths', () => {
    const repeatable = { name: 'title', model: {}, component: { class: 'RepeatableComponent' } };
    deepStrictEqual(formVisibilityBinding({ ...edit, name: null }, [repeatable]), {
      key: '["title",null]',
      mode: 'edit',
    });
    deepStrictEqual(formVisibilityBinding({ ...edit, name: 'project.title' }, []), {
      key: '["project.title"]',
      mode: 'edit',
    });
  });

  it('excludes storage-only inputs and groups that render their child fields separately', () => {
    const hidden = { ...edit, component: { class: 'SimpleInputComponent', config: { type: 'hidden' } } };
    strictEqual(formVisibilityBinding(hidden, []), undefined);
    strictEqual(formVisibilityBinding({ ...edit, component: { class: 'GroupComponent' } }, []), undefined);
  });

  it('compares equivalent restrictions and includes inherited roles in effective access', () => {
    const allow = { constraints: { allowModes: ['edit'], authorization: { allowRoles: ['Admin'] } } };
    const deny = { constraints: { denyModes: ['view'], authorization: { allowRoles: ['Admin'] } } };
    const parent = { constraints: { authorization: { allowRoles: ['Researcher', 'Admin'] } } };
    deepStrictEqual(formVisibilityRules(allow, false), formVisibilityRules(deny, false));
    strictEqual(formVisibilityAccess([allow, parent]), formVisibilityAccess([deny]));
    const restricted = { constraints: { authorization: { denyRoles: ['Admin'] } } };
    strictEqual(formVisibilityAccess([allow, restricted]), 'hidden');
  });
});

describe('widensFormVisibility', () => {
  const policy = (...clauses: string[][]) =>
    formVisibilityAccess(
      clauses.map((allowRoles) => ({
        constraints: { authorization: { allowRoles } },
      })),
    );

  it('compares two authored role policies as sets, including unrelated role names', () => {
    strictEqual(widensFormVisibility(policy(['Admin']), policy(['Researcher'])), true);
    strictEqual(widensFormVisibility(policy(['Researcher']), policy(['Admin'])), true);
    strictEqual(widensFormVisibility(policy(['SuperAdmin']), policy(['Admin'])), true);
    strictEqual(widensFormVisibility(policy(['Admin', 'Researcher']), policy(['Admin'])), false);
  });

  it('recognises inherited requirements when opening one of several role clauses', () => {
    const original = policy(['Admin'], ['Researcher']);
    strictEqual(widensFormVisibility(original, policy(['Admin'])), true);
    strictEqual(widensFormVisibility(policy(['Admin']), original), false);
    strictEqual(widensFormVisibility(original, policy(['Researcher'], ['Admin'])), false);
  });
});
