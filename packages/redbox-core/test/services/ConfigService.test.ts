import * as sinon from 'sinon';
import { z } from 'zod';
import * as brand from '../../src/configuration/brand';
import * as startup from '../../src/configuration/resolution';

describe('ConfigService', function() {
  let expect: Chai.ExpectStatic;
  let readBrand: sinon.SinonStub;
  let defaults: Record<string, unknown>;
  let legacy: Record<string, unknown>;

  before(async () => {
    expect = (await import('chai')).expect;
  });

  beforeEach(() => {
    readBrand = sinon.stub();
    defaults = { feature: { enabled: true } };
    legacy = {};
  });

  describe('getBrand', function() {
    it('should return config from brandingAware function when available', function() {
      readBrand.returns({
        feature: { customValue: true }
      });

      const result = brand.resolveBrandConfiguration('mybrand', 'feature', { defaultBrand: 'default', readBrand, defaults, legacy });

      expect(result).to.deep.equal({ customValue: true });
      expect(readBrand.calledWith('mybrand')).to.be.true;
    });

    it('should fallback to default brand when specific brand config not found', function() {
      readBrand.callsFake((brandName: string) => {
        if (brandName === 'default') {
          return { feature: { defaultValue: true } };
        }
        return {};
      });

      const result = brand.resolveBrandConfiguration('mybrand', 'feature', { defaultBrand: 'default', readBrand, defaults, legacy });

      expect(result).to.deep.equal({ defaultValue: true });
    });

    it('should fallback to brandingConfigurationDefaults when no brand-specific config', function() {
      readBrand.returns({});

      const result = brand.resolveBrandConfiguration('mybrand', 'feature', { defaultBrand: 'default', readBrand, defaults, legacy });

      expect(result).to.deep.equal({ enabled: true });
    });

    it('should return undefined when no config found anywhere', function() {
      readBrand.returns({});
      defaults = {};

      const result = brand.resolveBrandConfiguration('mybrand', 'nonexistent', { defaultBrand: 'default', readBrand, defaults, legacy });

      expect(result).to.be.undefined;
    });

    it('should handle legacy config structure', function() {
      readBrand.returns({});
      defaults = {};
      legacy.feature = {
        mybrand: { legacyValue: true },
        default: { defaultLegacy: true }
      };

      const result = brand.resolveBrandConfiguration('mybrand', 'feature', { defaultBrand: 'default', readBrand, defaults, legacy });

      expect(result).to.deep.equal({ legacyValue: true });
    });

    it('should fallback to default brand in legacy config', function() {
      readBrand.returns({});
      defaults = {};
      legacy.feature = {
        default: { defaultLegacy: true }
      };

      const result = brand.resolveBrandConfiguration('mybrand', 'feature', { defaultBrand: 'default', readBrand, defaults, legacy });

      expect(result).to.deep.equal({ defaultLegacy: true });
    });
  });

  it('exports brand lookup and explicit extension configuration resolution', () => {
    expect(brand).to.have.property('resolveBrandConfiguration');
    expect(startup).to.have.property('resolveStartupConfiguration');
    expect(brand.resolveBrandConfiguration).to.be.a('function');
    expect(startup.resolveStartupConfiguration).to.be.a('function');

    const core = { source: 'core', values: { feature: { enabled: false, retained: true } } };
    const config = { feature: { enabled: true } };
    const resolved = startup.resolveStartupConfiguration({
      schema: z.object({ feature: z.object({ enabled: z.boolean(), retained: z.boolean() }) }),
      core,
      extensions: { providers: [{ name: 'example', root: __dirname, declaration: { apiVersion: 1, config } }] },
    });
    expect(resolved.feature).to.deep.equal({ enabled: true, retained: true });
    expect(core.values.feature.enabled).to.equal(false);
    expect(config).to.deep.equal({ feature: { enabled: true } });
  });
});
