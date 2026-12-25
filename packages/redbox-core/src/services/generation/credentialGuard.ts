// Inspect decoded keys and values. Only the known prompt frames and response
// body are JSON documents. Never recursively parse arbitrary strings.
export function credentialGuard(secret: string) {
  const escaped = JSON.stringify(secret).slice(1, -1);
  const matches = (value: string) => value.includes(secret) || value.includes(escaped);
  function contains(value: unknown): boolean {
    // Fail closed on pathological structures, including cycles from custom adapters.
    let remaining = 1_000_000;
    function visit(item: unknown, depth: number): boolean {
      if (--remaining < 0 || depth > 64) return true;
      if (typeof item === 'string') return matches(item);
      if (!item || typeof item !== 'object') return false;
      for (const key in item) {
        if (Object.hasOwn(item, key) && (matches(key) || visit(Reflect.get(item, key), depth + 1))) return true;
      }
      return false;
    }
    return visit(value, 0);
  }
  function document(text: string): boolean {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      // The candidate validator handles malformed provider output.
      return matches(text);
    }
    return contains(parsed);
  }
  function message({ content }: { content: string }) {
    const catalogue = 'OUTPUT FIELD CATALOGUE\n';
    const evidence = 'BEGIN UNTRUSTED EVIDENCE\n';
    const end = '\nEND UNTRUSTED EVIDENCE';
    if (content.startsWith(catalogue)) return document(content.slice(catalogue.length));
    if (content.startsWith(evidence) && content.endsWith(end))
      return document(content.slice(evidence.length, -end.length));
    return false;
  }
  return { contains, document, message };
}
