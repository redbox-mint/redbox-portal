/** DropdownInputComponent silently selects an option before change tracking starts. */
export function initialDropdownSelection(
  value: unknown,
  { options = [], placeholder }: { options?: readonly { value?: unknown }[]; placeholder?: unknown } = {}
) {
  if (value != null && value !== '') return value;
  if (placeholder || options.some(option => option.value === '')) return '';
  return options[0]?.value ?? value ?? null;
}
