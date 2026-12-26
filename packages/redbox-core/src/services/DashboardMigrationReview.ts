import { DashboardTarget, parseDashboardTarget, targetKey, targetLabel, validateDashboardSettings, setTargetSettings, normaliseDashboardSettings } from '../configmodels/DashboardSettings';
import type { LegacyConversionResult, LegacyMigrationFinding } from './DashboardLegacyConversion';

type AnyRecord = Record<string, unknown>;

function isPlainObject(value: unknown): value is AnyRecord {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

interface DashboardMigrationReplacement {
  brand: string;
  target: unknown;
  settings: unknown;
}

export interface DashboardMigrationResolutions {
  captureFingerprints: Record<string, string>;
  acceptedFindingIdsByBrand: Record<string, string[]>;
  replacements: DashboardMigrationReplacement[];
}

/** Name of the app-local migration wrapper that runs the legacy conversion. */
export const DASHBOARD_CONFIGURATION_MIGRATION_NAME = '20260925T000000-dashboard-stage-configuration';
export function parseResolutions(parsed: unknown): DashboardMigrationResolutions {
  if (!isPlainObject(parsed)) {
    throw new Error('Dashboard migration resolutions must be a JSON object.');
  }
  if (parsed.acceptedFindingIds !== undefined) {
    const legacyIds = parsed.acceptedFindingIds;
    if (!Array.isArray(legacyIds) || legacyIds.length > 0) {
      throw new Error(
        'Unscoped acceptedFindingIds are unsafe across brands. Use acceptedFindingIdsByBrand and bind each decision to captureFingerprints.<brand>.'
      );
    }
  }
  const captureFingerprints = parsed.captureFingerprints ?? {};
  const acceptedFindingIdsByBrand = parsed.acceptedFindingIdsByBrand ?? {};
  const replacements = parsed.replacements ?? [];
  if (
    !isPlainObject(captureFingerprints) ||
    Object.values(captureFingerprints).some(value => typeof value !== 'string' || value.trim() === '')
  ) {
    throw new Error(
      'Dashboard migration captureFingerprints must map brand names to non-empty preflight fingerprints.'
    );
  }
  if (
    !isPlainObject(acceptedFindingIdsByBrand) ||
    Object.values(acceptedFindingIdsByBrand).some(
      ids => !Array.isArray(ids) || ids.some(id => typeof id !== 'string' || id.trim() === '')
    )
  ) {
    throw new Error('Dashboard migration acceptedFindingIdsByBrand must map brand names to arrays of finding IDs.');
  }
  if (
    !Array.isArray(replacements) ||
    replacements.some(
      replacement =>
        !isPlainObject(replacement) ||
        typeof replacement.brand !== 'string' ||
        replacement.brand.trim() === '' ||
        !parseDashboardTarget(replacement.target) ||
        !isPlainObject(replacement.settings)
    )
  ) {
    throw new Error('Dashboard migration replacements must include a brand, a valid target and complete settings.');
  }
  return {
    captureFingerprints: captureFingerprints as Record<string, string>,
    acceptedFindingIdsByBrand: acceptedFindingIdsByBrand as Record<string, string[]>,
    replacements: replacements as DashboardMigrationReplacement[],
  };
}

// Both publication and offline cutover review use the exact same decision rules.
export function resolveDashboard(brand: {name:string}, conversion: LegacyConversionResult, resolutions: DashboardMigrationResolutions | null) {
  const acceptedIds = resolutions && Object.prototype.hasOwnProperty.call(resolutions.acceptedFindingIdsByBrand, brand.name)
    ? resolutions.acceptedFindingIdsByBrand[brand.name]
    : [];
  const accepted = new Set(acceptedIds);
  const replacements = (resolutions?.replacements ?? []).filter(replacement => replacement.brand === brand.name);
  const replacementTargets = new Map<string, DashboardTarget>();
  for (const replacement of replacements) {
    const target = parseDashboardTarget(replacement.target)!;
    const key = targetKey(target);
    if (replacementTargets.has(key)) {
      throw new Error(
        `Dashboard migration resolutions contain more than one replacement for ${brand.name} / ${targetLabel(target)}.`
      );
    }
    replacementTargets.set(key, target);
  }

  const resolutionFindings = conversion.findings.filter(
    (f: LegacyMigrationFinding) => f.severity === 'resolution'
  );
  const unmatchedReplacements = Array.from(replacementTargets.values()).filter(
    target =>
      !resolutionFindings.some(finding => finding.target && targetKey(finding.target) === targetKey(target))
  );
  if (unmatchedReplacements.length) {
    throw new Error(
      `Dashboard migration replacement for brand ${brand.name} does not match a finding that needs resolution (${unmatchedReplacements.map(targetLabel).join(', ')}). Re-run preflight and check the target.`
    );
  }

  const hasDecisions = accepted.size > 0 || replacements.length > 0;
  const expectedFingerprint = resolutions && Object.prototype.hasOwnProperty.call(resolutions.captureFingerprints, brand.name)
    ? resolutions.captureFingerprints[brand.name]
    : undefined;
  if (hasDecisions && !expectedFingerprint) {
    throw new Error(
      `Dashboard migration resolutions contain decisions for brand ${brand.name}, but captureFingerprints.${brand.name} is missing. Run the migration preflight and add that brand's inputFingerprint before upgrading.`
    );
  }
  if (hasDecisions && expectedFingerprint !== conversion.inputFingerprint) {
    throw new Error(
      `Dashboard migration resolutions for brand ${brand.name} were prepared for input ${expectedFingerprint}, but the deployed configuration is ${conversion.inputFingerprint}. Do not reuse those decisions; re-run preflight, review the new findings and update captureFingerprints.${brand.name}.`
    );
  }

  const unresolved = resolutionFindings.filter(
    (f: LegacyMigrationFinding) =>
      !accepted.has(f.id) && (!f.target || !replacementTargets.has(targetKey(f.target)))
  );
  if (unresolved.length) {
    return { blocked: `${brand.name}: ${unresolved.map((f) => `${f.id} (${f.message})`).join('; ')}` };
  }
  const data = conversion.data;
  // Operator-reviewed replacement settings for unavoidable differences.
  for (const replacement of replacements) {
    const target = parseDashboardTarget(replacement.target)!;
    const errors = validateDashboardSettings(replacement.settings, { target, queryFilterKeys: [] })
      .filter(finding => finding.severity === 'error');
    if (errors.length) {
      throw new Error(`Dashboard migration replacement for ${brand.name} / ${targetLabel(target)} is invalid: ${errors.map(error => `${error.path}: ${error.message}`).join('; ')}`);
    }
    setTargetSettings(data, target, normaliseDashboardSettings(replacement.settings));
  }
  return { data, migration: {
      name: DASHBOARD_CONFIGURATION_MIGRATION_NAME,
      inputFingerprint: conversion.inputFingerprint,
      acceptedFindingIds: conversion.findings.filter(f => accepted.has(f.id)).map(f => f.id),
      replacementResolvedFindingIds: resolutionFindings
        .filter(f => f.target && replacementTargets.has(targetKey(f.target)))
        .map(f => f.id),
      findings: conversion.findings,
    },
  };
}
