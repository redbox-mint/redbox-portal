import { expect } from 'chai';
import { JSDOM } from 'jsdom';
import legacy from './fixtures/v4-publication-input.json' with { type: 'json' };
import { OniPublishing } from '../../../src/configmodels/OniPublishing.js';
import { buildOniRoCrate, getSelectedUrls } from '../../../src/services/oni-v2/crate.js';
import { buildDatapubSnapshot, renderOniPreviewHtml } from '../../../src/services/oni-v2/artifacts.js';

describe('Oni HTML previews', () => {
  it('resolves downloads from the preview directory and applies one URL policy to links and selection', async () => {
    const locations = [
      'HTTPS://example.edu/Dataset?x=1&y=2',
      'HtTp://example.org/data',
      'https://',
      'http:///path',
      'https://?a=b',
      'https://bad host',
      'https://example.org:bad',
      'javascript:alert(1)',
      '//example.org',
    ];
    const dataLocations = locations.map(location => ({ location, selected: true, type: 'url', isc: 'public' }));
    expect(getSelectedUrls({ metadata: { dataLocations } }, new OniPublishing())).to.deep.equal(locations.slice(0, 2));
    const files = ['files/file-1/my data.csv', 'preview/same folder.txt', ...locations];
    const html = await renderOniPreviewHtml(
      {
        '@context': 'https://w3id.org/ro/crate/1.1/context',
        '@graph': [
          { '@id': 'ro-crate-metadata.json', '@type': 'CreativeWork', about: { '@id': './' } },
          {
            '@id': './',
            '@type': 'Dataset',
            name: 'Example',
            url: locations,
            hasPart: files.map(id => ({ '@id': id })),
          },
          ...files.map(id => ({ '@id': id, '@type': 'File', name: id })),
        ],
      },
      'preview/index.html'
    );
    const { document } = new JSDOM(html, { url: 'https://data.example.org/crate/preview/index.html' }).window;
    const links = Array.from(document.links).filter(link => !link.getAttribute('href')?.startsWith('#'));
    const downloads = links.filter(link => link.textContent === 'Open file location');
    expect(downloads.map(link => link.getAttribute('href'))).to.have.members([
      '../files/file-1/my%20data.csv',
      'same%20folder.txt',
      ...locations.slice(0, 2),
    ]);
    expect(downloads.map(link => link.href)).to.include('https://data.example.org/crate/files/file-1/my%20data.csv');
    expect(links.filter(link => !downloads.includes(link)).map(link => link.getAttribute('href'))).to.have.members(
      locations.slice(0, 2)
    );
  });

  it('escapes malformed markup, links only safe URLs and preserves encoded file paths', async function () {
    this.timeout(15000);
    const title = 'Report </title><img src=x onerror="alert(1)"><svg/onload=alert(2)>';
    const html = await renderOniPreviewHtml({
      '@context': 'https://w3id.org/ro/crate/1.1/context',
      '@graph': [
        { '@id': 'ro-crate-metadata.json', '@type': 'CreativeWork', about: { '@id': './' } },
        {
          '@id': './',
          '@type': 'Dataset',
          name: title,
          description: '<a href="javascript:alert(1)" onclick="bad()">unclosed',
          url: ['javascript:alert(1)', 'data:text/html,bad', '//evil.example', 'https://example.org/ok'],
          hasPart: [{ '@id': 'files/my report.pdf' }, { '@id': 'javascript:alert(2)' }],
        },
        { '@id': 'files/my report.pdf', '@type': 'File', name: 'report' },
        { '@id': 'javascript:alert(2)', '@type': 'File', name: 'unsafe' },
      ],
    });
    const { document } = new JSDOM(html).window;
    expect(document.querySelector('h1')?.textContent).to.equal(title);
    expect(document.querySelector('img, svg, script, iframe, object, embed, [onerror], [onload], [onclick]')).to.equal(
      null
    );
    const links = Array.from(document.links, link => link.getAttribute('href'));
    expect(links).to.include('files/my%20report.pdf');
    expect(links).to.include('https://example.org/ok');
    expect(links.filter(link => !link?.startsWith('#'))).to.have.members([
      'files/my%20report.pdf',
      'https://example.org/ok',
    ]);
  });
});

describe('Oni public snapshot from a v4 publication input', () => {
  it('retains public fields and omits upload details when republishing an unclassified record', async () => {
    // Input fields from the v4.6.1 Bruno "Create Temporary Datapub" request.
    // The request has no dataRecord link, so supply the linked record separately.

    const config = new OniPublishing();
    const record = { metadata: { ...legacy, dataRecord: { oid: 'data' } } };
    const input = { oid: 'pub', record, options: {}, user: {}, creator: {} };
    const build = () =>
      buildOniRoCrate({ ...input, config, site: config.sites.public, siteName: 'public', approver: {} });
    const restricted = await build();
    expect(restricted.excludedByClassification).to.equal(1);
    expect(JSON.parse(buildDatapubSnapshot(restricted, input, ''))).to.deep.include({
      metadataOnly: true,
      dataLocations: [],
    });
    config.selection.allowUnclassified = true;
    const allowed = await build();
    const json = buildDatapubSnapshot(allowed, input, '');
    expect(JSON.parse(json)).to.deep.include({
      title: 'A Data record',
      license_statement: 'Copyright ReDBox Research Data 2018',
      metadataOnly: false,
      dataLocations: [
        {
          type: 'attachment',
          location: 'files/d3de61376e5bc93c814607ee604ebac5/Screen Shot 2018-11-26 at 3.39.48 pm.png',
        },
      ],
    });
    expect(json).not.to.include('uploadUrl');
    expect(json).not.to.include('/attach/');
  });
});
