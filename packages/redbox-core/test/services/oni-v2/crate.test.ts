import { strict as assert } from 'node:assert';
import { expect } from 'chai';
import { OniPublishing } from '../../../src/configmodels/OniPublishing.js';
import { RBValidationError } from '../../../src/model/RBValidationError.js';
import type { AnyRecord } from '../../../src/services/oni-v2/types.js';
import {
  applyCitationWriteBack,
  applyPublicationError,
  buildDatasetUrl,
  buildOniRoCrate,
  generateArcpId,
  getDataRecordOid,
  getLicense,
  getPerson,
  getSelectedAttachments,
  getSelectedUrls,
} from '../../../src/services/oni-v2/crate.js';

describe('Oni default creator mapping', () => {
  async function buildCreators(creators: AnyRecord[], publishing = new OniPublishing()) {
    const result = await buildOniRoCrate({
      config: publishing,
      site: publishing.sites.public,
      siteName: 'public',
      oid: 'creator-mapping-publication',
      record: {
        metadata: { title: 'Creator mapping regression', dataRecord: { oid: 'data-1' }, creators },
      },
      creator: {},
      approver: {},
    });
    // Inspect the serialized artifact that is written to OCFL, including omitted values.
    const graph: AnyRecord[] = JSON.parse(JSON.stringify(result.crateJson))['@graph'];
    return {
      graph,
      root: graph.find(entity => entity['@id'] === result.rootId)!,
      people: graph.filter(entity => entity['@type'] === 'Person'),
    };
  }

  it('writes publication snake_case names alongside the existing ORCID identity and affiliation', async () => {
    const publishing = new OniPublishing();
    const { root, people } = await buildCreators(
      [
        {
          given_name: ' Amelia ',
          family_name: ' Hartwell ',
          orcid: 'https://orcid.org/0000-0002-1825-0097',
          email: 'amelia@example.test',
        },
      ],
      publishing
    );

    expect(people).to.have.length(1);
    expect(people[0]).to.deep.include({
      '@id': 'https://orcid.org/0000-0002-1825-0097',
      '@type': 'Person',
      name: 'Amelia Hartwell',
      givenName: 'Amelia',
      familyName: 'Hartwell',
      email: 'amelia@example.test',
      affiliation: publishing.metadata.organization,
    });
    expect(root.author).to.deep.equal([{ '@id': 'https://orcid.org/0000-0002-1825-0097' }]);
  });

  const nameCases: Array<{ label: string; input: AnyRecord; expected: AnyRecord }> = [
    {
      label: 'explicit full name before given and family names',
      input: { text_full_name: '  Dr. Ada   Lovelace ', name: 'Other Name', givenName: 'Augusta', familyName: 'King' },
      expected: { name: 'Dr. Ada Lovelace', givenName: 'Augusta', familyName: 'King' },
    },
    {
      label: 'camelCase names before snake_case names',
      input: { givenName: ' Ada ', familyName: ' Lovelace ', given_name: 'Other', family_name: 'Person' },
      expected: { name: 'Ada Lovelace', givenName: 'Ada', familyName: 'Lovelace' },
    },
    {
      label: 'blank full and camelCase names falling back to snake_case',
      input: {
        text_full_name: ' ',
        givenName: ' ',
        familyName: null,
        given_name: ' Amelia ',
        family_name: ' Hartwell ',
      },
      expected: { name: 'Amelia Hartwell', givenName: 'Amelia', familyName: 'Hartwell' },
    },
    {
      label: 'given name alone',
      input: { given_name: ' Amelia ', family_name: null },
      expected: { name: 'Amelia', givenName: 'Amelia' },
    },
    {
      label: 'family name alone',
      input: { givenName: undefined, familyName: ' Hartwell ' },
      expected: { name: 'Hartwell', familyName: 'Hartwell' },
    },
    {
      label: 'null and undefined text placeholders',
      input: { text_full_name: ' null ', givenName: 'undefined', familyName: ' NULL ', given_name: ' Amelia ' },
      expected: { name: 'Amelia', givenName: 'Amelia' },
    },
    {
      label: 'an explicit full name containing an undefined placeholder',
      input: { text_full_name: 'Amelia undefined', given_name: 'Amelia', family_name: 'Hartwell' },
      expected: { name: 'Amelia Hartwell', givenName: 'Amelia', familyName: 'Hartwell' },
    },
    {
      label: 'an explicit full name containing mixed-case null placeholders',
      input: { text_full_name: 'uNdEfInEd\tNULL', givenName: 'Amelia', familyName: 'Hartwell' },
      expected: { name: 'Amelia Hartwell', givenName: 'Amelia', familyName: 'Hartwell' },
    },
    {
      label: 'placeholder substrings within meaningful names',
      input: { text_full_name: 'Ann Nullman', givenName: 'Ann', familyName: 'Nullman' },
      expected: { name: 'Ann Nullman', givenName: 'Ann', familyName: 'Nullman' },
    },
    {
      label: 'blank names without losing an identified contributor',
      input: { text_full_name: null, given_name: ' ', family_name: undefined },
      expected: {},
    },
  ];

  for (const { label, input, expected } of nameCases) {
    it(`handles ${label}`, async () => {
      const { people } = await buildCreators([{ ...input, email: 'creator@example.test' }]);
      expect(people).to.have.length(1);
      expect(people[0]['@id']).to.equal('creator@example.test');
      for (const property of ['name', 'givenName', 'familyName']) {
        if (property in expected) {
          expect(people[0][property], property).to.equal(expected[property]);
        } else {
          expect(people[0], property).not.to.have.property(property);
        }
      }
    });
  }

  it('preserves creator order and uses names as stable identifiers only without ORCID or email', async () => {
    const creators = [
      {
        orcid: 'https://orcid.org/0000-0002-1825-0097',
        email: 'amelia@example.test',
        given_name: 'Amelia',
        family_name: 'Hartwell',
      },
      { email: 'ada@example.test', givenName: 'Ada', familyName: 'Lovelace' },
      { text_full_name: 'Grace Hopper' },
      { given_name: 'Katherine', family_name: 'Johnson' },
      { family_name: 'Noether' },
      { text_full_name: ' ', given_name: null },
    ];
    const expectedIds = [
      'https://orcid.org/0000-0002-1825-0097',
      'ada@example.test',
      'Grace Hopper',
      'Katherine Johnson',
      'Noether',
    ];
    const first = await buildCreators(creators);
    const second = await buildCreators(creators);
    expect(first.people.map(person => person['@id'])).to.deep.equal(expectedIds);
    expect(first.root.author).to.deep.equal(expectedIds.map(id => ({ '@id': id })));
    expect(second.root.author).to.deep.equal(first.root.author);
  });

  it('continues to honor custom creator identity and name bindings', async () => {
    const publishing = new OniPublishing();
    const mapping = publishing.mapping.graphEntities.find(entry => entry.sourcePath === 'metadata.creators')!;
    mapping.id = { kind: 'path', path: 'item.customId' };
    mapping.fields.find(field => field.property === 'name')!.value = { kind: 'path', path: 'item.customName' };
    const { root, people } = await buildCreators(
      [
        {
          customId: 'custom:author-1',
          customName: 'Institutional Author',
          given_name: 'Amelia',
          family_name: 'Hartwell',
        },
      ],
      publishing
    );
    expect(people[0]).to.deep.include({ '@id': 'custom:author-1', name: 'Institutional Author' });
    expect(root.author).to.deep.equal([{ '@id': 'custom:author-1' }]);
  });

  it('preserves legacy full-name identifiers while cleaning their display names', async () => {
    const { root, people } = await buildCreators([{ text_full_name: '  Grace   Hopper  ' }]);
    expect(people[0]).to.deep.include({ '@id': '  Grace   Hopper  ', name: 'Grace Hopper' });
    expect(root.author).to.deep.equal([{ '@id': '  Grace   Hopper  ' }]);
  });
});

const config: any = {
  rootCollection: {
    targetRepoNamespace: 'repo.example',
    enableDatasetToUseDefaultLicense: true,
    defaultLicense: { '@id': 'https://license.example/default', '@type': 'CreativeWork' },
  },
  writeBack: {
    citationUrlPath: 'metadata.citation.url',
    citationDoiPath: 'metadata.citation.doi',
    publicationErrorPath: 'metaMetadata.publication.error',
    doiUrlPlaceholder: '{{datasetUrl}}',
  },
  selection: {
    dataRecordOidPath: 'metadata.dataRecordOid',
    metadataOnlyPath: 'metadata.metadataOnly',
    dataLocationsPath: 'metadata.dataLocations',
    attachmentMode: 'selected',
    selectedFlagPath: 'selected',
    logicalPathTemplate: 'files/{{fileId}}/{{name}}',
  },
  metadata: { defaultIriPrefs: { license: 'https://license.example/' } },
};

describe('Oni crate helpers', () => {
  it('builds clean and ARCP dataset URLs', () => {
    expect(generateArcpId('repo.example', 'oid 1')).to.equal('arcp://name,repo.example/oid 1');
    expect(buildDatasetUrl(config, 'https://site.example/', true, 'oid 1')).to.equal('https://site.example/oid%201');
    expect(buildDatasetUrl(config, 'https://site.example/', true, 'oid 1', true)).to.equal(
      'https://site.example/oid%201/'
    );
    const legacy = buildDatasetUrl(config, 'https://site.example/', false, 'oid 1');
    expect(legacy).to.include('/object?id=arcp%3A%2F%2Fname%2Crepo.example%2Foid%201');
    expect(legacy).to.include('_crateId=');
  });

  it('writes citation data and publication failures', () => {
    const record: any = {
      metadata: { citation: { doi: 'doi:{{datasetUrl}}' }, dataRecordOid: ' data-1 ' },
      metaMetadata: { publication: { error: 'old' } },
    };
    applyCitationWriteBack(record, config, 'https://site.example/data-1');
    expect(record.metadata.citation).to.deep.equal({
      url: 'https://site.example/data-1',
      doi: 'doi:https://site.example/data-1',
    });
    expect(record.metaMetadata.publication).not.to.have.property('error');
    expect(getDataRecordOid(record, config)).to.equal('data-1');

    applyPublicationError(record, config, new TypeError('broken'));
    expect(record.metaMetadata.publication.error).to.equal('Data publication failed with error: TypeError broken');
  });

  it('selects valid attachments and honors metadata-only mode', () => {
    const record: any = {
      metadata: {
        dataLocations: [
          { type: 'attachment', isc: 'public', selected: 'yes', fileId: 'file-1', name: 'report.pdf' },
          { type: 'attachment', isc: 'public', selected: false, fileId: 'file-2', name: 'skip.txt' },
          { type: 'url', selected: true, location: 'https://example.test' },
        ],
      },
    };
    const attachments = getSelectedAttachments(record, config);
    expect(attachments).to.have.length(1);
    expect(attachments[0]).to.deep.include({
      fileId: 'file-1',
      name: 'report.pdf',
      logicalPath: 'files/file-1/report.pdf',
      source: record.metadata.dataLocations[0],
      encodingFormat: 'application/pdf',
    });
    record.metadata.metadataOnly = 1;
    expect(getSelectedAttachments(record, config)).to.deep.equal([]);
  });

  for (const mode of ['selectedOnly', 'all'] as const) {
    it('requires explicit opt-in for unclassified locations in ' + mode + ' mode', () => {
      const publishing = new OniPublishing();
      publishing.selection.attachmentMode = mode;
      const selected = mode === 'selectedOnly';
      const dataLocations = [undefined, null, 'restricted', ' Public ', '', ['public']].flatMap((isc, i) => [
        { type: 'attachment', selected, isc, name: 'report.pdf', fileId: String(i) },
        { type: 'url', selected, isc, location: 'https://example.org/' + i },
      ]);
      const record = { metadata: { dataLocations } };
      const files = () => getSelectedAttachments(record, publishing).map(item => item.fileId);
      expect(files()).to.deep.equal(['3']);
      expect(getSelectedUrls(record, publishing)).to.deep.equal(['https://example.org/3']);
      publishing.selection.allowUnclassified = true;
      expect(files()).to.deep.equal(['0', '1', '3']);
      expect(getSelectedUrls(record, publishing)).to.deep.equal([
        'https://example.org/0',
        'https://example.org/1',
        'https://example.org/3',
      ]);
    });
  }

  it('reports a structured error for a missing attachment name', () => {
    const entry = { type: 'attachment', selected: true, isc: 'public', fileId: 'file', name: '  ' };
    assert.throws(
      () => getSelectedAttachments({ metadata: { dataLocations: [entry] } }, config),
      error => error instanceof RBValidationError && error.displayErrors[0].code === 'oni-attachment-name-invalid'
    );
  });

  it('rejects unsafe or conflicting custom attachment templates while building the crate', async () => {
    const publishing = new OniPublishing();
    const record = {
      metadata: {
        dataRecord: { oid: 'data' },
        dataLocations: [{ type: 'attachment', selected: true, isc: 'public', fileId: 'id', name: 'datapub.json' }],
      },
    };
    publishing.metadata.datapubFilename = 'datapub.json';
    for (const [template, code] of [
      ['{{name}}', 'oni-output-path-collision'],
      ['files/../{{name}}', 'oni-output-path-invalid'],
    ]) {
      publishing.selection.logicalPathTemplate = template;
      await assert.rejects(
        buildOniRoCrate({
          config: publishing,
          site: publishing.sites.public,
          siteName: 'public',
          oid: 'pub',
          record,
          creator: {},
          approver: {},
        }),
        error => error instanceof RBValidationError && error.displayErrors[0].code === code
      );
    }
  });

  it('maps people and license variants', () => {
    expect(
      getPerson({ orcid: '0000-0001', text_full_name: 'Ada Lovelace', email: 'ada@example.test' }, 'Person')
    ).to.deep.include({ '@id': '0000-0001', '@type': 'Person', name: 'Ada Lovelace' });
    expect(getPerson({}, 'Person')).to.equal(undefined);

    expect(
      getLicense(
        {
          license_other_url: 'https://license.example/custom',
          license_notes: 'Custom',
          license_identifier: 'https://license.example/id',
          accessRights_url: 'https://rights.example',
        },
        config
      )
    ).to.have.length(3);
    expect(getLicense({}, config)).to.deep.equal([config.rootCollection.defaultLicense]);
  });

  it('maps scalar and array funder identifiers consistently in both bindings', async () => {
    const publishing = new OniPublishing();
    const result = await buildOniRoCrate({
      config: publishing,
      site: publishing.sites.public,
      siteName: 'public',
      oid: 'mixed-grant-identifiers',
      record: {
        metadata: {
          title: 'Publication with historical grants',
          dataRecord: { oid: 'data-1' },
          'foaf:fundedBy_foaf:Agent': [
            { dc_title: 'Scalar funder', dc_identifier: ' ABC123 ' },
            { dc_title: 'Array funder', dc_identifier: ['ABC456', 'ignored'] },
          ],
          'foaf:fundedBy_vivo:Grant': [
            { dc_title: 'Scalar grant', dc_identifier: 'DEF123' },
            { dc_title: 'Array grant', dc_identifier: [' DEF456 ', 'ignored'] },
            { title: 'Title-only historical grant' },
            'Plain-string historical grant',
          ],
        },
      },
      creator: {},
      approver: {},
    });
    const graph: AnyRecord[] = JSON.parse(JSON.stringify(result.crateJson))['@graph'];
    const root = graph.find(entity => entity['@id'] === result.rootId)!;
    const prefix = publishing.metadata.defaultIriPrefs.funder;
    const identifiers = ['ABC123', 'ABC456', 'DEF123', 'DEF456'].map(id => prefix + id);
    expect(root.funder).to.deep.equal(identifiers.map(id => ({ '@id': id })));
    expect(identifiers.map(id => graph.find(entity => entity['@id'] === id)?.identifier)).to.deep.equal(identifiers);
    expect(graph.map(entity => entity.name)).not.to.include('Title-only historical grant');
    expect(graph.map(entity => entity.name)).not.to.include('Plain-string historical grant');
  });

  it('selects public URLs, sanitizes attachment filenames, maps access/rights, and marks metadata-only crates', async () => {
    const publishing = new OniPublishing();
    publishing.sites.staging.useCleanUrl = true;
    publishing.sites.staging.trailingSlash = true;
    publishing.sites.staging.publicUrl = 'https://data.example.edu/staged';

    const record: AnyRecord = {
      metadata: {
        title: 'Mixed publication',
        dataRecord: { oid: 'dr-1' },
        accessRights_text: 'Contact the data manager',
        license_statement: 'Copyright Example University',
        license_statement_url: 'https://rights.example.edu/terms',
        dataLocations: [
          { type: 'attachment', selected: true, isc: 'public', fileId: 'file-1', name: 'my (final), #1  report.csv.' },
          { type: 'attachment', selected: true, isc: 'restricted', fileId: 'file-2', name: 'secret.csv' },
          { type: 'url', selected: true, isc: 'public', location: 'https://repo.example.edu/dataset' },
          { type: 'url', selected: true, isc: 'restricted', location: 'https://private.example.edu/dataset' },
          { type: 'url', selected: false, isc: 'public', location: 'https://unselected.example.edu/dataset' },
          { type: 'url', selected: true, isc: 'public', location: 'javascript:alert(1)' },
        ],
      },
    };

    expect(getSelectedUrls(record as any, publishing)).to.deep.equal(['https://repo.example.edu/dataset']);
    const result = await buildOniRoCrate({
      config: publishing,
      site: publishing.sites.staging,
      siteName: 'staging',
      oid: 'pub-42',
      record: record as any,
      creator: {},
      approver: {},
    });

    expect(result.datasetUrl).to.equal('https://data.example.edu/staged/pub-42/');
    expect(result.attachments).to.have.length(1);
    expect(result.attachments[0].logicalPath).to.equal('files/file-1/my _final_ _1 report.csv');
    const graph = result.crateJson['@graph'] as AnyRecord[];
    const root = graph.find(entity => entity['@id'] === result.rootId)!;
    expect(root.hasPart).to.deep.equal([
      { '@id': 'files/file-1/my _final_ _1 report.csv' },
      { '@id': 'https://repo.example.edu/dataset' },
    ]);
    expect(graph.find(entity => entity['@id'] === 'https://repo.example.edu/dataset')).to.deep.equal({
      '@id': 'https://repo.example.edu/dataset',
      '@type': ['File'],
      name: 'https://repo.example.edu/dataset',
    });
    expect(root.conditionsOfAccess).to.equal('Contact the data manager');
    expect(root.usageInfo).to.deep.equal({ '@id': '#rights-statement' });
    expect(graph.find(entity => entity['@id'] === '#rights-statement')).to.deep.equal({
      '@id': '#rights-statement',
      '@type': 'CreativeWork',
      name: 'Rights statement',
      description: 'Copyright Example University',
      url: 'https://rights.example.edu/terms',
    });
    expect(graph.find(entity => entity['@id'] === '#publication-contents')).to.equal(undefined);

    const metadataOnlyResult = await buildOniRoCrate({
      config: publishing,
      site: publishing.sites.staging,
      siteName: 'staging',
      oid: 'pub-meta-only',
      record: {
        metadata: {
          title: 'Metadata only publication',
          dataRecord: { oid: 'dr-1' },
          dataLocations: [],
        },
      } as any,
      creator: {},
      approver: {},
    });
    const metaGraph = metadataOnlyResult.crateJson['@graph'] as AnyRecord[];
    const metaRoot = metaGraph.find(entity => entity['@id'] === metadataOnlyResult.rootId)!;
    expect(metaRoot.hasPart).to.deep.equal([]);
    expect(metaRoot.additionalProperty).to.deep.equal([{ '@id': '#publication-contents' }]);
    expect(metaGraph.find(entity => entity['@id'] === '#publication-contents')).to.deep.equal({
      '@id': '#publication-contents',
      '@type': 'PropertyValue',
      name: 'Publication contents',
      value: 'Metadata only',
    });
  });

  it('normalizes filename whitespace to ASCII spaces only in the attachment path', () => {
    for (const separator of ['\t', '\n', '\u00a0', ' \t\u00a0 ']) {
      const name = 'my' + separator + 'report.csv';
      const entry = { type: 'attachment', isc: 'public', selected: true, fileId: 'file-1', name };
      const [attachment] = getSelectedAttachments({ metadata: { dataLocations: [entry] } }, config);
      expect(attachment.name).to.equal(name);
      expect(attachment.logicalPath).to.equal('files/file-1/my report.csv');
    }
  });

  it('de-duplicates identical (fileId, name) attachments and rejects colliding distinct attachment paths', () => {
    const duplicateRecord: any = {
      metadata: {
        dataLocations: [
          { type: 'attachment', isc: 'public', selected: true, fileId: 'file-1', name: 'figure(2).csv' },
          { type: 'attachment', isc: 'public', selected: true, fileId: 'file-1', name: 'figure(2).csv' },
        ],
      },
    };
    const deduped = getSelectedAttachments(duplicateRecord, config);
    expect(deduped).to.have.length(1);
    expect(deduped[0]).to.deep.include({
      fileId: 'file-1',
      name: 'figure(2).csv',
      logicalPath: 'files/file-1/figure_2_.csv',
    });

    const collidingRecord: any = {
      metadata: {
        dataLocations: [
          { type: 'attachment', isc: 'public', selected: true, fileId: 'file-1', name: 'figure(2).csv' },
          { type: 'attachment', isc: 'public', selected: true, fileId: 'file-1', name: 'figure_2_.csv' },
        ],
      },
    };
    let caught: unknown;
    try {
      getSelectedAttachments(collidingRecord, config);
    } catch (error) {
      caught = error;
    }
    expect(caught).to.be.instanceOf(RBValidationError);
    expect((caught as RBValidationError).message).to.match(
      /"figure\(2\)\.csv" and "figure_2_\.csv" resolve to the same path/
    );
    expect((caught as RBValidationError).displayErrors[0].code).to.equal('oni-attachment-path-collision');
  });

  it('keeps dot-only filenames local and rejects path traversal through fileId', () => {
    const localRecord: any = {
      metadata: {
        dataLocations: [
          { type: 'attachment', isc: 'public', selected: true, fileId: 'first', name: '../..' },
          { type: 'attachment', isc: 'public', selected: true, fileId: 'second', name: '..\\folder\\report.csv' },
        ],
      },
    };
    expect(getSelectedAttachments(localRecord, config).map(entry => entry.logicalPath)).to.deep.equal([
      'files/first/first',
      'files/second/.._folder_report.csv',
    ]);

    for (const badFileId of ['', '  ', '../invalid', '..', '.', 'sub/file', 'sub\\file']) {
      const traversalRecord: any = {
        metadata: {
          dataLocations: [{ type: 'attachment', isc: 'public', selected: true, fileId: badFileId, name: 'data.csv' }],
        },
      };
      let caught: unknown;
      try {
        getSelectedAttachments(traversalRecord, config);
      } catch (error) {
        caught = error;
      }
      expect(caught, badFileId).to.be.instanceOf(RBValidationError);
      expect((caught as RBValidationError).message, badFileId).to.match(/Invalid Oni attachment file ID/);
      expect((caught as RBValidationError).displayErrors[0].code, badFileId).to.equal('oni-attachment-file-id-invalid');
    }
  });
});
