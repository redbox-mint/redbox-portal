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

import { Services as services } from '../CoreService';
import { Contrast as ContrastDomain, type TextSize } from '../branding/Contrast';
export type { ContrastViolation } from '../branding/Contrast';

export namespace Services {
    export class Contrast extends services.Core.Service {

        protected override _exportedMethods: string[] = [
            'validate',
            'suggestCompliant',
            'calculateRatio',
            'getLuminance'
        ];

        private readonly domain = new ContrastDomain(this, color => this.hexToRgb(color));

        private hexToRgb(hex: string) { return ContrastDomain.hexToRgb(hex); }

        getLuminance(color: string): number { return this.domain.getLuminance(color); }
        calculateRatio(colorA: string, colorB: string): number { return this.domain.calculateRatio(colorA, colorB); }
        validate(variables: Record<string, string>) { return this.domain.validate(variables); }
        suggestCompliant(foreground: string, background: string, textSize: TextSize = 'normal') {
            return this.domain.suggestCompliant(foreground, background, textSize);
        }
    }
}

declare global {
    let ContrastService: Services.Contrast;
}
