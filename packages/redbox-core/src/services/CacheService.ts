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

import type { ILogger } from '@researchdatabox/sails-ng-common';
import type { CustomCacheConfig } from '../config/custom_cache.config';
import * as _ from 'lodash';
import { defer, Observable, of } from 'rxjs';
import type { CacheEntryRepository } from '../persistence/cache/CacheEntryRepository';
import { getCacheEntryRepository } from '../persistence/cache/runtime';
import { assertCacheEntryWrite } from '../persistence/cache/validation';
import { cacheOperationFailureForLog } from '../persistence/cache/errors';
import { mergeMap as flatMap } from 'rxjs/operators';
import { Services as services } from '../CoreService';
import { default as NodeCache } from 'node-cache';
import { DateTime } from 'luxon';
import { readdir, access } from 'node:fs/promises';

interface CacheInput {
  config: { custom_cache: CustomCacheConfig; appPath: string };
  log: ILogger;
  entries(): CacheEntryRepository;
}

export namespace Services {
  /**
   * Cache related functions...
   *
   * Author: <a href='https://github.com/shilob' target='_blank'>Shilo Banihit</a>
   *
   */
  export class Cache extends services.Core.Service {
    private readonly input;

    constructor(input: CacheInput | (() => CacheEntryRepository) = () => getCacheEntryRepository()) {
      super(typeof input === 'function' ? undefined : input.log);
      // Host services can be constructed before Sails is available.
      this.input = typeof input === 'function' ? {
        entries: input,
        get config() { return sails.config; },
        get log() { return sails.log; },
      } : input;
    }

    protected override _exportedMethods: string[] = [
      'bootstrap',
      'get',
      'set',
      'getNgAppFileHash',
      'getAdminInitialStylesheet'
    ];

    protected cache!: NodeCache;
    protected ngFileAppHash: Record<string, string> = {};
    private adminInitialStylesheet = '';

    public async bootstrap() {
      const cacheOpts = {
        stdTTL: this.input.config.custom_cache.cacheExpiry,
        checkperiod: this.input.config.custom_cache.checkPeriod ? this.input.config.custom_cache.checkPeriod : 600,
      };
      this.input.log.verbose(`Using node cache options: `);
      this.input.log.verbose(cacheOpts);
      this.cache = new NodeCache(cacheOpts);
      await this.buildNgAppFileHash();
      // Webpack cleans this directory on each build. Resolve once, never on a page request.
      try {
        const styles = await readdir(`${this.input.config.appPath}/.tmp/public/default/default/styles`);
        this.adminInitialStylesheet = styles.find(file => /^admin-initial\.[a-f0-9]{12}\.min\.css$/.test(file)) || '';
      } catch (_error) {
        this.input.log.verbose('Admin initial stylesheet unavailable; using complete portal styles');
      }
    }

    public get(name: string): Observable<unknown | null> {
      const cacheGet = of(this.cache.get(name));
      return cacheGet.pipe(
        flatMap(data => {
          if (data) {
            return of(data);
          } else {
            this.input.log.verbose(`Getting DB cache entry for name: ${name}`);
            return defer(() => this.input.entries().findByName(name)).pipe(
              flatMap(dbData => {
                if (dbData) {
                  this.input.log.verbose(`Got DB cache entry`);
                  // check if entry is expired...
                  if (
                    Math.floor(DateTime.local().toSeconds()) - (dbData.ts_added ?? 0) >
                    this.input.config.custom_cache.cacheExpiry
                  ) {
                    this.input.log.verbose(`Cache entry for ${name} has expired while on the DB, returning null...`);
                    return of(null);
                  } else {
                    this.cache.set(name, dbData.data);
                    return of(dbData.data ?? null);
                  }
                }
                this.input.log.verbose(`No DB cache entry for: ${name}`);
                return of(null);
              })
            );
          }
        })
      );
    }

    public set(name: string, data: unknown, expiry = this.input.config.custom_cache.cacheExpiry): void {
      // update local cache then persist to DB...
      this.input.log.verbose(`Setting cache for entry: ${name}...`);
      this.cache.set(name, data, expiry);
      defer(() => this.input.entries().findByName(name))
        .pipe(
          flatMap(dbData => {
            const entry = {
              name,
              ...(data === undefined ? {} : { data }),
              ts_added: Math.floor(DateTime.local().toSeconds()),
            };
            // Validation stays in the asynchronous error path, after the local write.
            assertCacheEntryWrite(entry);
            if (dbData) {
              this.input.log.verbose(`Updating entry name: ${name}`);
              return defer(() => this.input.entries().updateByName(name, entry));
            } else {
              this.input.log.verbose(`Creating entry name: ${name}`);
              return defer(() => this.input.entries().create(entry));
            }
          }),
          flatMap(dbData => {
            return of(dbData);
          })
        )
        .subscribe(
          _data => {
            this.input.log.verbose(`Saved local and remote cache for entry:${name}`);
          },
          error => {
            this.input.log.error(`Error updating cache for entry ${name}:`);
            this.input.log.error(cacheOperationFailureForLog(error));
          }
        );
    }

    public async buildNgAppFileHash() {
      this.ngFileAppHash = {};
      const ngRootPath = `${this.input.config.appPath}/assets/angular/`;
      try {
        await access(ngRootPath);
      } catch (_error) {
        this.input.log.verbose(`Angular app asset directory not found: ${ngRootPath}`);
        this.input.log.verbose(JSON.stringify(this.ngFileAppHash));
        return;
      }
      const ngAppDirs = await readdir(ngRootPath);
      const targetFilesPrefix = ['runtime', 'polyfills', 'main', 'styles'];
      for (const appName of ngAppDirs) {
        let ngPath = `${this.input.config.appPath}/assets/angular/${appName}`;
        try {
          await access(`${ngPath}/browser`);
          ngPath = `${ngPath}/browser`;
        } catch (_error) {
          this.input.log.verbose(`Detected legacy angular app: ${ngPath}`);
          continue;
        }
        const ngFiles = await readdir(ngPath);
        for (const fileNamePrefix of targetFilesPrefix) {
          const fileName = _.find(ngFiles, (file: string) => {
            return _.startsWith(file, `${fileNamePrefix}.`) || _.startsWith(file, `${fileNamePrefix}-`);
          });
          const nameParts = _.split(fileName, '.');
          let appHash = '';
          //legacy angular app cache path
          if (nameParts && nameParts.length == 3) {
            appHash = nameParts[1];
          }
          //angular 18+ cache path
          if (nameParts && nameParts.length == 2 && nameParts[0].indexOf('-') > 0) {
            const hashParts = _.split(nameParts[0], '-');
            appHash = hashParts[1];
          }

          _.set(this.ngFileAppHash, `${appName}.${fileNamePrefix}`, appHash);
        }
      }
      this.input.log.verbose(JSON.stringify(this.ngFileAppHash));
    }

    public getAdminInitialStylesheet(): string {
      return this.adminInitialStylesheet;
    }

    public getNgAppFileHash(appName: string, fileNamePrefix: string, namePrefix: string = '', nameSuffix: string = '', insertEvenOnEmpty:boolean = false): string {
      let appHash = _.get(this.ngFileAppHash, `${appName}.${fileNamePrefix}`);
      if (!_.isEmpty(appHash) || insertEvenOnEmpty) {
        appHash = `${namePrefix}${appHash}${nameSuffix}`;
      }
      return appHash;
    }
  }
}

declare global {
  let CacheService: Services.Cache;
}
