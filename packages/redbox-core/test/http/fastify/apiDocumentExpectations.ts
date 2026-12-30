import { golden } from './goldenContracts.js';
import yaml = require('js-yaml');
import additions from './fixtures/api-additions.json' with { type: 'json' };

// Reuse the multi-megabyte reference documents. Only the additional routes
// and fields are stored separately. Compare every byte, including formatting.
export function apiDocumentExpectations(profile: string) {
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
    } else {
      const document = JSON.parse(source);
      const paths = document.paths;
      document.paths = {};
      for (const [path, operations] of Object.entries(paths)) {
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
      text = format === 'json' ? JSON.stringify(document, null, 2) : yaml.dump(document, { lineWidth: -1 });
    }
    const result = Buffer.from(text);
    documents.set(key, result);
    return result;
  };
}
