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
import {
  clone,
  cloneDeep,
  forOwn,
  get,
  isEmpty,
  isObject,
  isUndefined,
  merge,
  set,
  toInteger,
  toNumber,
  template,
} from 'lodash';
import moment = require('moment');
import type { Collection, Document } from 'mongodb';
import { safeField } from './LegacyTemplate';
import { legacyModel } from './V4Waterline';

// v4.6.1 typescript/api/services/NamedQueryService.ts:101–321,372–end.
// Only TS erasure, a class wrapper and removal of module exports. The script
// never receives source code from a persisted definition.
const script = new Script(
  `class Service {
    async performNamedQuery(brandIdFieldPath, resultObjectMapping, collectionName, mongoQuery, queryParams, paramMap, brand, start, rows, user = undefined, sort = undefined) {
        const criteriaMeta = { enableExperimentalDeepTargets: true };
        this.setParamsInQuery(mongoQuery, queryParams, paramMap);
        let that = this;
        if (brandIdFieldPath != '') {
            mongoQuery[brandIdFieldPath] = brand.id;
        }
        sails.log.debug("Mongo query to be executed", mongoQuery);
        let totalItems = 0;
        if (collectionName == 'user') {
            totalItems = await User.count(mongoQuery).meta(criteriaMeta);
        }
        else {
            totalItems = await Record.count(mongoQuery).meta(criteriaMeta);
        }
        const criteria = {
            where: mongoQuery,
            skip: start,
            limit: rows
        };
        if (sort !== undefined && Array.isArray(sort) && (sort?.length ?? 0) > 0) {
            criteria['sort'] = sort;
        }
        sails.log.debug("Mongo query criteria", criteria);
        let results = [];
        if (totalItems > 0) {
            if (collectionName == 'user') {
                results = await User.find(criteria).meta(criteriaMeta);
            }
            else {
                results = await Record.find(criteria).meta(criteriaMeta);
            }
        }
        let responseRecords = [];
        for (let record of results) {
            if (collectionName == 'user') {
                let defaultMetadata = {};
                let variables = { record: record };
                if (!_.isEmpty(resultObjectMapping)) {
                    let resultMetadata = _.cloneDeep(resultObjectMapping);
                    _.forOwn(resultObjectMapping, function (value, key) {
                        _.set(resultMetadata, key, that.runTemplate(value, variables));
                    });
                    defaultMetadata = resultMetadata;
                }
                else {
                    defaultMetadata = {
                        type: that.runTemplate('record.type', variables),
                        name: that.runTemplate('record.name', variables),
                        email: that.runTemplate('record.email', variables),
                        username: that.runTemplate('record.username', variables),
                        lastLogin: that.runTemplate('record.lastLogin', variables)
                    };
                }
                let responseRecord = new NamedQueryResponseRecord({
                    oid: '',
                    title: '',
                    metadata: defaultMetadata,
                    lastSaveDate: record.updatedAt,
                    dateCreated: record.createdAt
                });
                responseRecords.push(responseRecord);
            }
            else {
                let defaultMetadata = {};
                let variables = { record: record };
                if (!_.isEmpty(resultObjectMapping)) {
                    let resultMetadata = _.cloneDeep(resultObjectMapping);
                    _.forOwn(resultObjectMapping, function (value, key) {
                        _.set(resultMetadata, key, that.runTemplate(value, variables));
                    });
                    defaultMetadata = resultMetadata;
                }
                else {
                    defaultMetadata = that.runTemplate('record.metadata', variables);
                }
                let responseRecord = new NamedQueryResponseRecord({
                    oid: record.redboxOid,
                    title: record.metadata.title,
                    metadata: defaultMetadata,
                    lastSaveDate: record.lastSaveDate,
                    dateCreated: record.dateCreated
                });
                responseRecords.push(responseRecord);
            }
        }
        let response = new ListAPIResponse();
        let startIndex = start;
        let noItems = rows;
        let pageNumber = Math.floor((startIndex / noItems) + 1);
        response.records = responseRecords;
        response.summary.start = start;
        response.summary.page = pageNumber;
        response.summary.numFound = totalItems;
        return response;
    }
    setParamsInQuery(mongoQuery, queryParams, paramMap) {
        for (let queryParamKey in queryParams) {
            let value = paramMap[queryParamKey];
            let queryParam = queryParams[queryParamKey];
            sails.log.debug(\`\${queryParamKey} has value \${value}\`);
            if (value == undefined && queryParam.required === true) {
                throw Error(\`\${queryParamKey} is a required parameter\`);
            }
            if (!_.isEmpty(queryParam.template)) {
                value = this.runTemplate(queryParam.template, { value: value, queryParams: queryParams, paramMap: paramMap });
            }
            if (queryParam.type == DataType.Number) {
                value = _.toNumber(value);
            }
            if (queryParam.type == DataType.String) {
                if (!_.isEmpty(queryParam.queryType)) {
                    let query = {};
                    if (value == undefined) {
                        if (queryParam.whenUndefined == NamedQueryWhenUndefinedOptions.defaultValue) {
                            value = queryParam.defaultValue;
                        }
                    }
                    if (value != undefined || (value == undefined && queryParam.whenUndefined != NamedQueryWhenUndefinedOptions.ignore)) {
                        query[queryParam.queryType] = value;
                        value = query;
                    }
                }
            }
            if (queryParam.type == DataType.Date) {
                if (!_.isEmpty(queryParam.queryType)) {
                    let query = {};
                    if (_.isUndefined(value)) {
                        if (queryParam.whenUndefined == NamedQueryWhenUndefinedOptions.defaultValue) {
                            value = queryParam.defaultValue;
                        }
                    }
                    if (queryParam.format == NamedQueryFormatOptions.days) {
                        let days = _.toInteger(value);
                        let nowDateAddOrSubtract = moment();
                        if (days > 0) {
                            nowDateAddOrSubtract = nowDateAddOrSubtract.add(days, 'days');
                        }
                        else if (days < 0) {
                            days = days * -1;
                            nowDateAddOrSubtract = nowDateAddOrSubtract.subtract(days, 'days');
                        }
                        value = nowDateAddOrSubtract.toISOString();
                    }
                    query[queryParam.queryType] = value;
                    value = query;
                }
            }
            if (value == undefined && queryParam.whenUndefined == NamedQueryWhenUndefinedOptions.ignore) {
                delete mongoQuery[queryParam.path];
            }
            else {
                let existingValue = _.get(mongoQuery, queryParam.path);
                if (existingValue != null && _.isObject(existingValue)) {
                    _.merge(value, existingValue);
                }
                _.set(mongoQuery, queryParam.path, value);
            }
        }
        return mongoQuery;
    }
    runTemplate(templateOrPath, variables) {
        if (templateOrPath && templateOrPath.indexOf('<%') != -1) {
            return _.template(templateOrPath)(variables);
        }
        return _.get(variables, templateOrPath);
    }
    async performNamedQueryFromConfig(config, paramMap, brand, start, rows, user) {
        sails.log.debug("performNamedQueryFromConfig with parameters", {
            config: config,
            paramMap: paramMap,
            brand: brand,
            start: start,
            rows: rows,
            user: user
        });
        const collectionName = _.get(config, 'collectionName', '') ?? '';
        const resultObjectMapping = _.get(config, 'resultObjectMapping', {}) ?? {};
        const brandIdFieldPath = _.get(config, 'brandIdFieldPath', '') ?? '';
        const mongoQuery = _.clone(_.get(config, 'mongoQuery', {}) ?? {});
        const queryParams = _.get(config, 'queryParams', {}) ?? {};
        const sort = _.get(config, 'sort', []) ?? [];
        return await this.performNamedQuery(brandIdFieldPath, resultObjectMapping, collectionName, mongoQuery, queryParams, paramMap, brand, start, rows, user, sort);
    }
}
var DataType;
(function (DataType) {
    DataType["Date"] = "date";
    DataType["Number"] = "number";
    DataType["String"] = "string";
})(DataType || (DataType = {}));
var NamedQueryWhenUndefinedOptions;
(function (NamedQueryWhenUndefinedOptions) {
    NamedQueryWhenUndefinedOptions["defaultValue"] = "defaultValue";
    NamedQueryWhenUndefinedOptions["ignore"] = "ignore";
})(NamedQueryWhenUndefinedOptions || (NamedQueryWhenUndefinedOptions = {}));
var NamedQueryFormatOptions;
(function (NamedQueryFormatOptions) {
    NamedQueryFormatOptions["days"] = "days";
    NamedQueryFormatOptions["ISODate"] = "ISODate";
})(NamedQueryFormatOptions || (NamedQueryFormatOptions = {}));
class QueryParameterDefinition {
    required;
    type;
    defaultValue;
    queryType;
    whenUndefined;
    format;
    path;
    template;
}
class NamedQueryConfig {
    name;
    branding;
    metadata;
    createdAt;
    updatedAt;
    key;
    queryParams;
    mongoQuery;
    collectionName;
    resultObjectMapping;
    brandIdFieldPath;
    sort;
    constructor(values) {
        this.name = values.name;
        this.branding = values.branding;
        this.metadata = values.metadata;
        this.createdAt = values.createdAt;
        this.updatedAt = values.updatedAt;
        this.key = values.key;
        this.queryParams = JSON.parse(values.queryParams);
        this.mongoQuery = JSON.parse(values.mongoQuery);
        this.collectionName = values.collectionName;
        this.resultObjectMapping = JSON.parse(values.resultObjectMapping);
        this.brandIdFieldPath = values.brandIdFieldPath;
        this.sort = (values.sort !== undefined && values.sort.length > 0) ? JSON.parse(values.sort) : [];
    }
}
class NamedQueryResponseRecord {
    oid;
    title;
    metadata;
    lastSaveDate;
    dateCreated;
    constructor(values) {
        this.oid = values.oid;
        this.title = values.title;
        this.metadata = values.metadata;
        this.lastSaveDate = values.lastSaveDate;
        this.dateCreated = values.dateCreated;
    }
}
({ service: new Service(), scriptConfig: values => new NamedQueryConfig(values) });
`
);

// Compile generated property lookups only. No evaluation, escaping directives,
// imports, arbitrary expressions or parameter templates from the database.
function lookup(input: string) {
  const code = input.replace(/<%=\s*(record(?:\.\w+)+)\s*%>/g, (_, path) => {
    if (!safeField(path)) throw Error();
    return '<%= ' + path + ' %>';
  });
  if (/<%|%>|\$\{/.test(code.replace(/<%= record(?:\.\w+)+ %>/g, ''))) throw Error();
  return template(code, { evaluate: null, escape: null, interpolate: /<%=([\s\S]+?)%>/g });
}

export async function legacyQuery(records: Collection, originals: Collection, query: Document) {
  const kind = query.collectionName;
  if (!['record', 'user'].includes(kind)) throw Error();
  const model = await legacyModel(kind, records, originals);
  const { service, scriptConfig } = script.runInNewContext(
    {
      [kind === 'user' ? 'User' : 'Record']: model,
      sails: { log: { debug() {} } },
      moment,
      ListAPIResponse: class {
        summary = {};
      },
      _: {
        clone,
        cloneDeep,
        forOwn,
        get,
        isEmpty,
        isObject,
        isUndefined,
        merge,
        set,
        toInteger,
        toNumber,
        template: lookup,
      },
    },
    { contextCodeGeneration: { strings: false, wasm: false }, timeout: 1000 }
  );
  const serialized = { ...query };
  for (const key of ['mongoQuery', 'queryParams', 'resultObjectMapping', 'sort']) {
    if (typeof query[key] !== 'string') serialized[key] = JSON.stringify(query[key]);
  }
  const config = scriptConfig(serialized);
  for (const [key, param] of Object.entries(config.queryParams as Document)) {
    if (
      !safeField(key) ||
      !safeField(param.path) ||
      param.template ||
      (param.queryType && !['contains', '>=', '<=', '>', '<', '!=', 'startsWith', 'endsWith'].includes(param.queryType))
    )
      throw Error();
  }
  for (const [key, value] of Object.entries(config.resultObjectMapping as Document)) {
    if (!safeField(key) || typeof value !== 'string' || (!value.includes('<%') && !safeField(value))) throw Error();
    if (value.includes('<%')) lookup(value);
  }
  return (params: Document, brand: Document, start: number, size: number, sort = config.sort, oid?: string) =>
    service.performNamedQueryFromConfig(
      { ...config, sort, mongoQuery: { ...config.mongoQuery, ...(oid ? { redboxOid: oid } : {}) } },
      params,
      brand,
      start,
      size
    );
}
