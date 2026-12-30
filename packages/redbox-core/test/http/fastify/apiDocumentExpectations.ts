import { golden } from './goldenContracts.js';
import yaml = require('js-yaml');
import additions from './fixtures/api-additions.json' with { type: 'json' };
import changes from './fixtures/api-contract-changes.json' with { type: 'json' };

type Operation = { summary: string; description?: string; [key: string]: unknown };
const added: Record<string, { controller: string; action: string; before?: string; admin?: boolean }> = changes.added;
const shared: Record<string, unknown> = changes.shared;

// Expand repeated schema fragments independently so YAML has no alias anchors.
function expand(_key: string, value: unknown): unknown {
  if (
    value &&
    typeof value === 'object' &&
    '$ref' in value &&
    typeof value.$ref === 'string' &&
    Object.hasOwn(shared, value.$ref)
  ) {
    return JSON.parse(JSON.stringify(shared[value.$ref]), expand);
  }
  return value;
}
const updates: Record<string, Operation> = JSON.parse(JSON.stringify(changes.operations), expand);

function operationOrder(previous: string[]) {
  const appConfig = '/api/appconfig/{appConfigId}';
  const order = previous.filter(id => id !== 'DELETE ' + appConfig);
  order.splice(order.indexOf('GET ' + appConfig), 0, 'DELETE ' + appConfig);
  const additions = Object.keys(added);
  return order.flatMap(id => [...additions.filter(key => added[key].before === id), id]);
}

function updatedBlueprint(text: string, prefix: string) {
  const [header, ...blocks] = text.split('\n\n');
  const original = new Map(blocks.map(block => [block.split('\n')[0].replace(' ' + prefix + '/', ' /'), block]));
  const operations = operationOrder([...original.keys()]).map(id => {
    const update = updates[id];
    const block = original.get(id);
    if (!update) return block;
    const lines = [id.replace(' /', ' ' + prefix + '/'), '+ Summary: ' + update.summary];
    if (update.description) lines.push('+ Description: ' + update.description);
    if (block) lines.push(...block.split('\n').filter(line => line.startsWith('+ File')));
    return lines.join('\n');
  });
  return [header, ...operations].join('\n\n');
}

function updatedPaths(paths: Record<string, Record<string, Operation>>, prefix: string, unrestricted: boolean) {
  const original = new Map<string, Operation>();
  for (const [path, methods] of Object.entries(paths)) {
    for (const [method, operation] of Object.entries(methods)) {
      original.set(method.toUpperCase() + ' ' + path.slice(prefix.length), operation);
    }
  }
  const result: Record<string, Record<string, Operation>> = {};
  for (const id of operationOrder([...original.keys()])) {
    const [method, path] = id.split(' ');
    const operation = updates[id] ? structuredClone(updates[id]) : original.get(id)!;
    // Some controller actions still require Admin with unrestricted path rules.
    if (unrestricted && !added[id]?.admin) delete operation['x-redbox-roles'];
    (result[prefix + path] ??= {})[method.toLowerCase()] = operation;
  }
  return result;
}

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
      text = updatedBlueprint(text, prefix);
    } else {
      const document = JSON.parse(source, (key, value) => {
        if (key === 'concurrency' && value?.properties?.formFingerprint && value.properties.revision) {
          const { mode, revision, expectedRevision, currentRevision, entityTag, formFingerprint, ...rest } =
            value.properties;
          value.properties = {
            mode,
            revision,
            savedRevision: structuredClone(revision),
            expectedRevision,
            currentRevision,
            entityTag,
            formFingerprint,
            formReloadRequired: { type: 'boolean', enum: [true] },
            ...rest,
          };
        }
        return value;
      });
      document.components.securitySchemes.sessionAuth = { type: 'apiKey', in: 'cookie', name: 'fm023.sid' };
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
      document.paths = updatedPaths(document.paths, prefix, unrestricted);
      text = format === 'json' ? JSON.stringify(document, null, 2) : yaml.dump(document, { lineWidth: -1 });
    }
    const result = Buffer.from(text);
    documents.set(key, result);
    return result;
  };
}
