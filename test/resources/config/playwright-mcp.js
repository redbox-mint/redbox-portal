// Only the disposable Playwright portal opts its default brand into setup.
// Leave OAuth incomplete so the page can report readiness without an external issuer.
module.exports = {
  brandingConfigurationDefaults: {
    mcp: { enabled: true, brand: 'default' },
  },
};
