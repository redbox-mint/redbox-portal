import { expect } from 'chai';
import { BrandingDelivery } from '../../src/http/express/brandingDelivery';
import { static_assets } from '../../src/config/static_assets.config';

describe('Branding logo delivery', () => {
  const artwork = { ...static_assets };
  beforeEach(() => { Object.assign(artwork, static_assets); });
  async function render(logo?: object, bytes: Buffer | null = null) {
    const delivery = new BrandingDelivery({
      apiConfiguration: {}, staticAssets: artwork,
      repository: () => ({ getBrand: async () => ({ name: 'default', logo }) }),
      logos: { getBinaryAsync: async () => bytes },
      sendAsset: (response: { sendFile(file: string): void }, file: string) => response.sendFile('/portal/assets/' + file),
    } as unknown as ConstructorParameters<typeof BrandingDelivery>[0]);
    const result = { type: '', file: '', body: null as Buffer | null, headers: {} as Record<string, string> };
    const res = {
      contentType: (value: string) => { result.type = value; },
      sendFile: (file: string) => { result.file = file; },
      set: (key: string, value: string) => { result.headers[key] = value; },
      send: (body: Buffer) => { result.body = body; },
    };
    await delivery.renderImage({ params: { branding: 'default' }, headers: {} } as any, res as any);
    return result;
  }

  it('serves the SVG with its MIME type through the unchanged branding endpoint', async () => {
    const result = await render();
    expect(result.file).to.equal('/portal/assets/images/logo.svg');
    expect(result.type).to.equal('image/svg+xml');
  });

  it('retains deployment-specific static artwork and its MIME type', async () => {
    Object.assign(artwork, { logoName: 'institution.png', imageType: 'image/png' });
    const result = await render();
    expect(result.file).to.equal('/portal/assets/images/institution.png');
    expect(result.type).to.equal('image/png');
  });

  it('retains uploaded logos, MIME types and cache policy', async () => {
    for (const contentType of ['image/png', 'image/svg+xml']) {
      const bytes = Buffer.from('stored custom artwork');
      const result = await render({ storageKey: 'custom-logo', contentType }, bytes);
      expect(result.body).to.equal(bytes);
      expect(result.file).to.equal('');
      expect(result.type).to.equal(contentType);
      expect(result.headers['Cache-Control']).to.equal('public, max-age=3600');
      expect(result.headers.ETag).to.match(/^W\/"logo-/);
    }
  });

  it('falls back to the vector default if uploaded bytes are unavailable', async () => {
    const result = await render({ storageKey: 'missing-logo', contentType: 'image/png' });
    expect(result.file).to.equal('/portal/assets/images/logo.svg');
    expect(result.type).to.equal('image/svg+xml');
  });

  it('keeps legacy uploaded PNGs without MIME metadata independent of the SVG default', async () => {
    const bytes = Buffer.from('legacy PNG bytes');
    const result = await render({ gridFsId: 'legacy-logo' }, bytes);
    expect(result.body).to.equal(bytes);
    expect(result.type).to.equal('image/png');
  });

});
