import { expect } from 'chai';
import { JSDOM } from 'jsdom';
import { renderOniPreviewHtml } from '../../../src/services/oni-v2/artifacts';

describe('Oni HTML previews', () => {
  it('escapes malformed markup, links only safe URLs and preserves encoded file paths', async function () {
    this.timeout(15000);
    const title = 'Report </title><img src=x onerror="alert(1)"><svg/onload=alert(2)>';
    const html = await renderOniPreviewHtml({
      '@context': 'https://w3id.org/ro/crate/1.1/context',
      '@graph': [
        { '@id': 'ro-crate-metadata.json', '@type': 'CreativeWork', about: { '@id': './' } },
        {
          '@id': './', '@type': 'Dataset', name: title,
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
    expect(document.querySelector('img, svg, script, iframe, object, embed, [onerror], [onload], [onclick]')).to.be.null;
    const links = Array.from(document.links, link => link.getAttribute('href'));
    expect(links).to.include('files/my%20report.pdf');
    expect(links).to.include('https://example.org/ok');
    expect(links.filter(link => !link?.startsWith('#'))).to.have.members([
      'files/my%20report.pdf', 'https://example.org/ok',
    ]);
  });
});
