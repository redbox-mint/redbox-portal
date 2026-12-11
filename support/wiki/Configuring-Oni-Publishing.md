# Configuring Oni Publishing

Oni publishing is configured per brand through the `oniPublishing` app-config key.
`OniService` no longer reads `sails.config.datapubs`.

## Storage

OCFL writes use `StorageManagerService` disks. Configure S3 credentials in
`sails.config.storage.disks`, then reference the disk from `oniPublishing`.

```js
storage: {
  disks: {
    oniPublic: {
      driver: 's3',
      config: {
        bucket: 'research-data-ocfl',
        region: 'ap-southeast-2',
        endpoint: 'https://s3.example.edu',
        forcePathStyle: true,
        visibility: 'private'
      }
    }
  }
}
```

```js
oniPublishing: {
  enabled: true,
  defaultSite: 'public',
  sites: {
    public: {
      enabled: true,
      label: 'Public OCFL',
      publicUrl: 'https://data.example.edu/publication',
      useCleanUrl: false,
      storage: {
        driver: 'flydrive',
        diskName: 'oniPublic',
        prefix: 'ocfl/public',
        rootPath: '/ocfl/public',
        workspacePath: '/ocfl-work/public',
        tempDir: '/tmp/oni-public',
        keyEncoding: 'flydrive'
      },
      ingestion: {
        enabled: true,
        apiUrl: 'https://oni-api.example.edu/api',
        adminToken: process.env.ONI_ADMIN_TOKEN,
        forceReindex: false,
        pollIntervalMs: 500,
        timeoutMs: 120000
      }
    }
  }
}
```

When `ingestion.enabled` is true, ReDBox asks Oni to rebuild its structural and
search indexes after the OCFL write completes. The publication only succeeds
after both indexes report at least one indexed item. The admin token is used as
a bearer token and is never included in IntegrationAudit request summaries.
Leave `forceReindex` disabled for normal publications. Enable it only when Oni
requires a complete rebuild of both its structural and search indexes.

If ingestion fails after the OCFL write, ReDBox retains the citation URL and
records the partial failure for operators. Retry the publication through the
normal operator action with `forceRun: true`; the OCFL object is written using
`REPLACE`, so retrying safely replaces the incomplete version before ingestion
runs again.

## Publication safety

Oni publishes attachments and URLs only when their information security
classification (`isc`) is `public`. This applies even when
`selection.attachmentMode` is `all`. Keep `selection.allowUnclassified` at
its default of `false` for forms that use classification. Sites whose forms
do not collect classifications can explicitly set it to `true` to include
locations with an absent or null `isc`. Restricted locations remain excluded.

## Migration

Keep the encoding used by the existing repository. The default
`storage.keyEncoding` is `flydrive` for repositories with a
`0%3Docfl_1.1` marker. Set it to `raw` for a `0=ocfl_1.1` marker.
Changing this option does not migrate stored objects.

To enable the optional legacy outputs, merge these fields into
`oniPublishing.metadata`.

```js
{
  writeLegacyJsonld: true,
  htmlPreviewFilename: 'ro-crate-preview.html',
  datapubFilename: 'datapub.json'
}
```

The next publication adds missing descriptors and previews to the existing
root collection, preserving its published metadata and unrelated files.
The snapshot applies only to datasets. Use distinct relative paths for each
output and attachment. A file cannot also serve as a directory.

Move existing `datapubs.rootCollection`, `datapubs.metadata`, and `datapubs.sites`
values into `oniPublishing` and update the following field names.

- `sites.<name>.url` -> `sites.<name>.publicUrl`
- `sites.<name>.dir` -> `sites.<name>.storage` when using Flydrive. `storage` is an object, not the old path string: set `driver`, `diskName`, `rootPath`, `workspacePath`, optional `prefix`, and optional `keyEncoding`; see the full Flydrive example above.
- `metadata.jsonld_filename` -> `metadata.jsonldFilename`
- `metadata.DEFAULT_IRI_PREFS` -> `metadata.defaultIriPrefs`
- `metadata.html_filename` -> `metadata.htmlPreviewFilename`
- `metadata.datapub_json` -> `metadata.datapubFilename`

Legacy `metadata.identifier_namespace`, `metadata.render_script`, and
`metadata.related_works` are no longer used. Configure related works,
funders, and subjects through `mapping.graphEntities`.
