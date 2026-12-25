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

import { Cache as CacheDomain, type CacheInput } from '../Cache';
import type { CacheEntryRepository } from '../persistence/cache/CacheEntryRepository';
import { getCacheEntryRepository } from '../persistence/cache/runtime';
import { Services as services } from '../CoreService';
import type NodeCache from 'node-cache';
import type { Observable } from 'rxjs';

export namespace Services {
  /**
   * Cache related functions...
   *
   * Author: <a href='https://github.com/shilob' target='_blank'>Shilo Banihit</a>
   *
   */
  export class Cache extends services.Core.Service {
    private readonly input: CacheInput;
    private readonly domain: CacheDomain;

    constructor(input: CacheInput | (() => CacheEntryRepository) = () => getCacheEntryRepository()) {
      super(typeof input === 'function' ? undefined : input.log);
      // Host services can be constructed before Sails is available.
      this.input = typeof input === 'function' ? {
        entries: input,
        get config() { return sails.config; },
        get log() { return sails.log; },
      } : input;
      this.domain = new CacheDomain(this.input, this);
    }

    protected override _exportedMethods: string[] = [
      'bootstrap',
      'get',
      'set',
      'getNgAppFileHash',
      'getAdminInitialStylesheet'
    ];

    protected get cache(): NodeCache { return this.domain.cache; }
    protected set cache(value: NodeCache) { this.domain.cache = value; }
    protected get ngFileAppHash(): Record<string, string> { return this.domain.ngFileAppHash; }
    protected set ngFileAppHash(value: Record<string, string>) { this.domain.ngFileAppHash = value; }

    public bootstrap(): Promise<void> { return this.domain.bootstrap(); }
    public get(name: string): Observable<unknown | null> { return this.domain.get(name); }
    public set(name: string, data: unknown, expiry?: number): void { this.domain.set(name, data, expiry); }
    public buildNgAppFileHash(): Promise<void> { return this.domain.buildNgAppFileHash(); }
    public getAdminInitialStylesheet(): string { return this.domain.getAdminInitialStylesheet(); }
    public getNgAppFileHash(appName: string, fileNamePrefix: string, namePrefix = '', nameSuffix = '', insertEvenOnEmpty = false): string {
      return this.domain.getNgAppFileHash(appName, fileNamePrefix, namePrefix, nameSuffix, insertEvenOnEmpty);
    }
  }
}

declare global {
  let CacheService: Services.Cache;
}
