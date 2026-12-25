import { createMigratedFigsharePublishingConfig } from '../commands/form-config';
import { Config, object, lookup, Value } from './static-config';
import { brandedSettings } from './config-moves';
import type { Contribution, Finding, Report } from './discovery';

function only(value: Value, allowed: string[]): value is Config {
  return object(value) && Object.keys(value).every(key => allowed.includes(key));
}

function link(value: Value) {
  return (
    only(value, ['id', 'labelKey', 'href', 'requiresAuth', 'hideWhenAuth', 'requiredRoles']) &&
    typeof value.id === 'string' &&
    typeof value.labelKey === 'string' &&
    typeof value.href === 'string' &&
    /^\/(?!\/)[\w/.-]*$/.test(value.href) &&
    [value.requiresAuth, value.hideWhenAuth].every(flag => flag === undefined || typeof flag === 'boolean') &&
    (value.requiredRoles === undefined ||
      (Array.isArray(value.requiredRoles) && value.requiredRoles.every(role => typeof role === 'string')))
  );
}

function asDefault(key: string, value: Value) {
  if (
    key === 'menu' &&
    only(value, ['items', 'showSearch']) &&
    typeof value.showSearch === 'boolean' &&
    Array.isArray(value.items) &&
    value.items.every(link)
  )
    return value;
  if (
    key === 'homePanels' &&
    only(value, ['panels']) &&
    Array.isArray(value.panels) &&
    value.panels.every(
      panel =>
        only(panel, ['id', 'titleKey', 'iconClass', 'columnClass', 'items']) &&
        [panel.id, panel.titleKey, panel.iconClass, panel.columnClass].every(v => typeof v === 'string') &&
        Array.isArray(panel.items) &&
        panel.items.every(link)
    )
  )
    return value;
  if (
    key === 'figshareAPI' &&
    only(value, ['baseURL', 'frontEndURL', 'mapping', 'APIToken']) &&
    typeof value.baseURL === 'string' &&
    typeof value.frontEndURL === 'string' &&
    only(value.mapping, ['figshareItemType', 'recordFigArticleURL', 'recordFigArticleId', 'recordDataLocations']) &&
    !value.APIToken &&
    [value.baseURL, value.frontEndURL].every(url => /^https:\/\/[^?#@]+$/.test(url))
  ) {
    try {
      const { migrationReport, ...result } = createMigratedFigsharePublishingConfig('default', value);
      if (!migrationReport.omittedTransitionParameters && !migrationReport.unsupportedLegacyTemplates.length)
        return result as unknown as Config;
    } catch {
      /* Do not publish a parser error containing a legacy value. */
    }
  }
}

// Keep the original v4 snapshot for comparison. Translate only complete,
// unambiguous defaults. Per-brand overrides and runtime settings need review.
export function appDefaults(
  owned: Config,
  effective: Config,
  contributions: Contribution[],
  findings: Finding[],
  report: Report
) {
  const moved = new Map<string, Config>();
  for (const key of Object.keys(owned)) {
    const reader = brandedSettings[key] ?? (Object.values(brandedSettings).includes(key) ? key : undefined);
    if (!reader || key === 'raid') continue; // Dedicated RAiD mapper diagnostics run in verifyConfig.
    const value = asDefault(key, effective[key]);
    if (
      !value ||
      lookup(effective, ['brandingConfigurationDefaults', reader]) !== undefined ||
      contributions.some(c => c.replacedPaths?.some(parts => parts[0] === key))
    ) {
      report(key, 'APPCONFIG_REVIEW', 1, 'brandingConfigurationDefaults.' + reader);
      continue;
    }
    moved.set(key, value);
    for (const item of contributions.filter(item => item.group === 'config' && item.subject === key)) {
      item.target = 'src/config/brandingConfigurationDefaults.ts';
      item.registration = 'registerRedboxConfig';
      for (const finding of findings)
        if (finding.file === item.file && finding.code === 'NON_CORE_KEY' && finding.subject === key)
          finding.informational = true;
    }
  }
  return moved;
}
