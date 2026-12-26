// Copyright (c) 2017 Queensland Cyber Infrastructure Foundation (http://www.qcif.edu.au/)
//
// GNU GENERAL PUBLIC LICENSE
//    Version 2, June 1991
//
// This program is free software; you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation; either version 2 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License along
// with this program; if not, write to the Free Software Foundation, Inc.,
// 51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA.

import { Observable, from, of, firstValueFrom } from 'rxjs';
import { mergeMap as flatMap, last } from 'rxjs/operators';
import { Services as services } from '../CoreService';
import { BrandingModel } from '../model/storage/BrandingModel';
import { RoleModel } from '../model/storage/RoleModel';
import { auth as coreAuth } from '../config/auth.config';
import { checkAuthDecision } from '../policies/checkAuth';
import { probes, runtimePatterns } from './pathRuleProbes';
import { default as UrlPattern } from 'url-pattern';


// Case-sensitive v4.6.1 auth.rules coverage, before brand customisation.
const legacyPaths = [
  '/:branding/:portal/workspaces(/*)',
  '/:branding/:portal/record/delete(/*)',
  '/:branding/:portal/record/destroy(/*)',
  '/:branding/:portal/listDeletedRecords(/*)',
  '/:branding/:portal/admin',
  '/:branding/:portal/admin/reports',
  '/:branding/:portal/admin/getReport',
  '/:branding/:portal/admin/getReportResults',
  '/:branding/:portal/admin/downloadReportCSV',
  '/:branding/:portal/admin/report(/*)',
  '/:branding/:portal/admin/export',
  '/:branding/:portal/admin(/*)',
  '/:branding/:portal/record(/*)',
  '/:branding/:portal/recordmeta(/*)',
  '/:branding/:portal/vocab(/*)',
  '/:branding/:portal/external(/*)',
  '/:branding/:portal/collection(/*)',
  '/:branding/:portal/mint(/*)',
  '/:branding/:portal/user/find(/*)',
  '/:branding/:portal/user/profile',
  '/:branding/:portal/dashboard(/*)',
  '/:branding/:portal/researcher/home',
  '/:branding/:portal/export(/*)',
  '/:branding/:portal/appconfig(/*)',
  '/:branding/:portal/asynch(/*)',
  '/:branding/:portal/api(/*)',
  '/:branding/:portal/home',
].map(path => new UrlPattern(path));

// Freeze the core boundary before hook configuration is merged.
const corePaths = new Set(coreAuth.rules.map(rule => normalizeRulePath(rule.path)));
export const newlyProtectedPaths = [...new Set(coreAuth.rules.map(rule => rule.path))].filter(path => {
  const sample = path.replace('(/*)', '').replace(/:\w+/g, 'probe');
  return !legacyPaths.some(pattern => pattern.match(sample));
});

/** Only seed previously uncovered paths. Include narrower customer rules in the overlap check. */
export function uncoveredCorePaths(stored: string[], brandName?: string): Set<string> {
  const paths = [...new Set(stored.map(normalizeRulePath))];
  const existing = paths.map(path => new UrlPattern(path));
  const candidates = newlyProtectedPaths.map(path => ({ path, pattern: new UrlPattern(normalizeRulePath(path)) }));
  const uncovered = new Set(newlyProtectedPaths);
  const partitions = [...paths, ...newlyProtectedPaths.map(normalizeRulePath)].map(runtimePatterns);
  if (partitions.some(parts => !parts.length)) return new Set();
  const patterns = partitions.flat();
  for (const sample of probes(patterns, brandName)) {
    if (!existing.some(pattern => pattern.match(sample))) continue;
    for (const candidate of candidates) if (candidate.pattern.match(sample)) uncovered.delete(candidate.path);
  }
  return uncovered;
}

type PathRuleModel = {
  path?: string;
  role: { id: string };
  branding: { id?: string; name: string };
  can_read?: boolean;
  can_update?: boolean;
  custom?: unknown;
};

type PathRulePattern = {
  pattern: UrlPattern;
  rule: PathRuleModel;
};

type RoleLike = {
  id: string;
  name?: string;
  branding?: { name: string };
};

/** Sails matches paths case-insensitively and permits a trailing slash. */
export function normalizeRulePath(path: string): string {
  return (path.length > 1 ? path.replace(/\/$/, '') : path).toLowerCase();
}

export namespace Services {

  /**
   * Enforces authorization rules on paths...
   *
   * Author: <a href='https://github.com/shilob' target='_blank'>Shilo Banihit</a>
   *
   */
  export class PathRules extends services.Core.Service {

    protected override _exportedMethods: string[] = [
      'bootstrap',
      'getRulesFromPath',
      'canRead',
      'verifyUpgradeAccess',
      'canWrite'
    ]
    // compromising, will cache for speed...
    protected pathRules: PathRuleModel[] = [];
    protected rulePatterns: PathRulePattern[] = [];

    public bootstrap = (_defUser: unknown, defRoles: RoleLike[]) => {
      sails.log.verbose("Bootstrapping path rules....");
      const defBrand:BrandingModel = BrandingService.getDefault();
      return this.loadRules()
        .pipe(flatMap(rules => {
          if (!rules || rules.length == 0) {
            sails.log.verbose("Rules, don't exist, seeding...");
            const seedRules = _.cloneDeep(sails.config.auth.rules) as Array<{ role: string; branding?: string; path: string; can_read?: boolean; can_update?: boolean }>;
            _.forEach(seedRules, (rule) => {
              const role = RolesService.getRoleWithName(defRoles as unknown as RoleModel[], rule.role);
              rule.role = role?.id ?? '';
              rule.branding = defBrand.id;
            });
            return from(seedRules)
                           .pipe(flatMap((rule) => {
                             return super.getObservable<PathRuleModel>(PathRule.create(rule as unknown as PathRuleModel));
                           })
                           ,last()
                           ,flatMap(() => {
                             return this.loadRules();
                           })
                           ,flatMap((rules: PathRuleModel[]) => {
                             return of(rules);
                           }));
          } else {
              sails.log.verbose("Rules exists.");
              if (sails.config.appmode?.portalUpgrade) {
                return from((async () => {
                  let current = rules;
                  for (const name of BrandingService.getAvailable()) {
                    const brand = BrandingService.getBrand(name);
                    current = await firstValueFrom(this.repairLibrarianMetadataDefault(current, brand.roles, brand));
                  }
                  return current;
                })());
              }
              return this.repairLibrarianMetadataDefault(rules, defRoles, defBrand);
          }
        }));
    }

    /** Repair the legacy default once; leave customized authorization untouched. */
    private repairLibrarianMetadataDefault(rules: PathRuleModel[], roles: RoleLike[], brand: BrandingModel): Observable<PathRuleModel[]> {
      const metadataPath = '/:branding/:portal/recordmeta(/*)';
      const recordPath = '/:branding/:portal/record(/*)';
      const librarian = roles.find(role => role.name === 'Librarians');
      const researcher = roles.find(role => role.name === 'Researcher');
      if (!librarian || !researcher) return of(rules);
      const configured = (sails.config.auth.rules ?? []) as Array<{ path: string; role: string; can_read?: boolean; can_update?: boolean; custom?: unknown }>;
      const isLibrarian = (role: string) => role === 'Librarians' || role === librarian.id;
      const isResearcher = (role: string) => role === 'Researcher' || role === researcher.id;
      const configuredMetadata = configured.filter(rule => rule.path.toLowerCase().includes('recordmeta'));
      const configuredRecord = configured.filter(rule => rule.path === recordPath && isLibrarian(rule.role));
      // A disabled/removed grant or additional metadata restriction is an
      // operator policy choice, not a missing default to backfill.
      if (configuredMetadata.length !== 2 || !configuredMetadata.every(rule =>
        rule.path === metadataPath && rule.can_update === true && !rule.custom) ||
        configuredMetadata.filter(rule => isLibrarian(rule.role)).length !== 1 ||
        configuredMetadata.filter(rule => isResearcher(rule.role)).length !== 1 ||
        configuredRecord.length !== 1 || configuredRecord[0].can_update !== true || configuredRecord[0].custom ||
        configured.some(rule => isLibrarian(rule.role) && rule.can_read !== true && rule.can_update !== true)) return of(rules);
      const branded = rules.filter(rule => rule.branding?.id === brand.id);
      const metadata = branded.filter(rule => rule.path?.toLowerCase().includes('recordmeta'));
      const recordGrants = branded.filter(rule => rule.path === recordPath && rule.role?.id === librarian.id);
      if (metadata.length !== 1 || metadata[0].path !== metadataPath || metadata[0].role?.id !== researcher.id ||
        metadata[0].can_update !== true || metadata[0].custom || recordGrants.length !== 1 ||
        recordGrants[0].can_update !== true || recordGrants[0].custom ||
        branded.some(rule => rule.role?.id === librarian.id && rule.can_read !== true && rule.can_update !== true)) return of(rules);
      return super.getObservable(PathRule.create({ path: metadataPath, role: librarian.id, branding: brand.id,
        can_update: true } as unknown as PathRuleModel)).pipe(flatMap(() => this.loadRules()));
    }

    /**
    * Loads and caches rules...
    */
    public loadRules = (): Observable<PathRuleModel[]> => {
      return super.getObservable<PathRuleModel[]>(PathRule.find({}).populate('role').populate('branding'))
                  .pipe(flatMap((rules: PathRuleModel[]) => {
                    this.pathRules = rules;
                    this.rulePatterns = [];
                    _.forEach(rules, (rule: PathRuleModel) => {
                      this.rulePatterns.push({pattern: new UrlPattern(normalizeRulePath(rule.path ?? '')), rule: rule});
                    });
                    return of(this.pathRules);
                  }));
    }
    /**
    * Check path using cached rules...
    @return PathRule[]
    */
    public getRulesFromPath = (path: string, brand: BrandingModel): PathRuleModel[] | null => {
      const normalizedPath = normalizeRulePath(path);
      const matchedRulePatterns =  _.filter(this.rulePatterns, (rulePattern: PathRulePattern) => {
        const pattern = rulePattern.pattern;
        // matching by path and brand, meaning only brand-specific rules apply
        return pattern.match(normalizedPath) && rulePattern.rule.branding.id  == brand.id;
      });
      if (matchedRulePatterns && matchedRulePatterns.length > 0) {
        return _.map(matchedRulePatterns, 'rule');
      } else {
        return null;
      }
    }

    /** Use the same matcher and grant logic as checkAuth, rejecting gaps in protected coverage. */
    public verifyUpgradeAccess(brand: BrandingModel): void {
      const fresh = new PathRules();
      const newlyProtected = newlyProtectedPaths.map(path => new UrlPattern(normalizeRulePath(path)));
      const hooks: UrlPattern[] = [];
      const unresolved: UrlPattern[] = [];
      const patterns = this.pathRules.filter(rule => rule.branding.id === brand.id)
        .flatMap(rule => runtimePatterns(normalizeRulePath(rule.path ?? '')));
      for (const rule of sails.config.auth.rules) {
        const path = normalizeRulePath(rule.path);
        const pattern = new UrlPattern(path);
        if (!corePaths.has(path)) hooks.push(pattern);
        // Include unresolved routes in the partition so a narrower hook rule
        // inside a protected wildcard cannot escape the mandatory checks.
        patterns.push(...runtimePatterns(path));
        const roles = brand.roles.filter(role => role.name === rule.role);
        if (roles.length !== 1) {
          unresolved.push(pattern);
          continue;
        }
        fresh.rulePatterns.push({ pattern, rule: { ...rule, branding: brand, role: roles[0] } });
      }
      for (const path of newlyProtectedPaths) {
        if (!sails.config.auth.rules.some(rule => normalizeRulePath(rule.path) === normalizeRulePath(path)))
          throw Error('Missing newly protected core path in effective portal configuration.');
      }
      const guest = RolesService.getDefUnathenticatedRole(brand);
      const freshGuest = brand.roles.find(role => role.name ===
        (sails.config.brandingConfigurationDefaults?.auth?.defaultRole ?? 'Guest'));
      if (!freshGuest || !guest || !fresh.rulePatterns.length) throw Error('Cannot verify anonymous portal access.');
      let differences = 0;
      let retained = 0;
      let hookDifferences = 0;
      for (const path of probes(patterns, brand.name)) {
        const expected = fresh.getRulesFromPath(path, brand);
        const actual = this.getRulesFromPath(path, brand);
        const required = newlyProtected.some(pattern => pattern.match(path));
        if (required && unresolved.some(pattern => pattern.match(path)))
          throw Error('Cannot resolve a unique brand role for a newly protected portal path.');
        if (!required && !expected && !actual) continue;
        if (actual?.some(rule => !rule.role?.id)) {
          if (required) throw Error('Unresolved stored role on a newly protected portal path.');
          retained++;
          continue;
        }
        for (const actor of [undefined, ...brand.roles]) {
          const allowed = checkAuthDecision(this, actual, [actor ?? guest], brand.name);
          const intended = checkAuthDecision(fresh, expected, [actor ?? freshGuest], brand.name);
          if (allowed !== intended || !expected || !actual ||
              this.canWrite(actual, [actor ?? guest], brand.name) !== fresh.canWrite(expected, [actor ?? freshGuest], brand.name)) {
            if (required) differences++;
            else if (hooks.some(pattern => pattern.match(path))) hookDifferences++;
            else retained++;
          }
        }
      }
      if (unresolved.length) sails.log.warn('Legacy or hook path roles require manual review: ' + unresolved.length);
      if (hookDifferences) sails.log.warn('Retained hook path differences for review: ' + hookDifferences);
      if (retained) sails.log.warn('Retained legacy portal access differences for review: ' + retained);
      if (differences) throw Error('Portal upgrade blocked by access mismatches: ' + differences);
    }

    public canRead = (rules: PathRuleModel[], roles: RoleLike[], brandName: string): boolean => {
      const matchRule = _.filter(rules, (rule: PathRuleModel) => {
        // user must have this role, and at least can_read
        const userRole = _.find(roles, (role: RoleLike) => {
          // match by id and branding
          return role.id == rule.role.id && rule.branding.name == brandName;
        });
        return userRole != undefined && (rule.can_read == true || rule.can_update == true);
      });
      return matchRule.length > 0;
    }

    public canWrite = (rules: PathRuleModel[], roles: RoleLike[], brandName: string): boolean => {
      return _.filter(rules, (rule: PathRuleModel) => {
        const userRole = _.find(roles, (role: RoleLike) => {
          // match by id and branding
          return role.id == rule.role.id && rule.branding.name == brandName;
        });
        return userRole != undefined && (rule.can_update == true);
      }).length > 0;
    }

  }
}

declare global {
  let PathRulesService: Services.PathRules;
}
