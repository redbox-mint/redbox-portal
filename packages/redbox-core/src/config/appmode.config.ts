/**
 * App Mode Config Interface and Default Values
 * Auto-generated from config/appmode.js
 */

export interface AppModeConfig {
    bootstrapAlways: boolean;
    /** Require safe settings and access parity during a restored v4 lift. */
    portalUpgrade?: boolean;
    /** Refresh definitions in place on MongoDB and retain historical rows, overriding bootstrapAlways for these definitions. */
    refreshConfiguredDefinitions?: boolean;
    hidePlaceholderPages: boolean;
    features?: Record<string, unknown>;
    flags?: Record<string, unknown>;
}

export const appmode: AppModeConfig = {
    bootstrapAlways: true,
    hidePlaceholderPages: true
};
