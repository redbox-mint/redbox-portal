import { hostService } from './hostService';
import { Services as Owned } from '../branding/BrandingThemeCss';
export { BRAND_TYPEFACE_CSS_FAMILY, type BrandingThemeCssOptions } from '../branding/BrandingThemeCss';

export namespace Services {
  export class BrandingThemeCss extends hostService(Owned.BrandingThemeCss) {
    protected override _exportedMethods: string[] = [
      'getAllowedVariableKeys',
      'normalizeHex',
      'resolveToken',
      'normalizeVariables',
      'validateVariables',
      'getVariableValue',
      'buildRootCss',
      'buildCompatibilityCss',
      'generate',
      'buildTypefaceCss',
    ];
  }
}

declare global {
  let BrandingThemeCssService: Services.BrandingThemeCss;
}
