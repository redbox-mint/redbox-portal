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

import { Observable } from 'rxjs';
import { Services as services } from '../CoreService';

import { getProgressRepositories } from '../persistence/runtime';

import { Services as Progress } from '../progress/Asynchs';

export namespace Services {
  /**
   * Asynch related functions...
   *
   * Author: <a href='https://github.com/shilob' target='_blank'>Shilo Banihit</a>
   */
  export class Asynchs extends services.Core.Service {
    protected override _exportedMethods: string[] = ['start', 'update', 'finish', 'get'];

    private readonly progress = new Progress.Asynchs({
      startProgress: values => getProgressRepositories().progress.startProgress(values),
      reviseProgress: (criteria, values) => getProgressRepositories().progress.reviseProgress(criteria, values),
      listProgress: criteria => getProgressRepositories().progress.listProgress(criteria),
    });

    public start(progressObj: Record<string, unknown>): Observable<Record<string, unknown>> {
      return this.progress.start(progressObj);
    }

    public update(
      criteria: Record<string, unknown>,
      progressObj: Record<string, unknown>
    ): Observable<Record<string, unknown>[]> {
      return this.progress.update(criteria, progressObj);
    }

    public finish(
      progressId: string,
      progressObj: Record<string, unknown> | null = null
    ): Observable<Record<string, unknown>[]> {
      return this.progress.finish(progressId, progressObj);
    }

    public get(criteria: Record<string, unknown>): Observable<Record<string, unknown>[]> {
      return this.progress.get(criteria);
    }
  }
}

declare global {
  let AsynchsService: Services.Asynchs;
}
