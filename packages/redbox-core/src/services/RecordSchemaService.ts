export * from '../recordSchema/RecordSchema';

export function configuredStorageProvider(host: { config: { storage?: unknown }; services?: Record<string, unknown> }, fallback?: unknown): unknown {
  const storage = host.config.storage;
  if (storage && typeof storage === 'object' && 'serviceName' in storage &&
      typeof storage.serviceName === 'string' && storage.serviceName.trim()) return host.services?.[storage.serviceName];
  return fallback;
}
