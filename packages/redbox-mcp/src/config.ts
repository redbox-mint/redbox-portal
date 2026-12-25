import { mcpBrandName, mcpSetup, parseMcpConfig } from './settings';
export * from './settings';

/** The deployment environment is authoritative, including over customer hook overrides. */
export function mcpDeploymentEnabled(environment: NodeJS.ProcessEnv = process.env): boolean {
  return environment.REDBOX_MCP_ENABLED?.trim().toLowerCase() === 'true';
}

export function resolveMcpConfig(configuration: unknown, brandName: string) {
  return parseMcpConfig(configuration, brandName, mcpDeploymentEnabled());
}

/** No global/default-brand lookup: inherited settings must explicitly bind to this existing brand. */
export function brandMcpSettings(brandName: unknown): { mcp: unknown; mcpSetup: unknown } | undefined {
  if (!mcpDeploymentEnabled() || !mcpBrandName.safeParse(brandName).success || typeof brandName !== 'string')
    return undefined;
  const brand = BrandingService.getBrand(brandName);
  if (!brand || brand.name !== brandName || typeof sails.config.brandingAware !== 'function') return undefined;
  const configuration = sails.config.brandingAware(brandName);
  const settings = configuration && Reflect.get(configuration, 'mcp');
  if (
    !settings ||
    typeof settings !== 'object' ||
    Reflect.get(settings, 'brand') !== brandName ||
    Reflect.get(settings, 'enabled') !== true
  )
    return undefined;
  return { mcp: settings, mcpSetup: Reflect.get(configuration, 'mcpSetup') ?? mcpSetup };
}
