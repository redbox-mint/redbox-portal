import { Services as services } from '../CoreService.js';
import type * as BrandingThemeCssServiceModule from '../branding/BrandingThemeCss.js';

/**
 * SassCompilerService
 * Deprecated compatibility wrapper for variable CSS generation.
 */
export namespace Services {
  export class SassCompiler extends services.Core.Service {
    protected override _exportedMethods = ['getAllowedVariableKeys', 'normalizeHex', 'validateVariables', 'compile'];

    constructor(private readonly theme: BrandingThemeCssServiceModule.Services.BrandingThemeCss) {
      super();
    }

    getAllowedVariableKeys(): string[] {
      return this.theme.getAllowedVariableKeys();
    }

    normalizeHex(value: string): string {
      return this.theme.normalizeHex(value);
    }

    validateVariables(variables: Record<string, string>): Record<string, string> {
      return this.theme.validateVariables(variables);
    }

    async compile(variables: Record<string, string>): Promise<{ css: string; hash: string }> {
      return this.theme.generate(variables);
    }
  }
}
