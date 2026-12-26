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

import { Script } from 'node:vm';
import { extend, get, isEmpty, merge } from 'lodash';
import { DateTime } from 'luxon';
import type { Document } from 'mongodb';

// Extracted verbatim apart from TypeScript erasure (ES2022) from v4.6.1,
// 575b56ce3faeb1ec8c7c67b6173a712ec36b4b95. ReportsService.ts:304-376,
// portal-ng-common/src/lib/{lodash-template-utility.service.ts:116-129,
// record-table.component.ts:89-116}. Only these fixed methods enter the VM.
const renderer = new Script(
  `
class Reports {
    getDataRows(report, data, optTemplateData) {
        let dataRows = [];
        for (let row of data) {
            dataRows.push(this.getDataRow(row, report.columns, optTemplateData));
        }
        return dataRows;
    }
    getDataRow(row, columns, optTemplateData) {
        let dataRow = [];
        for (let column of columns) {
            dataRow.push(this.getColValue(row, column, optTemplateData));
        }
        return dataRow;
    }
    getColValue(row, col, optTemplateData) {
        if (col.multivalue) {
            let retVal = [];
            for (let val of _.get(row, col.property)) {
                retVal.push(this.getEntryValue(row, col, val, optTemplateData));
            }
            return retVal.join('');
        }
        else {
            return this.getEntryValue(row, col, _.get(row, col.property), optTemplateData);
        }
    }
    getEntryValue(row, col, val = undefined, optTemplateData = {}) {
        let retVal = '';
        let template = this.getExportTemplate(col);
        if (template != null) {
            const data = _.merge({}, row, {
                recordTableMeta: {
                    col: col,
                    val: val
                },
                optTemplateData: optTemplateData
            });
            retVal = this.runTemplate(data, { template: template });
        }
        else {
            retVal = _.get(row, col.property, val);
        }
        return retVal;
    }
    getExportTemplate(col) {
        if (!_.isEmpty(col.exportTemplate)) {
            return col.exportTemplate;
        }
        if (!_.isEmpty(col.template)) {
            return col.template;
        }
        return null;
    }
    runTemplate(data, config, additionalImports = {}, field = undefined) {
        let imports = _.extend({ data: data, config: config, DateTime: DateTime, field: field, util: this, _: _ }, this);
        imports = _.merge(imports, additionalImports);
        const templateData = { imports: imports };
        const template = _.template(config.template, templateData);
        const templateRes = template();
        if (config.json == true && !_.isEmpty(templateRes)) {
            return JSON.parse(templateRes);
        }
        return templateRes;
    }
}
class Utility {
    runTemplate(data, config, additionalImports = {}, field = undefined) {
        let imports = _extend({ data: data, config: config, DateTime: DateTime, numberFormat: this.numberFormat, field: field, util: this, _: this.lodashWrapper }, this);
        imports = _merge(imports, additionalImports);
        const templateData = { imports: imports };
        const template = _template(config.template, templateData);
        const templateRes = template();
        if (config.json == true && !_isEmpty(templateRes)) {
            return JSON.parse(templateRes);
        }
        return templateRes;
    }
}
class Table {
    getColValue(row, col) {
        if (col.multivalue) {
            let retVal = [];
            for (let val of _get(row, col.property)) {
                retVal.push(this.getEntryValue(row, col, val));
            }
            return retVal.join('');
        }
        else {
            return this.getEntryValue(row, col);
        }
    }
    getEntryValue(row, col, val = undefined) {
        let retVal = '';
        if (!_isEmpty(col.template)) {
            const data = _merge({}, row, {
                recordTableMeta: {
                    col: col,
                    val: val
                },
                optTemplateData: this.optTemplateData
            });
            retVal = this.lodashTemplateUtilityService.runTemplate(data, { template: col.template });
        }
        else {
            retVal = _get(row, col.property, val);
        }
        return retVal;
    }
}

const table = new Table();
table.lodashTemplateUtilityService = new Utility();
table.lodashTemplateUtilityService.lodashWrapper = _;
table.optTemplateData = options;
({
  csv: new Reports().getDataRows(report, [row], options)[0],
  display: report.columns.map(column => column.hide ? undefined : table.getColValue(row, column))
});
`,
  { filename: 'v4.6.1-report.js' }
);

export type Compiler = (source: string, display: boolean) => (options: { imports: { data: Document } }) => () => string;

export function runV4Report(report: Document, row: Document, options: Document, compile: Compiler) {
  const adapter = (display: boolean) => (text: string, settings: { imports: { data: Document } }) =>
    compile(text, display)(settings);
  const result = renderer.runInNewContext(
    {
      report: structuredClone(report),
      row: structuredClone(row),
      options: structuredClone(options),
      DateTime,
      _: { get, merge, extend, isEmpty, template: adapter(false) },
      _get: get,
      _merge: merge,
      _extend: extend,
      _isEmpty: isEmpty,
      _template: adapter(true),
    },
    { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } }
  );
  return structuredClone(result) as { csv: unknown[]; display: unknown[] };
}
