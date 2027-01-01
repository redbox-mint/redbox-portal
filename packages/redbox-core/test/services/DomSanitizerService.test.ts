import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { createSinonStubLogger } from '../logger.test.js';

const require = createRequire(import.meta.url);

let expect: Chai.ExpectStatic;
import('chai').then(mod => (expect = mod.expect));
import * as sinon from 'sinon';
import { createDomainFixture } from './testHelper.js';
import {
  dompurify as dompurifyConfig,
  safeHtmlUriRegexp,
  safeSvgUriRegexp,
} from '../../src/config/dompurify.config.js';

describe('DomSanitizerService', function () {
  it('defers jsdom until synchronous sanitization and propagates missing jsdom', () => {
    execFileSync(
      process.execPath,
      [
        '-e',
        String.raw`
      const assert = require('node:assert/strict');
      const { registerHooks } = require('node:module');
      const missing = Object.assign(new Error('Missing jsdom'), { code: 'MODULE_NOT_FOUND' });
      let attempts = 0;
      const loader = registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === 'jsdom') {
            attempts++;
            throw missing;
          }
          return nextResolve(specifier, context);
        }
      });
      try {
        const { Services } = require('./dist/forms/DomSanitizer.js');
        const { sanitizeTranslationHtml } = require('./dist/utilities/TranslationHtml.js');
        const sanitizer = new Services.DomSanitizer({ config: {}, log: {} });
        assert.equal(attempts, 0);
        assert.throws(() => sanitizer.getPurifier(), error => error === missing);
        assert.throws(() => sanitizeTranslationHtml('<p>Hello</p>'), error => error === missing);
        assert.equal(attempts, 2);
      } finally {
        loader.deregister();
      }
    `,
      ],
      { stdio: 'pipe' }
    );
  });

  let fixture: any;
  let DomSanitizerService: any;

  beforeEach(function () {
    fixture = createDomainFixture({
      config: {
        appPath: '/app',
        record: {
          form: {
            svgMaxBytes: 1048576, // 1MB
          },
        },
        dompurify: {
          defaultProfile: 'svg',
          globalSettings: {},
          profiles: {
            svg: {
              USE_PROFILES: { svg: true, svgFilters: true },
              ALLOWED_TAGS: [
                'svg',
                'path',
                'circle',
                'rect',
                'line',
                'polygon',
                'polyline',
                'ellipse',
                'g',
                'defs',
                'use',
                'text',
                'tspan',
              ],
              ALLOWED_ATTR: [
                'viewBox',
                'd',
                'fill',
                'stroke',
                'cx',
                'cy',
                'r',
                'x',
                'y',
                'width',
                'height',
                'transform',
                'id',
                'class',
              ],
            },
            html: {
              USE_PROFILES: { html: true },
            },
            minimal: {
              ALLOWED_TAGS: ['b', 'i', 'em', 'strong', 'p'],
            },
          },
        },
      },
      log: createSinonStubLogger(sinon),
    });

    // Import after mocks are set up
    const { Services } = require('../../src/services/DomSanitizerService');
    DomSanitizerService = new Services.DomSanitizer({ config: fixture.config, log: fixture.log });
  });

  afterEach(async function () {
    await DomSanitizerService.close();
    sinon.restore();
  });

  describe('service exports', function () {
    it('should expose the owned public sanitizer operations', function () {
      const exportedMethods = DomSanitizerService;

      expect(exportedMethods.sanitize).to.be.a('function');
      expect(exportedMethods.sanitizeWithProfile).to.be.a('function');
    });
  });

  describe('sanitize', function () {
    it('should sanitize a valid simple SVG', function () {
      const svg = '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="red"/></svg>';

      const result = DomSanitizerService.sanitize(svg);

      expect(result).to.have.property('safe', true);
      expect(result).to.have.property('sanitized');
      expect(result.sanitized).to.include('svg');
      expect(result.sanitized).to.include('circle');
      expect(result.errors).to.be.an('array').that.is.empty;
    });

    it('should preserve SVG path geometry and viewBox attributes', function () {
      fixture.config.dompurify = dompurifyConfig;
      const svg = '<svg viewBox="0 0 100 100"><path d="m 0,0 100,0 0,100 z" fill="#fff"/></svg>';

      const result = DomSanitizerService.sanitize(svg);

      expect(result.safe).to.be.true;
      expect(result.sanitized).to.include('viewBox="0 0 100 100"');
      expect(result.sanitized).to.include('d="m 0,0 100,0 0,100 z"');
    });

    it('should preserve fragment and relative SVG references', function () {
      fixture.config.dompurify = dompurifyConfig;
      const svg =
        '<svg><image href="#mark"/><image href="images/logo.svg"/><image href="./images/logo.svg"/><image href="../logo.svg"/><image href="/logo.svg"/></svg>';

      const result = DomSanitizerService.sanitize(svg);

      expect(result.safe).to.be.true;
      expect(result.sanitized).to.include('href="#mark"');
      expect(result.sanitized).to.include('href="images/logo.svg"');
      expect(result.sanitized).to.include('href="./images/logo.svg"');
      expect(result.sanitized).to.include('href="../logo.svg"');
      expect(result.sanitized).to.include('href="/logo.svg"');
    });

    ['mailto:', 'tel:', 'callto:', 'sms:', 'cid:', 'xmpp:', 'matrix:'].forEach((scheme, index) => {
      it(`should reject ${scheme} SVG references`, function () {
        fixture.config.dompurify = dompurifyConfig;
        const attribute = index % 2 === 0 ? 'href' : 'xlink:href';
        const svg = `<svg><a ${attribute}="${scheme}attacker"><path d="m 0,0 1,1"/></a></svg>`;

        const result = DomSanitizerService.sanitize(svg);

        expect(result.safe).to.be.false;
        expect(result.errors).to.include('unsafe-uri-reference');
        expect(result.sanitized).not.to.include(`${scheme}attacker`);
        expect(result.sanitized).to.include('d="m 0,0 1,1"');
      });
    });

    it('should reject non-string input', function () {
      const result = DomSanitizerService.sanitize(null as any);

      expect(result.safe).to.be.false;
      expect(result.errors).to.include('not-a-string');
    });

    it('should reject SVG that is too large', function () {
      const largeSvg = '<svg>' + 'x'.repeat(2000000) + '</svg>';

      const result = DomSanitizerService.sanitize(largeSvg);

      expect(result.safe).to.be.false;
      expect(result.errors).to.include('too-large');
    });

    it('should detect missing svg root element', function () {
      const html = '<div>Not an SVG</div>';

      const result = DomSanitizerService.sanitize(html);

      expect(result.errors).to.include('missing-svg-root');
    });

    it('should remove script elements', function () {
      const svg = '<svg><script>alert("xss")</script><circle cx="50" cy="50" r="40"/></svg>';

      const result = DomSanitizerService.sanitize(svg);

      expect(result.errors).to.include('script-element');
      expect(result.sanitized).not.to.include('script');
      expect(result.sanitized).not.to.include('alert');
    });

    it('should detect foreignObject elements', function () {
      const svg = '<svg><foreignObject><body><script>alert("xss")</script></body></foreignObject></svg>';

      const result = DomSanitizerService.sanitize(svg);

      expect(result.errors).to.include('foreign-object');
    });

    it('should detect javascript protocol in href', function () {
      const svg = '<svg><a href="javascript:alert(1)"><circle cx="50" cy="50" r="40"/></a></svg>';

      const result = DomSanitizerService.sanitize(svg);

      expect(result.errors).to.include('javascript-protocol');
    });

    it('should detect data URLs', function () {
      const svg = '<svg><image href="data:image/svg+xml,<svg onload=alert(1)>"/></svg>';

      const result = DomSanitizerService.sanitize(svg);

      expect(result.errors).to.include('data-url-embed');
    });

    it('should detect CDATA sections', function () {
      const svg = '<svg><![CDATA[ some content ]]></svg>';

      const result = DomSanitizerService.sanitize(svg);

      expect(result.errors).to.include('cdata-section');
    });

    it('should detect control characters', function () {
      const svg = '<svg>\x00\x01</svg>';

      const result = DomSanitizerService.sanitize(svg);

      expect(result.errors).to.include('contains-control-characters');
    });

    it('should provide size info in result', function () {
      const svg = '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>';

      const result = DomSanitizerService.sanitize(svg);

      expect(result.info).to.have.property('originalBytes');
      expect(result.info).to.have.property('sanitizedBytes');
      expect(result.info.originalBytes).to.be.greaterThan(0);
    });
  });

  describe('sanitizeWithProfile', function () {
    it('should sanitize content with html profile', function () {
      const html = '<p><b>Bold</b> and <script>evil</script></p>';

      const result = DomSanitizerService.sanitizeWithProfile(html, 'html');

      expect(result).to.include('<p>');
      expect(result).to.include('<b>');
      expect(result).not.to.include('script');
    });

    ['html', 'minimal'].forEach(profile => {
      it(`should preserve safe schemes and relative links with the ${profile} profile`, function () {
        fixture.config.dompurify = dompurifyConfig;
        const references = [
          'https://example.org/path',
          'http://example.org/path',
          'ftp://example.org/file',
          'ftps://example.org/file',
          'mailto:test@example.org',
          'tel:+61123456789',
          'records/item',
          'record-1/view',
          'record.1/view',
          'record+1/view',
          'record,1/view',
          './records/item',
          '../records/item',
          '/records/item',
          '#section',
          '?page=2',
        ];
        for (const reference of references) {
          const result = DomSanitizerService.sanitizeWithProfile(`<a href="${reference}">link</a>`, profile);
          expect(result, reference).to.include(`href="${reference}"`);
        }
      });

      it(`should remove unsafe and unknown schemes with the ${profile} profile`, function () {
        fixture.config.dompurify = dompurifyConfig;
        const references = [
          'javascript:alert(1)',
          'JaVaScRiPt:alert(1)',
          'java&#9;script:alert(1)',
          'java&#10;script:alert(1)',
          '&#106;avascript:alert(1)',
          'vbscript:msgbox(1)',
          'data:text/html,unsafe',
          'file:///etc/passwd',
          'custom+scheme:payload',
          'custom-scheme:payload',
          'custom.scheme:payload',
          'custom0:payload',
        ];
        for (const reference of references) {
          const result = DomSanitizerService.sanitizeWithProfile(`<a href="${reference}">link</a>`, profile);
          expect(result, reference).not.to.include('href=');
          expect(result).to.include('link');
        }
      });
    });

    it('should throw for non-string input', function () {
      expect(() => DomSanitizerService.sanitizeWithProfile(123 as any, 'html')).to.throw('Content must be a string');
    });

    it('should use default profile when specified profile not found', function () {
      const svg = '<svg><circle cx="50" cy="50" r="40"/></svg>';

      // Should not throw, will fall back to default profile
      const result = DomSanitizerService.sanitizeWithProfile(svg, 'nonexistent-profile');

      expect(result).to.be.a('string');
    });
  });

  describe('getMaxBytes', function () {
    it('should return configured max bytes', function () {
      const maxBytes = DomSanitizerService.getMaxBytes();

      expect(maxBytes).to.equal(1048576);
    });

    it('should return default when not configured', function () {
      delete fixture.config.record.form.svgMaxBytes;

      const maxBytes = DomSanitizerService.getMaxBytes();

      expect(maxBytes).to.equal(1048576); // Default 1MB
    });
  });

  describe('security scenarios', function () {
    it('should handle vbscript protocol', function () {
      const svg = '<svg><a href="vbscript:msgbox(1)"><circle/></a></svg>';

      const result = DomSanitizerService.sanitize(svg);

      expect(result.errors).to.include('vbscript-protocol');
    });

    it('should detect external references', function () {
      const svg = '<svg><image href="https://evil.com/tracker.gif"/></svg>';

      const result = DomSanitizerService.sanitize(svg);

      expect(result.errors).to.include('external-ref');
    });

    it('should handle xlink:href attributes', function () {
      const svg = '<svg><use xlink:href="javascript:alert(1)"/></svg>';

      const result = DomSanitizerService.sanitize(svg);

      expect(result.errors).to.include('javascript-protocol');
    });

    it('should handle excessive nesting to prevent billion laughs', function () {
      // Create deeply nested structure
      let nestedSvg = '<svg>';
      for (let i = 0; i < 1100; i++) {
        nestedSvg += '<g>';
      }
      for (let i = 0; i < 1100; i++) {
        nestedSvg += '</g>';
      }
      nestedSvg += '</svg>';

      const result = DomSanitizerService.sanitize(nestedSvg);

      expect(result.errors).to.include('excessive-nesting');
    });
  });

  describe('safeHtmlUriRegexp', function () {
    it('should allow expected safe absolute and relative URLs', function () {
      expect(safeHtmlUriRegexp.test('https://example.org/path')).to.equal(true);
      expect(safeHtmlUriRegexp.test('http://example.org/path')).to.equal(true);
      expect(safeHtmlUriRegexp.test('ftp://example.org/file')).to.equal(true);
      expect(safeHtmlUriRegexp.test('ftps://example.org/file')).to.equal(true);
      expect(safeHtmlUriRegexp.test('mailto:test@example.org')).to.equal(true);
      expect(safeHtmlUriRegexp.test('tel:+61123456789')).to.equal(true);
      expect(safeHtmlUriRegexp.test('/relative/path')).to.equal(true);
      expect(safeHtmlUriRegexp.test('../relative/path')).to.equal(true);
    });

    it('should block scriptable or embedded-data protocols', function () {
      expect(safeHtmlUriRegexp.test('javascript:alert(1)')).to.equal(false);
      expect(safeHtmlUriRegexp.test('data:text/html,<script>alert(1)</script>')).to.equal(false);
    });
  });

  describe('safeSvgUriRegexp', function () {
    it('should allow complete fragment and relative references', function () {
      expect(safeSvgUriRegexp.test('#mark')).to.equal(true);
      expect(safeSvgUriRegexp.test('images/logo.svg')).to.equal(true);
      expect(safeSvgUriRegexp.test('images/logo.svg?version=1#mark')).to.equal(true);
      expect(safeSvgUriRegexp.test('./images/logo.svg')).to.equal(true);
      expect(safeSvgUriRegexp.test('../images/logo.svg')).to.equal(true);
      expect(safeSvgUriRegexp.test('/images/logo.svg')).to.equal(true);
    });

    it('should reject absolute schemes and protocol-relative references without partial matches', function () {
      ['mailto:user@example.org', 'https://example.org/logo.svg', '//example.org/logo.svg'].forEach(reference => {
        expect(safeSvgUriRegexp.test(reference)).to.equal(false);
      });
    });
  });
});
