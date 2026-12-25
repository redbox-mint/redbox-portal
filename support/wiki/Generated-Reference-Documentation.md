# Generated Reference Documentation

ReDBox publishes a source-derived developer reference at:

https://redbox-mint.github.io/redbox-portal/

The generated site complements this wiki. Wiki pages explain architecture, workflows, and longer examples; generated pages report current supported hook contracts, form configuration properties, defaults, visitor and Angular wiring, source locations, and machine-readable schemas. The REST API remains an independently generated product composed under the same landing page.

## Local commands

Install the repository's pinned dependencies before generating documentation.

```bash
npm ci --ignore-scripts --strict-peer-deps
npm run docs:generate
npm run docs:serve
```

`docs:generate` writes the composed site to `.tmp/generated-docs-site`. If `npm run doc:api` has already populated `support/docs/generated/api`, those REST artifacts are copied beneath `.tmp/generated-docs-site/api`; otherwise the site contains a reminder page.

Use `npm run docs:audit` when only the advisory health artifacts are required. It writes:

- `.tmp/documentation-health/documentation-health.json`
- `.tmp/documentation-health/documentation-health.md`

Use `npm run docs:test` for lifecycle parsing and inheritance tests.

## Classification metadata

Only explicitly classified contracts are published as extension points. The extractor reads v6 declarations and owned domains directly; removed shim registries and controller base classes are not catalogue inputs. Add `@extensionPoint` to a supported owned domain, v6 extension/lifecycle protocol, form contract, or form component. Combine it with `@experimental` or `@deprecated` for those lifecycle states. Mark non-public contracts with `@internal`. Registered surfaces without a lifecycle tag appear as `unclassified` in the health report. Selected signatures remain visible for reference without acquiring extension status.

The `@extensionPoint` text should explain how hooks extend or replace the contract. Use `@remarks` for important caveats and canonical GitHub Wiki URLs in `@see` tags for longer guidance. Validated examples live in `support/documentation/examples` rather than source comments.

## Outputs

The site contains searchable HTML plus:

- `artifacts/catalogue.json`: versioned normalized catalogue for agents and tools.
- `artifacts/catalogue.md`: concise human-readable catalogue.
- `schemas/form-config.schema.json`: downloadable FormConfig JSON Schema.
- `api/`: independent REST API reference.

The generated form contract includes `FormConfig.validationOperations` and the
`SaveButtonComponent.operation` property. Its tested save-button example shows
how operation intent coexists with the legacy interactive group array. The
extension catalogue describes `RecordValidationService` through its public
`resolve`, `resolveContractContext` and `discoverOperations` methods. Telemetry
is private. The service exposes neither a metrics hook nor a bounded shadow
report. The REST
reference documents `?operation=` on create, metadata update, and workflow
transition routes plus the additive safe validation issue fields.

The catalogue keeps `RecordsService`, concurrency and validation telemetry
signatures in `recordReferences`. The unclassified page at `extensions/records.html`
documents these types and methods for inspection. They lack lifecycle
classification and carry no extension contract. The REST reference is expected to include `If-Match`, successful `ETag` headers,
form fingerprints, and the typed 409/412/428 response variants. Run both
`npm run validate:api-routes` and `npm run docs:audit` after changing these
contracts.

The REST reference also describes the named-query editor's target discovery,
field guidance, draft validation/description/preview and saved-query description
routes, plus the report-owned query description and report validation/preview
routes. Their descriptions distinguish advisory guidance from execution paths,
list server-owned preview limits/refusals and explain `deadlineEnforced` for
native record reads versus compatible saved custom queries. Regenerate the REST
reference with `npm run doc:api` before composing it with `npm run docs:generate`.

The TypeDoc reflection model is an internal intermediate under `.tmp/documentation-intermediate` and is not published.

## CI and publication

Branch and pull-request builds generate the documentation-health JSON and Markdown as CircleCI artifacts. Findings are advisory and do not fail the build. On `master`, CircleCI generates both documentation products, composes the complete site, records the source commit and generation timestamp, and publishes `.tmp/generated-docs-site` to `gh-pages` using the repository-pinned publishing dependency.

## Related-record resolution reference

After changing related-record contracts, generate the independent REST reference
**before** composing the site:

```bash
npm run validate:api-routes
npm run doc:api
npm run docs:generate
npm run docs:audit
```

The REST registry supplies the resolved GET and unsaved-reference refresh POST,
strict request bodies, safe status/result schemas and private/no-store responses.
The unclassified reference lists the related-metadata helper signatures
from `RecordsService`. Separately, the form schema derives `relatedDisplay` from current contracts.
`RelatedObjectDataComponent` is currently reported as unclassified (no lifecycle
tag), so its dedicated generated contract page and member documentation are not
published. Its implemented `relationId`/`required` configuration is documented in
the wiki recipe; regeneration alone does not repair that source classification gap. Internal bootstrap/view markers are not user
configuration. Runtime limits and deployment instructions remain in
[Configuring Related Records](Configuring-Related-Records.md), with
[form expressions and transient displays](Form-Configuration-Recipe-Populate-From-Related-Record.md)
and [consumer examples](Services-Architecture.md#related-record-consumers).

Generated output is evidence of the current source contracts, not a replacement
for runtime permission, transition or persistence tests. Health findings remain
advisory. Review any source documentation gaps in the health report; do not change
unrelated packages or mark untested runtime behavior complete during regeneration.
The named-query reference now includes source-discriminated definitions, scoped GraphQL
schema assistance, detached explorer preparation and signed breaking-update review.
Regenerate both REST and composed references when changing those contracts. The standard
Mocha CI runner typechecks the cold-bootstrap/restart fixtures before running any tests;
a lifecycle type error intentionally fails the run before Mocha.


## V6 retirement reference

Run both `npm run doc:api` and `npm run docs:generate` after changing public
transport or extension contracts, then `npm run docs:audit` and `npm run docs:test`.
The validated hook example declares Express handlers and supplies an
`ExtensionBindings['handler']` implementation for a `RedboxExtension`. The contributor example exports a
compiler for explicit binding. Review the declarations for offline factories,
routes, work and host integrations. `ApplicationModule` remains unclassified
and has no separate published extension contract.

The Express inventory uses an empty root context with Companion disabled and
includes implicit HEAD routes. The default policy resolver applies to manifest
actions with both controller and action identifiers. Other host route identities
alone establish no access policy. Check the independent REST reference separately.

Review the health report and record the source revision with each generation.
[Historical P8 evidence](../specs/sails-retirement/evidence-summary.md) does
not qualify a later build.

Operators/API clients must also review [all intentional v6 behavior changes](V6-Client-Compatibility.md).
Generated extension references do not replace the upgrade and recovery runbook.
