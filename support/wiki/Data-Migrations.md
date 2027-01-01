# Data migrations

Data migrations transform existing documents during startup before default business bootstrap. Prisma contracts declare fields; index changes use the explicit [index preparation](Persistence-Index-Preparation.md) commands. Startup never synchronizes a schema or repairs data.

Run upgrades with one instance and writers stopped. There is no cross-instance migration-body lock or transaction: unique execution names do not make a body exactly once. Back up databases, binary objects, configuration and hooks at a consistent boundary. Make transformations idempotent and bounded; a failed body can leave earlier writes applied and startup halts.

## Registration and handlers

Generate a typed migration under `src/migrations/` in a v6 extension.

```bash
npx redbox-dev-tools --root /path/to/hook generate migration institution-update-config
```

Copy the printed import and export into the public extension entry point. Keep the `.js` import suffix when editing the TypeScript source. Add the imported object to the `migrations` array returned by `registerRedboxExtension()`. Prefix descriptions for new migrations with the package identity and preserve existing ledger names during conversion. Pending migrations run in lexical name order. The migration ledger records successful executions, and startup skips recorded names.

Define `run` with the inputs your migration needs. This example preserves the concrete input type with `satisfies ExtensionWork`.

```ts
import { getConfigurationRepositories, type PersistenceOwner } from '@researchdatabox/redbox-core';
import type { ExtensionWork } from '@researchdatabox/redbox-core/extensions';

export const migration = {
  name: '20261022T120000-institution-update-config',
  async run({ owner, brandId }: { owner: PersistenceOwner; brandId: string }) {
    const configs = getConfigurationRepositories(owner).appConfigs;
    const current = await configs.findForBrandAndKey(brandId, 'institution');
    const data = current?.configData;
    if (data && data.oldLabel !== undefined) {
      const { oldLabel, ...rest } = data;
      await configs.replaceForBrandAndKey(brandId, 'institution', { ...rest, label: oldLabel });
    }
  },
} satisfies ExtensionWork;
```

In the deployment, import the alias printed by the CLI from the installed hook's public entry point. For this example, use `import { migration20261022T120000_institution_update_config as migration } from 'redbox-hook-institution';` with your hook's package name and printed alias. Pass that migration and the institution's `brandId` to this wrapper for the `bindings.work` callback already supplied to `createPortalFastifyApplication`. The wrapper delegates existing migration and bootstrap declarations to that callback.

```ts
import type { PersistenceOwner } from '@researchdatabox/redbox-core';
import type { PortalApplicationOptions } from '@researchdatabox/redbox-core/portal';
import { bindExtensionWork } from '@researchdatabox/redbox-core/extensions';

type WorkBinding = NonNullable<NonNullable<PortalApplicationOptions['bindings']>['work']>;

export function withInstitutionMigration(
  existingWork: WorkBinding,
  brandId: string,
  migration: { readonly name: string; run(input: { owner: PersistenceOwner; brandId: string }): Promise<void> },
): WorkBinding {
  return (registration, owner) => {
    if (registration.provider === 'redbox-hook-institution' && registration.declaration.name === migration.name) {
      return bindExtensionWork(migration, { owner, brandId });
    }
    return existingWork(registration, owner);
  };
}
```

Set `work: withInstitutionMigration(existingWork, brandId, migration)` in the existing `bindings` object and keep the deployment's `http.bindings` and module bindings in place. `bindExtensionWork` defers the handler until startup runs the migration. Acquire repositories inside `run`, after persistence initialization.

Use public services for record writes so authorization, validation, revision/incarnation CAS, schema grants and lifecycle rules remain enforced. Declare institution extension fields in the appropriate Prisma contract. Missing optional reads may be null. Write only intentionally changed fields. See [institution migration](Persistence-Migration.md).

## Recovery and inspection

Use `getMigrationLedgerRepository(owner).executedNames()` for inspection. A successful ledger row follows the body, so reconcile partial effects before restarting an unrecorded body. Do not delete a ledger row to rerun a destructive operation. Operator-driven Umzug can invoke a `down` handler on an internal core migration. Recover extension work with a new forward migration or a restore from a consistent backup.

New data repair should normally be a new forward migration. Renaming/removing a hook does not remove historical execution names. Keep those records for audit. Never delete the permanent record identity ledger or reset Counter to reuse uncertain allocations.

GridFS remains a native byte store on app-owned pools. Raw Prisma or direct driver operations require a supported-model-API gap and a PostgreSQL rewrite-register entry under ADR 0004. Data transformations do not authorize changing MongoDB binary, FCV, topology, collation or uniqueness. See [recovery](Cache-Persistence-Recovery.md).
