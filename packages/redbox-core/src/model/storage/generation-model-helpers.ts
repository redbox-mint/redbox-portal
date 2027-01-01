export function normalizedSlug(value: unknown): string {
  return (typeof value === 'string' || typeof value === 'number' ? String(value) : '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** Behavior-changing deployment configuration, independent of labels and publication audit. */
export function generationDeploymentContent(record: Record<string, unknown>): Record<string, unknown> {
  return {
    connectionId: record.connectionId,
    modelId: record.modelId,
    parameters: record.parameters ?? {},
    routingPolicy: record.routingPolicy ?? {},
    requiredCapabilities: record.requiredCapabilities ?? {},
  };
}

export function containsEmbeddedSecret(value: unknown, parentKey = ''): boolean {
  const secretKeys = /(^|[-_])(api[-_]?key|token|password|authorization|secret[-_]?value)($|[-_])/i;
  if (secretKeys.test(parentKey)) {
    return value != null && (typeof value !== 'string' || value.trim() !== '');
  }
  if (Array.isArray(value)) {
    return value.some(child => containsEmbeddedSecret(child));
  }
  if (value !== null && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).some(([key, child]) => containsEmbeddedSecret(child, key));
  }
  return false;
}
