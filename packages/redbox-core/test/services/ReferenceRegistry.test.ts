import assert from 'node:assert/strict';
import { Services as Brands } from '../../src/services/BrandingService';
import { Services as Themes } from '../../src/services/BrandingThemeCssService';
import { Services as Sass } from '../../src/services/SassCompilerService';
import { Services as Standalone } from '../../src/branding/BrandingThemeCss';

describe('Reference service host adapters', () => {
  it('binds inherited methods and hook overrides to the same instance', () => {
    class Hook extends Brands.Branding {
      constructor() {
        super();
        this.availableBrandings = ['fixture'];
      }
      override getAvailable() {
        return [...super.getAvailable(), 'hook'];
      }
    }
    const service = new Hook();
    const { getAvailable, convertToType } = service.exports();
    assert.equal(typeof convertToType, 'function');
    assert.deepEqual((getAvailable as () => string[])(), ['fixture', 'hook']);
  });

  it('preserves the theme registry surface and supports an injected compiler theme', async () => {
    const theme = new Standalone.BrandingThemeCss();
    const registry = new Themes.BrandingThemeCss().exports();
    assert.equal(typeof registry.normalizeVariables, 'function');
    assert.equal(typeof registry.buildCompatibilityCss, 'function');
    assert.equal(typeof registry.convertToType, 'function');
    const compiler = new Sass.SassCompiler(theme);
    assert.deepEqual(await compiler.compile({}), theme.generate({}));
    assert.deepEqual(compiler.getAllowedVariableKeys(), theme.getAllowedVariableKeys());
  });
});
