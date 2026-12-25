import { expect } from 'chai';
const { current, service } = require('../../helpers/portalFixture.cjs');
type Task = () => Promise<unknown>;
async function release(...tasks: Task[]) {
  let failures = 0;
  for (const task of tasks) {
    try { await task(); } catch { failures++; }
  }
  if (failures) throw new Error('Fixture cleanup failures: ' + failures);
}
import { escapeRegExp } from 'lodash';
const { prismaDatabase, getIdentityRepositories } =
  require('@researchdatabox/redbox-core/dist/persistence/runtime.js');
const { prismaModelFilter } = require('@researchdatabox/redbox-core/dist/persistence/prisma/modelFilter.js');
const identity = () => getIdentityRepositories(current().owner);
const collection = (name: string) => name.toLowerCase();
async function model(name: string): Promise<any> {
  const storage = name === 'IntegrationAudit';
  const client = storage ? await prismaDatabase(current().owner, 'redboxStorage') : await prismaDatabase(current().owner, 'mongodb');
  return client.orm[collection(name)];
}
function predicate(input: any = {}): any {
  if (typeof input === 'string') return { _id: input };
  return Object.fromEntries(
    Object.entries(input.where ?? input).map(([key, value]: [string, any]) => {
      if (['or', 'and'].includes(key)) return ['$' + key, value.map(predicate)];
      if (Array.isArray(value)) value = { $in: value };
      else if (value && typeof value.startsWith === 'string') value = { $regex: '^' + escapeRegExp(value.startsWith) };
      else if (value && typeof value === 'object' && typeof value.contains === 'string')
        value = { $regex: escapeRegExp(value.contains) };
      else if (value && typeof value === 'object' && !(value instanceof Date))
        value = Object.fromEntries(
          Object.entries(value).map(([op, v]) => [
            { in: '$in', nin: '$nin', '!=': '$ne', '>': '$gt', '>=': '$gte', '<': '$lt', '<=': '$lte' }[op] ?? op,
            v,
          ])
        );
      return [key === 'id' ? '_id' : key, value];
    })
  );
}
function snapshot(row: any): any {
  if (!row) return null;
  const { _id, ...values } = row;
  return { ...values, id: _id };
}
async function fixtureRows(name: string, where: any = {}, options: any = {}): Promise<any[]> {
  if (options.populate && ['User', 'Role', 'PathRule'].includes(name))
    return identity().list(collection(name) as any, where, { populate: [options.populate] });
  const query = (await model(name)).where(prismaModelFilter(predicate(where)));
  return (await query.all().toArray()).map(snapshot);
}
async function fixtureRemove(name: string, where: any): Promise<any[]> {
  const rows = await fixtureRows(name, where),
    entity = await model(name);
  await release(...rows.map(row => async () => {
    const remove = async () => entity.where(prismaModelFilter({ _id: row.id })).delete();
    if (name === 'User' || name === 'Role') {
      await release(
        async () => identity().replaceMemberships(collection(name), row.id, []),
        async () => name === 'User' && row.username && fixtureRemove('UserAudit', { 'user.username': row.username }),
        remove);
    } else await remove();
  }));
  return rows;
}
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
const { Services: { Doi } } = require('@researchdatabox/redbox-core/dist/integrations/Doi.js');
const { Services: { IntegrationAuditService } } = require('@researchdatabox/redbox-core/dist/queries/IntegrationAudits.js');
const { doiAudit } = require('@researchdatabox/redbox-core/dist/integrations/doi/audit.js');
const resolution = require('@researchdatabox/redbox-core/dist/integrations/doi/config.js');
const programs = require('@researchdatabox/redbox-core/dist/integrations/doi/runtime.js');
const { makeClientLayer } = require('@researchdatabox/redbox-core/dist/services/doi-v2/http.js');
const { brandingConfigurationDefaults } = require('@researchdatabox/redbox-core/dist/config/brandingConfigurationDefaults.config.js');
const { createDefaultBinding: binding } = require('@researchdatabox/redbox-core/dist/configmodels/DoiPublishing.js');

describe('The DOI Service', function () {
  this.timeout(120000);
  let brand: any;

  let server: Server;
  let doi: any;
  let audits: any;
  const issued: string[] = [];
  const notifications: string[] = [];
  const operations = ['POST', 'PATCH', 'DELETE', 'POST', 'PUT', 'PUT', 'PUT'];
  const events = ['draft', 'draft', undefined, 'draft', 'register', 'publish', 'hide'];
  let step = 0;
  before(async function () {
    brand = service('BrandingService').getDefault();
    server = createServer(async (req, res) => {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const attributes = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()).data.attributes : undefined;
        const create = req.method === 'POST';
        const id = create ? '10.1234/' + randomUUID() : issued[issued.length - 1];
        if (step >= operations.length || req.method !== operations[step] || attributes?.event !== events[step] ||
            req.url !== (create ? '/dois' : '/dois/' + encodeURIComponent(id)) ||
            req.headers.authorization !== 'Basic ' + Buffer.from('local:local-only').toString('base64') ||
            (create && attributes.prefix !== '10.1234')) throw new Error('Unexpected DOI request');
        if (create) issued.push(id);
        step++;
        if (req.method === 'DELETE') { res.writeHead(204); res.end(); return; }
        res.writeHead(create ? 201 : 200, { 'Content-Type': 'application/vnd.api+json' });
        res.end(JSON.stringify({ data: { id, type: 'dois' } }));
      } catch { res.writeHead(422); res.end(); }
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const config = structuredClone(brandingConfigurationDefaults.doiPublishing);
    config.enabled = true;
    config.defaultProfile = 'qualified';
    Object.assign(config.connection, {
      baseUrl: `http://127.0.0.1:${(server.address() as any).port}`,
      username: 'local', password: 'local-only', timeoutMs: 5000,
    });
    config.connection.retry.maxAttempts = 1;
    config.profiles = {
      qualified: {
        enabled: true,
        label: 'Qualified',
        metadata: {
          prefix: binding('', '10.1234'),
          url: binding('', 'https://example.invalid/qualified'),
          publicationYear: binding('record.metadata.citation_publication_date'),
          publisher: binding('record.metadata.citation_publisher'),
          creators: [{ sourcePath: 'metadata.creators', itemMode: 'array', name: binding('item.family_name') }],
          titles: [{ title: binding('record.metadata.citation_title') }],
          types: { resourceTypeGeneral: binding('', 'Dataset') },
        },
        writeBack: {
          citationUrlPath: 'metadata.citation_url',
          citationDoiPath: 'metadata.citation_doi',
          generatedCitationPath: 'metadata.citation_generated',
          citationString: binding('', 'Qualified citation'),
        },
        validation: {
          requireUrl: true,
          requirePublisher: true,
          requirePublicationYear: true,
          requireCreators: false,
          requireTitles: true,
        },
      },
    };
    const scope = {
      configuration: (name: string) => name === brand.name ? config : undefined,
      brandById: (id: string) => service('BrandingService').getBrandById(id),
      env: {},
    };
    const doiPublishing = resolution.resolveDoiPublishingConfigForBrand(scope, brand);
    const defaultProfile = doiPublishing?.defaultProfile ?? '';
    const profile = defaultProfile !== '' ? doiPublishing?.profiles?.[defaultProfile] : undefined;
    const prefix = profile?.metadata?.prefix?.defaultValue;
    if (doiPublishing?.enabled !== true || !doiPublishing?.connection?.username ||
        !doiPublishing?.connection?.password || !prefix) throw new Error('Missing local DOI profile');
    const selected = service('DOIService');
    expect(selected).to.be.instanceOf(Doi);
    audits = new IntegrationAuditService({
      storage: service('MongoStorageService'), log: selected.input.log, environment: 'integrationtest',
      enqueue: (name: string) => notifications.push(name),
    });
    const audit = doiAudit(audits);
    const runtime = { log: selected.input.log, audit, clientLayer: makeClientLayer };
    doi = new Doi({
      ...selected.input, audit,
      configuration: {
        resolveBrand: (record: any) => resolution.resolveDoiPublishingBrand(scope, record),
        record: (record: any) => resolution.resolveDoiPublishingConfig(scope, record),
        brand: (value: any) => resolution.resolveDoiPublishingConfigForBrand(scope, value),
      },
      programs: {
        create: (...args: any[]) => programs.runCreateDoiProgram(runtime, ...args),
        update: (...args: any[]) => programs.runUpdateDoiProgram(runtime, ...args),
        delete: (...args: any[]) => programs.runDeleteDoiProgram(runtime, ...args),
        changeState: (...args: any[]) => programs.runChangeDoiStateProgram(runtime, ...args),
      },
    });
  });
  after(async function () {
    await release(
      async () => {
        if (server?.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      },
      async () => audits?.close(),
      ...[oid, ...issued].map(redboxOid => async () => fixtureRemove('IntegrationAudit', { redboxOid })),
      async () => { expect(step).to.equal(operations.length); expect(notifications.length).to.be.at.least(step); }
    );
  });

  let createdDoi: string
  const oid = randomUUID();
  let record: any = {
    metaMetadata: {
      brandId: undefined,
    },
    metadata: {
      citation_publication_date: '2021',
      citation_title: 'New Test Publication',
      citation_publisher: 'Research Labs GMBH',
      creators: [{
        given_name: "Test",
        family_name: "Researcher"
      },
      {
        given_name: "Test",
        family_name: "Student"
      }
      ]
    }
  }

  beforeEach(function () {
    record.metaMetadata.brandId = brand.id;
  });

  it("Should create a DOI", async function () {
    const result = await doi.publishDoi(oid, record, 'draft');
    current().log.debug("DOI result: ");
    current().log.debug(result);
    expect(result).to.not.be.null;
    createdDoi = result;
  });

  it("Should update a DOI", async function () {
    record.metadata.citation_doi = createdDoi;
    const result = await doi.publishDoi(oid, record, 'draft', 'update');
    current().log.debug("DOI result: ");
    current().log.debug(result);
    expect(result).to.not.be.null;
  });


  it("Should delete a DOI", async function () {
    current().log.debug("Deleting the created DOI: " + createdDoi);
    const result = await doi.deleteDoi(brand, createdDoi);
    expect(result).to.eq(true);
  });

  it("Should create a draft DOI", async function () {
    const result = await doi.publishDoi(oid, record, 'draft');
    current().log.debug("DOI result: ");
    current().log.debug(result);
    expect(result).to.not.be.null;
    createdDoi = result;
  });

  it("Should register a DOI", async function () {
    current().log.debug("Registering the created DOI: " + createdDoi);
    const result = await doi.changeDoiState(brand, createdDoi, 'register', oid);
    expect(result).to.eq(true);
  });

  it("Should publish a DOI", async function () {
    current().log.debug("Publishing the registered DOI: " + createdDoi);
    const result = await doi.changeDoiState(brand, createdDoi, 'publish');
    expect(result).to.eq(true);
  });

  it("Should hide a DOI", async function () {
    current().log.debug("Hiding the published DOI: " + createdDoi);
    const result = await doi.changeDoiState(brand, createdDoi, 'hide');
    expect(result).to.eq(true);
  });

});
