/** Match the record dropdown's empty value while preserving stored answers and defaults. */
interface ChoiceField {
  name: string;
  componentClass: string;
  writesValue: boolean;
  children: readonly ChoiceField[];
  item?: ChoiceField;
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function applyDropdownSelections(fields: readonly ChoiceField[], sample: Record<string, unknown>) {
  function applyFields(items: readonly ChoiceField[], parent: Record<string, unknown> | undefined) {
    let result = parent;
    for (const field of items) {
      if (!field.name || !field.writesValue) {
        result = applyFields(field.children, result);
        continue;
      }
      const current = result && Object.hasOwn(result, field.name) ? result[field.name] : undefined;
      const next = applyField(field, current);
      if (next !== current) result = { ...result, [field.name]: next };
    }
    return result;
  }

  function applyField(field: ChoiceField, value: unknown): unknown {
    if (field.componentClass === 'DropdownInputComponent') return value ?? '';
    if (field.item && Array.isArray(value)) {
      const item = field.item;
      const rows = value.map((row) => {
        if (!item.name || !item.writesValue) return applyField(item, row);
        if (object(row) || row == null) return applyFields([item], row ?? undefined) ?? row;
        return row;
      });
      return rows.some((row, index) => row !== value[index]) ? rows : value;
    }
    if (field.children.length && (object(value) || value == null))
      return applyFields(field.children, value ?? undefined) ?? value;
    return value;
  }

  return applyFields(fields, sample) ?? sample;
}
