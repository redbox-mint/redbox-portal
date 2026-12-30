import { FormArray, FormControl, FormGroup } from '@angular/forms';
import { PreviewSample } from './preview-sample';

describe('PreviewSample', () => {
  it('preserves answers omitted by the projection, including on moved rows', () => {
    const first = new FormGroup({ shared: new FormControl('one') });
    const second = new FormGroup({ shared: new FormControl('two') });
    const rows = new FormArray([first, second]);
    const group = new FormGroup({ shared: new FormControl('visible', { nonNullable: true }), rows });
    const form = new FormGroup({ group, internal: new FormControl('ignore') });
    const sample = new PreviewSample({
      group: { hidden: 'group only', rows: [{ hidden: 'first only' }, { hidden: 'second only' }] },
      other: 'untouched',
    });
    const read = () => sample.read(form, name => name !== 'internal');

    read();
    rows.removeAt(1);
    rows.insert(0, second);
    first.controls.shared.setValue(null);
    group.controls.shared.disable();
    expect(read()).toEqual({
      group: {
        hidden: 'group only',
        shared: 'visible',
        rows: [
          { hidden: 'second only', shared: 'two' },
          { hidden: 'first only', shared: null },
        ],
      },
      other: 'untouched',
    });
    rows.removeAt(0);
    rows.push(new FormGroup({ shared: new FormControl('new') }));
    expect((read()['group'] as { rows: unknown[] }).rows).toEqual([
      { hidden: 'first only', shared: null },
      { shared: 'new' },
    ]);
  });
});
