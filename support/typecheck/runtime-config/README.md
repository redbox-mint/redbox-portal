# Public runtime configuration types

From the repository root, run `npm run compile:core` followed by
`npm run test:config-types`. Rebuild after changing any public declarations.
CircleCI checks the emitted packages in `generate-api-docs`.

The fixture imports the public entry points of `@researchdatabox/redbox-core`
and `@researchdatabox/sails-ng-common`. It checks valid configuration examples
and uses `@ts-expect-error` to catch types that accept invalid values.

| Contract | Runtime use |
| --- | --- |
| `BrandAuthAafConfig.loginUrl` | The AAF login template uses this optional string as the authentication request URL. |
| `BrandAuthOidcConfig.claimMappingOptions.usernameToLowercase` | The authentication account service lowercases the mapped username when this option is true. |
| `SolrPreIndexConfig.jsonString` | The Solr service serialises each source path to its destination, defaulting to the source path. |
| `I18nNextInitConfig.defaultNS` | The translation service forwards the string, namespace list or `false` to i18next. |
| `ReusableFormDefinitions` | The form override logic expands named reusable placeholders, including nested definitions and local overrides. |
