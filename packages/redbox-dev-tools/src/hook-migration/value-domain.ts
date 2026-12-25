// Value-producing portions of v4.6.1 (575b56ce3), angular-legacy/shared/form.
// Keep these adapters local: never import or execute code from a source hook.
import type { LegacyField } from '@researchdatabox/redbox-core';
import { legacyOptions, LegacyWriter } from './v4-writer';
import { seeds } from './seed-inventory';

type Sample = { kind: string; value: unknown };
type Bundle = Record<string, unknown>;
const domains = new WeakMap<object, () => Sample[]>();
export function domainOf(field: object) {
  try {
    return domains.get(field)?.() ?? [];
  } catch {
    return [];
  }
}

// Keep raw defaults, options and translated strings out of summary.json.
export function sampler(files?: Map<string, string | Buffer>) {
  const labels: Bundle[] = [seeds.labels.en[0], seeds.labels.mri[0]];
  for (const [name, bytes] of files ?? []) {
    if (/^language-defaults\/(?:demo\/)?[\w-]+\/translation\.json$/.test(name))
      labels.push(JSON.parse(bytes.toString()));
  }
  return (field: object, legacy: LegacyField) => {
    domains.set(field, () => samples(legacy.raw, labels));
  };
}

function samples(raw: LegacyField['raw'], labels: Bundle[]): Sample[] {
  const d = legacyOptions(raw.class, raw.definition);
  const result: Sample[] = [];
  function add(kind: string, value: unknown) {
    result.push({ kind, value });
  }
  // FieldBase.getTranslated, constructor and createFormModel. In particular,
  // false and null are converted to the empty string by FormControl(value || '').
  for (const bundle of labels) {
    const writer = new LegacyWriter(d, { t: key => (Object.hasOwn(bundle, key) ? bundle[key] : key) });
    const initial = writer.createFormModel().value;
    switch (raw.class) {
      case 'TextField':
      case 'TextArea':
        add('initial', initial || '');
        add('cleared', '');
        add('populated', 'example');
        break;
      case 'Toggle':
        if (d.valueCheck && d.checkedWhen) return [];
        writer.value = writer.setToggle();
        add('initial', writer.createFormModel().value);
        add('cleared', false);
        add('populated', true);
        break;
      case 'SelectionField': {
        if (!Array.isArray(d.options) || !d.options.length || d.selectFor || d.storeValueAndLabel || d.useFormGroup)
          return [];
        const multiple = d.controlType === 'checkbox';
        const checked: unknown[] = [];
        for (const [i, option] of d.options.entries()) {
          if (!option || !Object.hasOwn(option, 'value')) return [];
          const key = option.value;
          if (typeof key !== 'string') return [];
          const selected = writer.getTranslated(key, key);
          if (typeof selected !== 'string') return [];
          if (multiple && Array.isArray(initial) && initial.includes(selected) && selected) checked.push(selected);
          add('option:' + i, multiple ? [key] : key);
          if (selected !== key) add('translated', multiple ? [selected] : selected);
        }
        add('initial', multiple ? checked : initial || '');
        // Radio and dropdown controls have no clear action. An empty option
        // or an untouched empty model is already covered above.
        if (multiple) add('cleared', []);
        break;
      }
      case 'VocabField': {
        add('initial', initial || '');
        const data: Record<string, string> = Object.create(null);

        // VocabField.getValue / getFieldValuePair and VocabFieldComponent.onKeyup.
        for (const mapping of d.fieldNames) {
          const pairs = typeof mapping === 'string' ? { [mapping]: mapping } : mapping;
          for (const source of Object.values(pairs)) {
            if (typeof source !== 'string') return [];
            data[source] = 'example';
          }
        }
        add('populated', writer.getValue(d.storeLabelOnly ? 'example' : data));
        if (!d.restrictToSelection && !d.disableEditAfterSelect) {
          add('cleared', d.storeFreeTextAsString ? '' : writer.getValue(''));
          add('free-text', writer.getValue('example'));
        } else add('cleared', null);
        break;
      }
      case 'DataLocation': {
        add('initial', d.value);
        add('cleared', []);
        // DataLocationField.addLocation pushes the configured type verbatim.
        const types = d.dataTypes;
        if (!Array.isArray(types)) return [];
        for (const [i, type] of types.entries()) {
          if (typeof type?.value !== 'string') return [];
          writer.setEmptyValue();
          writer.newLocation.type = type.value;
          writer.newLocation.location = 'example';
          writer.addLocation();
          add('option:' + i, writer.value);
        }
        add('upload', [
          {
            type: 'attachment',
            location: 'example',
            notes: '',
            fileId: 'id',
            name: 'example',
            uploadUrl: 'example',
            size: 1,
            mimeType: 'text/plain',
            pending: true,
          },
        ]);
        break;
      }
      default:
        return [];
    }
  }
  return result;
}
