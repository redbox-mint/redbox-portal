# Extension loading

V6 discovers installed packages through their explicit `redbox.extension` manifest
entry and public package export. The entry exports `registerRedboxExtension()`;
API2 registration returns an offline `RedboxExtensionV2` declaration. Native
awaited import supports CommonJS, ESM and top-level await.

```ts
import type { RedboxExtensionV2 } from '@researchdatabox/redbox-core/extensions';
export function registerRedboxExtension(): RedboxExtensionV2 {
  return { apiVersion: 2, config: {}, modules: [] };
}
```

Use `loadInstalledExtensionProvidersV2` and `resolveExtensionsV2` through the public
extensions entrypoint or the production `createPortalFastifyApplication` bootstrap.
API1 is rejected even for data-only hooks, with the package name, offending fields
and a link to the [migration guide](../specs/fastify-migration/extension-api2.md).
Import and registration must not open clients, listen, run work or acquire resources.

Declarations select module/controller factories, explicit routes, named scoped
hooks, fallbacks, migrations/bootstrap work, jobs, configuration, forms/workflows,
contributors and package-relative views/assets. The application supplies concrete
factory inputs; initialization acquires resources. There is no global service
lookup, generated shim registration or directory scan for callable actions.

Core has lowest precedence. `hookLoadPriority[0]` has highest precedence; unlisted
providers have deterministic package order. A replacement needs an existing owned
name and `replaces: true`. Resolve dependencies, scopes, collisions and cycles
before acquisition. Views/assets search highest precedence first. Only selected
factories construct instances. The application owns migrations, activation,
quiesce, drain and close.

## Replacing configuration fields

In an API2 extension's `config`, use `_dontMerge` to replace selected sibling
fields from lower-priority layers. For example, the following contribution
clears an inherited query map and leaves other vocabulary settings in place.

```ts
import type { RedboxExtensionV2 } from '@researchdatabox/redbox-core/extensions';

export const config: RedboxExtensionV2['config'] = {
  vocab: { _dontMerge: ['queries'], queries: {} }
};
```

Names are literal keys, including any dots. A missing or undefined sibling
keeps its previous value. Only arrays of names have an effect, and non-string
entries are ignored. The resolver removes the marker before validation. Later
layers can merge into the replacement normally. Each layer must still satisfy
the startup schema.

Ordinary arrays replace as a whole. Agenda jobs merge by name. Put
`_dontMerge: ['jobs']` on `agendaQueue` to replace all jobs, or
`_dontMerge: ['options']` on a job to replace its options.

### Extending authorization rules

An API2 extension can add bootstrap rules with its `config` declaration.

```js
{ auth: { rules: [{ path: '/:branding/:portal/ws/catalog(/*)', role: 'Researcher', can_update: true }] } }
```

Extension rules append after core rules in processing order. Exact duplicates
collapse even when object keys are ordered differently. A rule with different
flags or a different role remains independent. Adding a narrower grant cannot
revoke an earlier grant. Use `auth: { _dontMerge: ['rules'], rules: [...] }` to
replace the entire list. Later extensions may append again. Application,
environment and local arrays continue to replace the list.

The portal seeds rules for the default brand only when no stored path rules
exist. Existing installations retain their stored policies and need a separate
review of any desired grant changes.

To retire shims in an upgraded checkout, run the offline tool with a trusted manifest from the original generated output.

```sh
node support/migrations/retire-v5-shims.cjs /path/to/checkout /path/to/trusted-manifest.json
```

Review the dry-run results and rerun with `--apply` to delete exact digest matches. The tool preserves edited or custom files for conversion.

Bind named Fastify actions and scoped hooks with the [API2 migration guide](../specs/fastify-migration/extension-api2.md)
and [v6 generator](Redbox-Hook-Kit.md). See [controllers](Controllers-Architecture.md)
and [services](Services-Architecture.md) for supported application wiring.
