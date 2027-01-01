import {
  formVisibilityBinding,
  handlebarsInstance,
  pdfVersionAccess,
  pdfVersionSourceKind,
} from '@researchdatabox/sails-ng-common';
import { outline, type Definition } from './form-config-draft';
import { pairEdit, splitModePair, standardView, viewDisplays, viewRemovalSettings } from './form-config-mode-pair';

const field = (): Definition => ({
  name: 'reference',
  component: { class: 'SimpleInputComponent', config: { placeholder: 'Name', customSetting: 'Keep' } },
  model: { class: 'SimpleInputModel', config: { validators: [{ class: 'required' }], other: true } },
  layout: { class: 'DefaultLayout', config: { label: 'Reference' } },
  expressions: [{ name: 'test', config: { target: 'field.visible' } }],
  constraints: { authorization: { allowRoles: ['Researcher'] } },
});

describe('Edit and View authoring', () => {
  it('preserves a grouped binding and blocks split and unlink for repeats and their templates', () => {
    const original = field();
    const group: Definition = {
      name: 'contact',
      component: { class: 'GroupComponent', config: { componentDefinitions: [original] } },
    };
    const grouped = outline([group])[0].children[0];
    const split = splitModePair(grouped, 'text');
    if (typeof split === 'string') throw Error(split);
    expect(formVisibilityBinding(split.edit, [group])?.key).toBe('["contact","reference"]');
    expect(formVisibilityBinding(split.view, [group])?.key).toBe('["contact","reference"]');
    const repeatable: Definition = {
      name: 'people',
      component: { class: 'RepeatableComponent', config: { elementTemplate: group } },
    };
    const [list] = outline([repeatable]);
    expect(splitModePair(list, 'text')).toMatch(/unavailable for repeating fields/);
    const descendant = list.children[0].children[0];
    expect(splitModePair(descendant, 'text')).toMatch(/Each row uses the same item template/);
    expect(
      pairEdit({ componentDefinitions: [repeatable] }, descendant, original, {
        summary: [],
        message: '',
        control: 'test',
      })
    ).toMatch(/unavailable inside a repeating field/);
  });

  it('splits with one binding, preserved Rules and validators, and one lossless Undo', () => {
    const original = field();
    const after = field();
    const draft = { name: 'draft', componentDefinitions: [original, after] };
    const node = outline(draft.componentDefinitions)[0];
    const split = splitModePair(node, 'text');
    if (typeof split === 'string') throw Error(split);
    expect(split.edit).toEqual({ ...original, constraints: { ...original.constraints, allowModes: ['edit'] } });
    expect(split.view.expressions).toEqual(original.expressions);
    expect(split.view.model).toEqual({ class: 'SimpleInputModel', config: { other: true } });
    expect(split.view.constraints).toEqual({ ...original.constraints, allowModes: ['view'] });
    expect(formVisibilityBinding(split.edit, [])?.key).toBe(formVisibilityBinding(split.view, [])?.key);
    expect(formVisibilityBinding(split.view, [])?.mode).toBe('view');
    const proposal = pairEdit(draft, node, split.edit, {
      insert: split.view,
      summary: [],
      message: '',
      control: 'test',
    });
    if (typeof proposal === 'string') throw Error(proposal);
    expect(proposal.previousPointer?.('/componentDefinitions/2/name')).toBe('/componentDefinitions/1/name');
    expect(proposal.previousPointer?.('/componentDefinitions/1/name')).toBeUndefined();
    const restore = proposal.edit.apply();
    expect(draft.componentDefinitions).toEqual([split.edit, split.view, after]);
    restore();
    expect(draft.componentDefinitions[0]).toBe(original);
    expect(draft.componentDefinitions[1]).toBe(after);
  });

  it('returns a generated pair to standard View and leaves a divergent View unavailable', () => {
    const original = field();
    const split = splitModePair(outline([original])[0], 'emphasis');
    if (typeof split === 'string') throw Error(split);
    const draft = { name: 'draft', componentDefinitions: [split.edit, split.view] };
    const [edit, view] = outline(draft.componentDefinitions);
    expect(standardView(edit, view)).toEqual(original);
    split.view.constraints!.authorization = { allowRoles: ['Admin'] };
    expect(standardView(edit, view)).toMatch(/expose/);
    const keepEdit = pairEdit(draft, edit, split.edit, { view, summary: [], message: '', control: 'test' });
    if (typeof keepEdit === 'string') throw Error(keepEdit);
    const restore = keepEdit.edit.apply();
    expect(draft.componentDefinitions).toEqual([split.edit]);
    restore();
    expect(draft.componentDefinitions).toEqual([split.edit, split.view]);
  });

  it('unlinks a root View display from a tab Edit answer and restores both containers in one Undo', () => {
    const original = field();
    const split = splitModePair(outline([original])[0], 'text');
    if (typeof split === 'string') throw Error(split);
    const tab: Definition = {
      name: 'project',
      component: {
        class: 'TabContentComponent',
        config: { componentDefinitions: [split.edit, field()] },
      },
    };
    const draft = { name: 'draft', componentDefinitions: [split.view, tab] };
    const [view, project] = outline(draft.componentDefinitions);
    const edit = project.children[0];
    expect(standardView(edit, view)).toMatch(/different answer/);
    const proposal = pairEdit(draft, edit, split.edit, { view, summary: [], message: '', control: 'test' });
    if (typeof proposal === 'string') throw Error(proposal);
    expect(proposal.previousPointer?.('/componentDefinitions/0/component/config/componentDefinitions/0/name')).toBe(
      edit.pointer + '/name'
    );
    const restore = proposal.edit.apply();
    expect(draft.componentDefinitions).toEqual([tab]);
    expect(tab.component.config!.componentDefinitions![0]).toBe(split.edit);
    restore();
    expect(draft.componentDefinitions).toEqual([split.view, tab]);
  });

  it('omits empty constraints when restoring a generated pair', () => {
    const original = field();
    delete original.constraints;
    const split = splitModePair(outline([original])[0], 'text');
    if (typeof split === 'string') throw Error(split);
    const [edit, view] = outline([split.edit, split.view]);
    expect(standardView(edit, view)).toEqual(original);
  });

  it('refuses to widen mode access or expose a hidden value with a View template', () => {
    const editOnly = field();
    editOnly.constraints!.allowModes = ['edit'];
    expect(splitModePair(outline([editOnly])[0], 'text')).toMatch(/View access/);
    const hidden = field();
    hidden.layout!.config!.visible = false;
    expect(splitModePair(outline([hidden])[0], 'text')).toMatch(/expose/);
  });

  it('unlinks only the single View override and lists custom settings explicitly', () => {
    const original = field();
    original.overrides = {
      replaceName: 'other',
      formModeClasses: {
        view: { component: 'ContentComponent', template: '<p>{{content}}</p>', unknown: true },
      },
    };
    const node = outline([original])[0];
    expect(viewRemovalSettings(original, false)).toEqual([
      'View presentation',
      'View template',
      'Additional View setting “unknown”',
    ]);
    expect(standardView(node)).toEqual({ ...original, overrides: { replaceName: 'other', formModeClasses: {} } });
  });

  it('offers escaped View presentations and keeps numeric controls hidden in the PDF preset', () => {
    for (const display of Object.values(viewDisplays)) {
      const html = handlebarsInstance().compile(display.template)({ content: '<img>' });
      expect(html).toContain('&lt;img&gt;');
    }
    const number = field();
    number.component.config!['type'] = 'number';
    delete number.expressions;
    const result = splitModePair(outline([number])[0], 'hidden-number');
    if (typeof result === 'string') throw Error(result);
    expect(result.view.component.config!['visible']).toBeFalse();
    expect(result.view.model?.config?.validators).toBeUndefined();
    expect(result.edit.model?.config?.validators).toEqual(number.model?.config?.validators);
    expect(pdfVersionSourceKind(result.view)).toBe('Number');
    expect(pdfVersionAccess(result.view).modes).toEqual(['view']);
  });
});
