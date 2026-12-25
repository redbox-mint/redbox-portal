import { mcpSetup, parseMcpConfig } from './settings';
import { selected, type McpHost } from './extension';
export * from './settings';

export function mcpDeploymentEnabled(environment: NodeJS.ProcessEnv = process.env): boolean {
  return environment.RBPORTAL_MCP_ENABLED === 'true';
}

export function resolveMcpConfig(configuration: unknown, brandName: string) {
  return parseMcpConfig(configuration, brandName, mcpDeploymentEnabled());
}

export function brandMcpSettings(brandName: unknown, host: Pick<McpHost, 'enabled' | 'brand'>) {
  const brand = selected(host, brandName);
  return brand && { mcp: brand.mcp, mcpSetup: brand.mcpSetup ?? mcpSetup };
}
