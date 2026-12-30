import { golden } from './goldenContracts.js';
import yaml = require('js-yaml');
import additions from './fixtures/api-additions.json' with { type: 'json' };

// Reuse the multi-megabyte reference documents. Only the additional routes
// and fields are stored separately. Compare every byte, including formatting.
export function apiDocumentExpectations(profile: string, unrestricted = false) {
  const documents = new Map<string, Buffer>();
  return (target: string) => {
    const match = /^\/(default|other)\/rdmp\/(?:api-docs\.(json|yaml|apib)|admin\/api-docs\/openapi\.json)$/.exec(
      target
    );
    if (!match) return;
    const [, brand, format = 'json'] = match;
    const key = brand + '.' + format;
    const existing = documents.get(key);
    if (existing) return existing;
    const prefix = '/' + brand + '/rdmp';
    const blueprint = format === 'apib';
    const original = '/default/rdmp/api-docs.' + (blueprint ? 'apib' : 'json');
    const scenario =
      brand === 'other'
        ? 'tenant /other/rdmp/' + original
        : (blueprint ? 'renderApiB' : 'renderSwaggerJSON') + ' actor pilot-api-token' + original;
    const snapshot = golden('asset-' + profile, scenario) as { body: string };
    const source = Buffer.from(snapshot.body, 'base64').toString();
    let text: string;
    if (blueprint) {
      const forms = additions.forms
        .map(({ path, method, summary }) => {
          return method.toUpperCase() + ' ' + prefix + path + '\n+ Summary: ' + summary + '\n\n';
        })
        .join('');
      const marker = 'GET ' + prefix + '/api/i18n/entries';
      text = source
        .replace(marker, forms + marker)
        .replace(
          /\+ Description: Supply additional query parameters using the names configured in the named query queryParams\./,
          '+ Description: ' + additions.description
        );
      for (const operation of additions.operations) {
        const marker = operation.before.replace(' /', ' ' + prefix + '/') + '\n';
        const description = operation.description ? '+ Description: ' + operation.description + '\n' : '';
        text = text.replace(
          marker,
          operation.method.toUpperCase() +
            ' ' +
            prefix +
            operation.path +
            '\n+ Summary: ' +
            operation.summary +
            '\n' +
            description +
            '\n' +
            marker
        );
      }
    } else {
      const document = JSON.parse(source);
      const paths = document.paths;
      const runs = prefix + '/api/harvest-runs';
      const detail = paths[runs + '/{id}'].get.responses[200].content['application/json'].schema;
      const events = paths[runs + '/{id}/events'].get;
      const chunkPage = structuredClone(events.responses[200].content['application/json'].schema);
      chunkPage.properties.records.items = structuredClone(detail.properties.chunks.items);
      const cancel = {
        anyOf: [
          additions.cancelledJob,
          {
            type: 'object',
            properties: {
              data: structuredClone(additions.cancelledJob),
              meta: { type: 'object', properties: {}, additionalProperties: { nullable: true } },
            },
            required: ['data', 'meta'],
          },
        ],
      };
      const schemas = new Map<string, unknown>([
        ['/api/harvest-runs/summary', additions.statistics],
        ['/api/harvest-runs/{id}/chunks', chunkPage],
        ['/export/jobs/{id}/cancel', cancel],
      ]);
      const tracked =
        paths[prefix + '/api/records/harvest/{recordType}'].post.responses[200].content['application/json'].schema;
      for (const run of [
        tracked.anyOf[1].properties.run,
        paths[runs].get.responses[200].content['application/json'].schema.properties.records.items,
        detail.properties.run,
      ]) {
        const { id, ...rest } = run.properties;
        run.properties = { id, historyRetention: structuredClone(additions.historyRetention), ...rest };
      }
      const { run, chunks, events: records, aggregateCounts } = detail.properties;
      detail.properties = {
        run,
        chunks,
        chunksTotal: { type: 'integer', minimum: 0 },
        events: records,
        eventsTotal: { type: 'integer', minimum: 0 },
        aggregateCounts,
      };
      detail.required = Object.keys(detail.properties);
      events.parameters.splice(1, 0, {
        name: 'chunkId',
        in: 'query',
        required: false,
        schema: { type: 'string', description: 'Chunk identifier filter' },
      });
      document.paths = {};
      for (const [path, operations] of Object.entries(paths)) {
        for (const operation of additions.operations) {
          if (path !== prefix + operation.before.split(' ')[1]) continue;
          const responses = Object.fromEntries(
            Object.entries(operation.responses).map(([code, description]) => [
              code,
              {
                description,
                content:
                  code === '200'
                    ? { 'application/json': { schema: schemas.get(operation.path) } }
                    : structuredClone(events.responses[400].content),
              },
            ])
          );
          document.paths[prefix + operation.path] = {
            [operation.method]: {
              tags: operation.tags,
              summary: operation.summary,
              ...(operation.description ? { description: operation.description } : {}),
              security: [{ bearerAuth: [] }],
              parameters: operation.parameters,
              responses,
              'x-redbox-roles': ['Admin'],
            },
          };
        }
        if (path === prefix + '/api/i18n/entries') {
          for (const { path: form, method, summary, requestBody } of additions.forms) {
            document.paths[prefix + form] = {
              [method]: {
                tags: ['FormConfig'],
                summary,
                security: [{ bearerAuth: [] }],
                parameters: form.includes('{name}') ? structuredClone(additions.parameters) : [],
                ...(requestBody ? { requestBody } : {}),
                responses: {
                  200: {
                    description: summary,
                    content: { 'application/json': { schema: { type: 'object', description: summary } } },
                  },
                  ...structuredClone(additions.errors),
                },
                'x-redbox-roles': ['Admin'],
              },
            };
          }
        }
        document.paths[path] = operations;
      }
      Object.assign(paths[prefix + '/api/records/audit/{oid}'].get.responses, additions.audit);
      const query = paths[prefix + '/api/report/namedQuery'].get;
      query.description = additions.description;
      query.parameters.push(additions.additional);
      if (unrestricted) {
        // Cancellation requires Admin even with an unrestricted path policy.
        for (const [path, operations] of Object.entries(document.paths)) {
          if (path === prefix + '/export/jobs/{id}/cancel') continue;
          for (const operation of Object.values(operations as Record<string, Record<string, unknown>>))
            delete operation['x-redbox-roles'];
        }
      }
      text = format === 'json' ? JSON.stringify(document, null, 2) : yaml.dump(document, { lineWidth: -1 });
    }
    const result = Buffer.from(text);
    documents.set(key, result);
    return result;
  };
}
