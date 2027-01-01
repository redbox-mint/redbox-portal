/** Form and generation configuration accept legacy non-string values, including numeric choice codes.
 * Apply a supplied fallback only for missing values, preserving false, zero and empty strings.
 */
export function configText(value: unknown, fallback?: string): string {
  if (value == null && fallback !== undefined) return fallback;
  return String(value);
}
