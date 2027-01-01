/** Keep the original String conversion for stored codes and labels, including legacy non-string values. */
export function formValueText(value: unknown): string {
  const printable: { toString(): string } = value ?? '';
  return String(printable);
}
