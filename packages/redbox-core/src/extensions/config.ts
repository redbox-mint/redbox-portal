/** Pure configuration helpers; reuse the existing implementation without the legacy barrel. */
export { createDefaultBinding, type DoiPublishingConfigData } from '../configmodels/DoiPublishing.js';
export { Services as BrandingThemeServices } from '../branding/BrandingThemeCss.js';
export { buildDoiPayload } from '../services/doi-v2/payload.js';
