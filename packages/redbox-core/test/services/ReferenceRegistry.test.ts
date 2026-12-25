import assert from 'node:assert/strict';
import { noDomainResources, portalDomain } from '../../src/application/portal/domain';
import { Services as Brands } from '../../src/branding/Branding';
import { Services as Themes } from '../../src/branding/BrandingThemeCss';
import { Services as Sass } from '../../src/services/SassCompilerService';
import { brandingInput } from '../helpers/brandingInputs';
import { createDomainFixture } from './testHelper';

describe('Reference service host adapters', () => {
  it('binds inherited methods and hook overrides to the same instance', async () => {
    class Hook extends Brands.Branding {
      setAvailableForTest(names: string[]): void {
        this.availableBrandings = names;
      }
      override getAvailable() {
        return [...super.getAvailable(), 'hook'];
      }
    }
    const input = brandingInput(createDomainFixture());
    const plan = portalDomain(
      'branding', [], (options: typeof input) => new Brands.Branding(options), noDomainResources,
      (value): value is Brands.Branding => value instanceof Brands.Branding, () => input
    );
    const service = new Hook(input);
    service.setAvailableForTest(['fixture']);
    const selected = plan.bind({
      provider: 'fixture',
      declaration: {
        name: 'branding', replaces: true,
        create(options) {
          assert.equal(options, input);
          return { ...noDomainResources(), value: service };
        },
      },
    })();
    try {
      await selected.initialize();
      assert.equal(plan.get(), service);
      assert.deepEqual(plan.get().getAvailable(), ['fixture', 'hook']);
      service.setAvailableForTest(['updated']);
      assert.deepEqual(plan.get().getAvailable(), ['updated', 'hook']);
    } finally {
      await selected.close();
    }
    assert.throws(() => plan.get(), /unavailable/);

    // The compiler still exports detached compatibility methods.
    class CompilerHook extends Sass.SassCompiler {
      readonly marker = 'hook';
      override getAllowedVariableKeys() {
        return [...super.getAllowedVariableKeys(), this.marker];
      }
    }
    const theme = new Themes.BrandingThemeCss();
    const { getAllowedVariableKeys, convertToType } = new CompilerHook(theme).exports();
    assert.equal(typeof convertToType, 'function');
    assert.deepEqual((getAllowedVariableKeys as () => string[])(), [...theme.getAllowedVariableKeys(), 'hook']);
  });

  it('preserves the theme registry surface and supports an injected compiler theme', async () => {
    const theme = new Themes.BrandingThemeCss();
    assert.equal(typeof Reflect.get(theme, 'normalizeVariables'), 'function');
    assert.equal(typeof Reflect.get(theme, 'buildCompatibilityCss'), 'function');
    const compiler = new Sass.SassCompiler(theme);
    const registry = compiler.exports();
    assert.equal(typeof registry.convertToType, 'function');
    assert.deepEqual(await compiler.compile({}), theme.generate({}));
    assert.deepEqual(compiler.getAllowedVariableKeys(), theme.getAllowedVariableKeys());
    const variables = { '$primary-text-colour': '#ABC' };
    const validate = registry.validateVariables as typeof compiler.validateVariables;
    const compile = registry.compile as typeof compiler.compile;
    assert.deepEqual(validate(variables), { 'primary-text-color': '#aabbcc' });
    const result = await compile(validate(variables));
    assert.match(result.css, /--bs-btn-color: var\(--rb-primary-text-color\);/);
    assert.deepEqual(result, theme.generate({ 'primary-text-color': '#aabbcc' }));
  });
});
