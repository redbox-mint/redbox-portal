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

import { Observable } from 'rxjs/Rx';
import {BrandingModel, Services as services}   from '@researchdatabox/redbox-core-types';
import {Sails, Model} from "sails";
import { default as UrlPattern } from 'url-pattern';

declare var sails: Sails;
declare var PathRule: Model;
declare var RolesService, BrandingService;
declare var _this;
declare var _;

/**
 * Sails' router (@sailshq/router / path-to-regexp) matches named route parameters
 * using `[^/]+` (any non-slash characters). `url-pattern` defaults to
 * `a-zA-Z0-9-_~ %`, which does not match valid route segments containing `.`,
 * `+`, `@`, `;`, Unicode, etc., causing path-rule lookups to return `null` for
 * otherwise valid routes. Align `url-pattern` with Sails' segment semantics.
 */
const ROUTING_URL_PATTERN_OPTIONS = {
  segmentValueCharset: '^/',
  segmentNameCharset: 'a-zA-Z0-9_'
};

const PLAIN_STATIC_SEGMENT_PATTERN = /^[^:*()]+$/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 1 && value.charCodeAt(end - 1) === 47) {
    end--;
  }
  return end === value.length ? value : value.slice(0, end);
}

function normalizePathRuleRequestPath(path: any): string | null {
  if (typeof path !== 'string') {
    return null;
  }
  const withoutQuery = path.split('?')[0];
  if (!withoutQuery || !withoutQuery.startsWith('/') || hasControlChar(withoutQuery)) {
    return null;
  }
  return stripTrailingSlashes(withoutQuery).toLowerCase();
}

function canonicalizeStoredPathRule(rulePath: string, brandName?: string): string {
  const normalized = stripTrailingSlashes(rulePath).toLowerCase();
  const segments = normalized.split('/');
  if (segments.length >= 3) {
    const first = segments[1];
    const second = segments[2];
    const normalizedBrand = typeof brandName === 'string' && brandName.trim() ? brandName.trim().toLowerCase() : null;
    const isBrandScoped = first === ':branding' || (normalizedBrand != null && first === normalizedBrand);
    if (isBrandScoped && second && second !== ':portal' && PLAIN_STATIC_SEGMENT_PATTERN.test(second)) {
      segments[2] = ':portal';
      return segments.join('/');
    }
  }
  return normalized;
}

export module Services {

  /**
   * Enforces authorization rules on paths...
   *
   * Author: <a href='https://github.com/shilob' target='_blank'>Shilo Banihit</a>
   *
   */
  export class PathRules extends services.Core.Service {

    protected _exportedMethods: any = [
      'bootstrap',
      'getRulesFromPath',
      'normalizeRequestPath',
      'canRead',
      'canWrite'
    ]
    // compromising, will cache for speed...
    protected pathRules;
    protected rulePatterns;

    public bootstrap = (defUser, defRoles) => {
      sails.log.verbose("Bootstrapping path rules....");
      var defBrand:BrandingModel = BrandingService.getDefault();
      return this.loadRules()
        .flatMap(rules => {
          if (!rules || rules.length == 0) {
            sails.log.verbose("Rules, don't exist, seeding...");
            var seedRules = sails.config.auth.rules;
            _.forEach(seedRules, (rule) => {
              var role = RolesService.getRoleWithName(defRoles, rule.role);
              rule.role = role.id;
              rule.branding = defBrand.id;
            });
            return Observable.from(seedRules)
                           .flatMap(rule => {
                             return super.getObservable(PathRule.create(rule));
                           })
                           .last()
                           .flatMap(rule => {
                             return this.loadRules();
                           })
                           .flatMap(rules => {
                             return Observable.of(rules);
                           });
          } else {
              sails.log.verbose("Rules exists.");
              return Observable.of(rules);
          }
        });
    }

    /**
    * Loads and caches rules...
    */
    public loadRules = () => {
      return super.getObservable(PathRule.find({}).populate('role').populate('branding'))
                  .flatMap(rules => {
                    this.pathRules = rules;
                    this.rulePatterns = [];
                    _.forEach(rules, (rule) => {
                      const canonicalRulePath = canonicalizeStoredPathRule(rule.path || '', rule.branding && rule.branding.name);
                      this.rulePatterns.push({
                        pattern: new UrlPattern(canonicalRulePath, ROUTING_URL_PATTERN_OPTIONS),
                        rule: rule
                      });
                    });
                    return Observable.of(this.pathRules);
                  });
    }
    /**
    * Validate and normalize a request path before rule evaluation.
    */
    public normalizeRequestPath = (path) => {
      return normalizePathRuleRequestPath(path);
    }
    /**
    * Check path using cached rules...
    @return PathRule[]
    */
    public getRulesFromPath = (path, brand) => {
      if (!brand || brand.id == null) {
        return null;
      }
      const normalizedPath = normalizePathRuleRequestPath(path);
      if (normalizedPath == null) {
        return null;
      }
      const brandId = String(brand.id);
      var matchedRulePatterns = _.filter(this.rulePatterns, (rulePattern) => {
        var pattern = rulePattern.pattern;
        var ruleBrandId = rulePattern.rule && rulePattern.rule.branding ? rulePattern.rule.branding.id : null;
        // matching by path and brand, meaning only brand-specific rules apply
        return ruleBrandId != null && String(ruleBrandId) === brandId && pattern.match(normalizedPath) != null;
      });
      if (matchedRulePatterns && matchedRulePatterns.length > 0) {
        return _.map(matchedRulePatterns, 'rule');
      } else {
        return null;
      }
    }

    public canRead = (rules, roles, brandName) => {
      var matchRule = _.filter(rules, (rule) => {
        // user must have this role, and at least can_read
        var userRole = _.find(roles, (role) => {
          // match by id and branding
          return role.id == rule.role.id && rule.branding.name == brandName;
        });
        return userRole != undefined && (rule.can_read == true || rule.can_update == true);
      });
      return matchRule.length > 0;
    }

    public canWrite = (rules, roles, brandName) => {
      return _.filter(rules, (rule) => {
        var userRole = _.find(roles, (role) => {
          // match by id and branding
          return role.id == rule.role.id && rule.branding.name == brandName;
        });
        return userRole != undefined && (rule.can_update == true);
      }).length > 0;
    }

  }
}

module.exports = new Services.PathRules().exports();
