import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { availablePort } from './authenticationFixture';
import { brunoProviders, collection, runApiBruno } from './apiBruno';
import path from 'node:path';
import { referenceProductionFixture } from './referenceProductionFixture';
import { integrationDeclarations } from '../../../src/http/integrationRoutes';
import { recordQueryReadDeclarations } from '../../../src/http/readRoutes';
import { integrationProviderFixture } from './integrationProviderFixture';
import { seedIntegrations } from './integrationDifferentialSupport';
const brandingSequences = new Set([1, 18, 19, 20, 21, 22, 30, 31, 32, 35, 36, 37, 40, 41, 42, 43, 44, 45, 49, 50]);
/** Existing requests/assertions run on the production native host. The selected
 * profile subsets exclude P4 rendering and P5 uploads rather than claiming them. */
describe('FM-027 existing Bruno integration profiles on Fastify', function () {
  this.timeout(300000);
  for (const profile of ['REST-vocabulary', 'REST-branding', 'REST-search', 'REST-email', 'AJAX-vocabulary'] as const)
    it(profile, async () => {
      const { solrPort } = brunoProviders();
      const port = await availablePort();
      const publicUrl = 'http://127.0.0.1:' + port;
      const schema = 'http://127.0.0.1:' + solrPort + '/solr/redbox/schema';
      let addedField = false;
      const provider = await integrationProviderFixture();
      let f: Awaited<ReturnType<typeof referenceProductionFixture>> | undefined;
      try {
        assert.equal(new URL(provider.endpoint).hostname, '127.0.0.1');
        if (profile === 'REST-search') {
          const field = await fetch(schema + '/fields/date_object_modified', { redirect: 'error' });
          await field.arrayBuffer();
          if (!field.ok) {
            assert.equal(field.status, 404);
            const prepared = await fetch(schema, {
              method: 'POST',
              redirect: 'error',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                'add-field': {
                  name: 'date_object_modified',
                  type: 'pdate',
                  indexed: true,
                  stored: true,
                  docValues: true,
                },
              }),
            });
            addedField = prepared.ok;
            await prepared.arrayBuffer();
            assert(addedField, 'Could not prepare disposable search schema');
          }
        }
        f = await referenceProductionFixture(true, undefined, undefined, {
          declarations: [...integrationDeclarations, ...recordQueryReadDeclarations],
          configuration: {
            ...provider.configuration,
            ...(profile === 'REST-email'
              ? {
                  emailnotification: {
                    settings: {
                      ...provider.configuration.emailnotification.settings,
                      templateDir: path.resolve(__dirname, '../../../../../views/emailTemplates') + '/',
                    },
                  },
                }
              : {}),
            vocab: {
              ...provider.configuration.vocab,
              queries: {
                ...provider.configuration.vocab.queries,
                rdmp: provider.configuration.vocab.queries.owned,
                party: {
                  querySource: 'solr',
                  searchQuery: { searchCore: 'default', baseQuery: '*:*' },
                  queryField: { property: 'fullName', type: 'text' },
                  resultObjectMapping: { fullName: 'record.fullName', email: 'record.email', orcid: 'record.orcid' },
                },
              },
              services: {
                ...provider.configuration.vocab.services,
                dataciteDois: provider.configuration.vocab.services.datacite,
              },
            },
            server: {
              rootContext: '/portal',
              hostname: '127.0.0.1',
              port,
              trustProxy: false,
              stopDeadlineMs: 30000,
              publicUrl,
            },
          },
        });
        await seedIntegrations(f);
        await f.data.reference.vocabulary.get().create({
          branding: f.brand.id,
          name: 'ANZSRC fixture',
          slug: 'anzsrc-2020-for',
          entries: [{ label: 'Artificial intelligence', identifier: '0801', value: '0801' }],
        });
        assert.equal(f.url, publicUrl + '/portal');
        const requests = async (folder: string) => (await readdir(path.join(collection, folder)))
          .filter(file => file.endsWith('.bru')).map(file => folder + '/' + file);
        let selected: string[];
        if (profile === 'REST-vocabulary') selected = await requests('1 - REST API/11 - Vocabulary');
        else if (profile === 'REST-email') selected = await requests('1 - REST API/8 - Email');
        else if (profile === 'AJAX-vocabulary') selected = await requests('2 - AJAX calls/1 - Admin User Tests/Vocabulary');
        else if (profile === 'REST-search') {
          const folder = '1 - REST API/3 - Search';
          selected = (await readdir(path.join(collection, folder)))
            .filter(
              name => name.endsWith('.bru') && !['Create Record For Search.bru', 'Search Index.bru'].includes(name)
            )
            .map(name => folder + '/' + name);
        } else {
          const folder = '1 - REST API/10 - Branding';
          selected = [];
          for (const name of await readdir(path.join(collection, folder)))
            if (name.endsWith('.bru') && brandingSequences.has(Number(name.split(' - ')[0]))) selected.push(folder + '/' + name);
        }
        await runApiBruno(profile, f.url, selected);
        if (profile === 'REST-email')
          assert.equal(provider.deliveries.length, 1, 'Exactly one successful request must deliver mail');
        if (profile === 'REST-search')
          assert(
            provider.calls.some(call => call.path.startsWith('/dois')),
            'DataCite success must use the real network client'
          );
      } finally {
        try {
          await f?.close();
        } finally {
          try {
            await provider.close();
          } finally {
            if (addedField) {
              const removed = await fetch(schema, {
                method: 'POST',
                redirect: 'error',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ 'delete-field': { name: 'date_object_modified' } }),
              });
              await removed.arrayBuffer();
              assert(removed.ok, 'Could not restore disposable search schema');
            }
          }
        }
      }
    });
});
