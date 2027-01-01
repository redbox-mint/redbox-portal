# Configuring Figshare Publishing

This guide explains the Figshare publishing AppConfig screen at:

`http://localhost:1500/default/rdmp/admin/appconfig/edit/figsharePublishing`

It is written for administrators and implementers who need to configure how Redbox publishes records to Figshare.

For durable worker processing, migration, impersonation and recovery, see [Queued Figshare synchronisation](Figshare-Queued-Synchronisation.md).

## Before You Start

- You need an admin login for the portal.
- The screen is available under **Admin → Integrations → Figshare publishing**.
- Changes are stored as brand AppConfig. Review the separate publishing, processing and administration settings below.
- Do not store raw production API tokens in git. The service supports environment variable references such as `$FIGSHARE_TOKEN`.

## What The Screen Looks Like

Top of the page:

![Figshare publishing app config top](images/figshare/figshare-appconfig-top.png)

Middle of the page:

![Figshare publishing app config middle](images/figshare/figshare-appconfig-middle.png)

Lower section of the page:

![Figshare publishing app config bottom](images/figshare/figshare-appconfig-bottom.png)

## How To Read This Form

The page is a schema-driven admin form. A few UI patterns repeat throughout:

- Checkboxes turn features on or off.
- Text boxes usually expect either a URL, a record path, or a queue delay string.
- Number fields are used for ids, timeouts, and retry values.
- Dropdowns choose a mode or strategy.
- `+` buttons add rows to list fields.
- `x` buttons remove a row from a list field.
- Binding editors show three inputs:
  - a binding type: `path`, `handlebars`, or `jsonata`
  - a main value: record path, template, or expression
  - an optional default value

## Section-by-Section Reference

### Enabled

| Option | What it means |
|---|---|
| `Enabled` | Enables publishing configuration for this brand. Leave it on for live administration checks during a worker pause. |
| `processing.enabled` | Enables new source intents and background processing when publishing is enabled. Defaults to false. |
| `Enable Figshare administration for this brand` | `administrationEnabled` opens the [dashboard, record controls and administration API](Figshare-Queued-Synchronisation.md#enable-the-administration-page) independently of processing. Defaults to false. |

### Connection

Use this section to tell Redbox how to talk to Figshare.

| Option | What it means | Typical value |
|---|---|---|
| `Base URL` | The Figshare API base URL used for account/article API calls. | Your Figshare API endpoint |
| `Front End URL` | The public Figshare site URL used to build user-facing article links written back into the record. | Your Figshare UI base URL |
| `API Token` | Token used in the `Authorization: token ...` header. Supports raw values or environment variable references like `$FIGSHARE_TOKEN`. | `$FIGSHARE_TOKEN` |
| `Request Timeout (ms)` | Default timeout for requests when no operation-specific timeout is used. | `30000` |

#### Operation Timeouts

| Option | What it means |
|---|---|
| `Metadata Timeout (ms)` | Timeout for create/update/get article and license lookup requests. |
| `Upload Init Timeout (ms)` | Timeout for upload initialization, upload descriptor, and upload completion calls. |
| `Upload Part Timeout (ms)` | Timeout for each binary upload chunk. |
| `Publish Timeout (ms)` | Timeout for the publish API call. |

#### Retry Policy

| Option | What it means |
|---|---|
| `Max Attempts` | Maximum attempts for retryable requests. |
| `Base Delay (ms)` | Initial retry delay before backoff is applied. |
| `Max Delay (ms)` | Maximum delay once exponential backoff grows. |
| `Retry On Status Codes` | HTTP status codes that should be retried. The default list is suitable for transient failures such as rate limits and upstream outages. |
| `Retry On Methods` | HTTP verbs that are safe to retry. The current default is `get`, `put`, and `delete`. |

Recommendation:

- Keep `POST` out of retry methods unless you are certain the target endpoint is idempotent in your deployment.

### Article

This section controls how Redbox creates and publishes the Figshare article itself.

| Option | What it means |
|---|---|
| `Item Type` | Figshare item type to create, such as `dataset`, `figure`, `paper`, or `code`. |
| `Group ID` | Optional Figshare group id. Leave blank if not needed. |
| `Publish Mode` | Controls when the article is published. `immediate` and `afterUploadsComplete` publish in the durable worker after confirmed uploads; `manual` never auto-publishes. |
| `Republish On Metadata Change` | Allows already-published records to republish when metadata changes. |
| `Republish On Asset Change` | Allows already-published records to republish when assets change. |

#### Curation Lock

| Option | What it means |
|---|---|
| `Enabled` | Turns curation-lock protection on. |
| `Status Field` | Name of the Figshare article field to inspect, for example `status`. |
| `Target Value` | Value that blocks all remote mutations when curation lock is enabled, for example `public`. |

Use curation lock when you want Redbox to stop updating an article once it reaches a curated/public state in Figshare.

### Record

These settings tell Redbox where to store figshare-related state inside a record.

| Option | What it means |
|---|---|
| `Article ID Path` | Record path where the Figshare article id is stored. |
| `Data Locations Path` | Path to the record's file/link array used for asset sync. |
| `Status Path` | Path where sync status such as `syncing`, `published`, or `failed` is written. |
| `Error Path` | Path where the last error message is stored. |
| `Sync State Path` | Legacy state projection path; authoritative state is now in FigshareSync. |
| `All Files Uploaded Path` | Optional path that is set to `yes` after uploaded Redbox attachments have been replaced with Figshare URLs. |

Defaults shown in the current screen:

- `metadata.figshare_article_id`
- `metadata.figshare_article_location`
- `metadata.dataLocations`
- `metadata.figshareStatus`
- `metadata.figshareError`
- `metadata.figshareSyncState`

### Selection

This section decides which `dataLocations` entries are sent to Figshare.

| Option | What it means |
|---|---|
| `Attachment Mode` | `selectedOnly` publishes only attachment entries marked as selected. `all` publishes every attachment entry. |
| `URL Mode` | `selectedOnly` publishes only selected URL entries. `all` publishes every URL entry. |
| `Selected Flag Path` | Property name on each `dataLocations` row that is treated as the selection flag. The default is `selected`. |

Recommendation:

- Use `selectedOnly` unless every `dataLocations` entry should always be published.

### Authors

This section controls how record contributors are turned into Figshare authors.

| Option | What it means |
|---|---|
| `Unique By` | De-duplicates contributors by `email`, `orcid`, `username`, or not at all. |
| `External Name Field` | Fallback contributor field used when a Figshare institution account match is not found. |
| `Max Inline Authors` | Maximum number of authors to send in the payload. |
| `Lookup Rules` | Ordered rules used to search Figshare institution accounts. The first successful match wins. |
| `Contributor Paths` | Record paths that are scanned for contributor-like objects. |
| `Email Transform -> Prefix` | Optional prefix added to the local part before lookup. |
| `Email Transform -> Domain Override` | Optional domain rewrite used before email-based lookup. |

Practical behavior:

- Redbox scans all configured contributor paths.
- It de-duplicates contributors based on `Unique By`.
- It tries each lookup rule against Figshare institution accounts.
- If no institution account is found, it falls back to an inline author name.

### Metadata

This section maps record metadata into the Figshare article payload.

| Option | What it means |
|---|---|
| `Title` | Binding for the Figshare article title. Must resolve to a non-empty value. |
| `Description` | Binding for the article description. Must resolve to a non-empty value. |
| `Keywords` | Binding for the keywords payload. |
| `Funding` | Optional funding text or structured value. |
| `License` | Binding and matching strategy used to resolve a Figshare license value. |
| `Categories Binding` | Binding that supplies the article's categories. See [Categories](#categories). |
| `Related Resource` | Optional title and identifier bindings written to `related_materials`; bindings may resolve to a single value or a repeater array such as related data publications. |
| `Custom Fields` | Extra Figshare custom fields with optional validation. |

#### Binding Types

| Type | Best used for |
|---|---|
| `path` | Straight record-path reads such as `metadata.title` |
| `handlebars` | String templating from multiple source values |
| `jsonata` | More complex expression-based mapping and transformation |
| `crosswalk` | Translating record codes through an approved Figshare vocabulary crosswalk |

`crosswalk` is offered on Figshare bindings only — DOI publishing reuses the same editor
widget and never shows it.

#### The `crosswalk` Binding Type

A crosswalk binding is a *transform*, so unlike the other three it carries its own inner
binding to supply the input codes:

| Field | What it means |
|---|---|
| `Source Binding` | A nested `path`, `handlebars` or `jsonata` binding that reads the codes from the record. Crosswalk bindings cannot be nested inside one another. |
| `Source Vocabulary` | The **editable local clone**, not the read-only Figshare mirror. Codes are matched against exactly this vocabulary's entries. |
| `Approved Figshare Crosswalk` | Only approved crosswalks for this brand whose local side is the vocabulary above are offered. Publishing always reads the *approved* revision — a working revision is never consulted. |
| `Output` | What each resolved mapping emits: `categoryId`, `label`, or `sourceId`. |

Codes are matched against each local entry's value or its identifier, after stripping any
URI prefix and query string — so `https://linked.data.gov.au/def/anzsrc-for/2020/300201`,
`300201`, and an object with `notation: "300201"` all match the same entry. The matcher does
**not** fall back to label text.

Output modes:

| Output | Emits | Typical use |
|---|---|---|
| `categoryId` | The numeric Figshare category id | The `Categories Binding` — this is the only output it accepts |
| `label` | The mirrored Figshare category label | `Keywords` or a custom field |
| `sourceId` | The Figshare category source id | A custom field needing the stable upstream id |

Because a crosswalk is just a binding kind, any Figshare binding can use one — keywords, a
custom field, or an author lookup rule — not only categories.

Crosswalk resolution **fails closed**. Publishing errors rather than falling back to the
mapping table when the crosswalk has no approved revision, maps a different local vocabulary
than the one selected, or sits behind an archived Figshare source. Mappings pointing at
categories Figshare has since retired are dropped, and whether that is fatal is controlled by
`Allow Unmapped Categories`.

#### License Matching

| Option | What it means |
|---|---|
| `urlContains` | Matches the configured value against license URL, name, or value by substring |
| `nameExact` | Requires an exact case-insensitive license name match |
| `valueExact` | Requires an exact match to the Figshare license value or id |
| `Required` | Prevents sync when no matching license can be resolved |

#### Custom Field Validations

| Validation | Effect |
|---|---|
| `required` | Value must not be empty |
| `maxLength` | String must be shorter than the configured maximum |
| `url` | Value must look like `http://` or `https://` |
| `doi` | Value must look like a DOI starting with `10.` |

### Categories

Which record field feeds the article's categories, and how those codes are translated, are
both configured on **Metadata → Categories Binding**. This section only holds the fallback
mapping table and the unmapped-category policy.

| Option | What it means |
|---|---|
| `Mapping Table` | Used when the categories binding is *not* a crosswalk. Each row maps a local source code to a Figshare category id. |
| `Allow Unmapped Categories` | If off, a record with categories but no valid mapping fails validation. If on, unmapped categories are ignored. Applies to both resolution routes. |

There are two ways to resolve categories, chosen by the **type of the Categories Binding**:

- **Mapping table** — the binding is a `path`, `handlebars` or `jsonata` binding that reads
  codes from the record, and each code is looked up in the `Mapping Table` below. Use
  `Add Row` to create mappings such as source code `0299` → Figshare category id `12345`.
  Codes are compared case-sensitively.
- **Crosswalk** — the binding is a `crosswalk` binding, and codes are resolved through the
  approved revision of a Figshare vocabulary crosswalk. The mapping table is ignored and
  preserved. See [The `crosswalk` Binding Type](#the-crosswalk-binding-type).

A crosswalk used for categories must have its `Output` set to `categoryId`; the categories
payload needs numeric ids, and any other output is rejected with a validation error.

```json
"metadata": {
  "categories": {
    "source": {
      "kind": "crosswalk",
      "source": { "kind": "path", "path": "metadata.forCodes", "defaultValue": [] },
      "sourceVocabularyId": "<local vocabulary id>",
      "crosswalkId": "<approved crosswalk id>",
      "outputs": "categoryId"
    }
  }
}
```

> Earlier releases selected crosswalk resolution with `categories.resolutionMode`,
> `categories.sourceVocabularyId` and `categories.crosswalkId`. Those fields are gone; a
> migration rewrites existing configurations into the binding shape above on upgrade.

#### Bootstrapping a crosswalk for a new environment

Importing a Figshare taxonomy and building a crosswalk is normally done by hand in the
Figshare Vocabularies admin screen. For a new environment you can instead declare the imports
in `bootstrap-data/vocabularies/figshare-imports.json` and have them created during the application
startup, in the same spirit as `rva-imports.json`:

```json
{
  "imports": [
    {
      "scope": "public",
      "taxonomyId": "1",
      "localCloneName": "Figshare Categories (FOR)",
      "localCloneSlug": "figshare-categories-for",
      "crosswalkName": "ANZSRC FOR → Figshare categories"
    }
  ]
}
```

| Field | Required | What it means |
|---|---|---|
| `scope` | yes | `public` for the open catalogue, `account` for the authenticated one. `account` needs a configured API token. |
| `taxonomyId` | yes | The Figshare taxonomy to mirror. Discover the available ids on the import wizard's first step. |
| `localCloneName` | yes | Display name for the editable local vocabulary created alongside the read-only mirror. |
| `localCloneSlug` | no | Slug for that clone. Generated from the name when omitted. |
| `crosswalkName` | no | Name for the crosswalk. A `"<local vocab> → Figshare taxonomy <id>"` name is generated when omitted. |

Each entry produces three things: a read-only mirror vocabulary, an editable local clone, and
an **approved** identity crosswalk between them. This saves the import and approval work; it
does **not** configure publishing. Bootstrapping never writes to the application
configuration, so a freshly started environment still resolves categories through the mapping
table until an administrator sets up a crosswalk binding.

Behaviour to be aware of:

- **Runs once.** An entry whose Figshare source already exists for the brand is skipped, so a
  restart never re-syncs the mirror or disturbs crosswalks an administrator has since edited.
  Use the admin screen to re-sync.
- **Bootstrap errors.** A malformed file, an unreachable Figshare, or one bad entry is
  logged and skipped; the remaining entries still run.
- **Skipped when Figshare is not configured** for the default brand, which is the normal case
  for most deployments.
- Set `vocab.bootstrapFigshareImports: false` in config to disable the feature entirely.

You still have to select the crosswalk yourself, on **Metadata → Categories Binding**. A
crosswalk binding stores a database id, which is not stable across environments, so
bootstrapping creates the crosswalk but cannot wire it into the configuration for you. This is
what `crosswalkName` is for — give it a predictable name so it is easy to recognise in the
picker.

### Assets

This section controls file and URL handling.

| Option | What it means |
|---|---|
| `Enable Hosted Files` | Upload attachment-type `dataLocations` entries as hosted Figshare files. |
| `Enable Link Files` | Create link-only Figshare files from URL-type `dataLocations` entries. |

#### Staging

| Option | What it means |
|---|---|
| `Storage Disk` | StorageManager disk that staged attachments are written to. Defaults to `figshare-staging`. |
| `Storage Key Prefix` | Key prefix applied to staged objects on that disk. Defaults to `figshare/`. |
| `Cleanup Policy` | Legacy staging policy. The queued worker removes temporary staged copies after each attempt and retains source attachment bytes for reconciliation. |

Recommendation:

- Leave `Storage Disk` and `Storage Key Prefix` at their defaults unless staging needs its own volume or bucket.

### Embargo

This section maps record access-rights data onto Figshare embargo settings.

| Option | What it means |
|---|---|
| `Mode` | `none` disables embargo sync; `recordDriven` evaluates the bindings below. |
| `Force Sync` | Forces an embargo update even when the current article appears to match the desired state. |
| `Access Rights Binding` | Binding that resolves the Figshare `access_type` value. |
| `Full Embargo Until` | Binding for the embargo end date. |
| `File Embargo Until` | Present in config and UI for future or broader use; current embargo sync uses the article-level embargo date. |
| `Reason` | Binding for the embargo reason. |

### Queue

These values control delayed Agenda jobs.

| Option | What it means |
|---|---|
| `Publish After Upload Delay` | Delay string used before the `Figshare-PublishAfterUpload-Service` job is scheduled. |
| `Uploaded Files Cleanup Delay` | Delay string used before the `Figshare-UploadedFilesCleanup-Service` job is scheduled. |

Examples:

- `immediate`
- `in 2 minutes`
- `in 5 minutes`

### Workflow

This section is for optional follow-up workflow transitions once Figshare reaches a certain state.

| Option | What it means |
|---|---|
| `Transition Job -> Enabled` | Turns the scheduled workflow transition job on or off. |
| `Named Query` | Named query used to find candidate records. |
| `Target Step` | Workflow step that matching records should move to. |
| `Parameter Map` | Parameters passed to the named query. |
| `Figshare Target Field Key` | Figshare article field that must reach the target value. |
| `Figshare Target Field Value` | Expected value for the target field. |
| `Username` | User account that will perform the transition. |
| `User Type` | Required user type for the configured account. |

This is an advanced feature. Only enable it when:

- the named query is already tested
- the workflow step exists
- the configured user has edit permission on the matching records

### Write Back

This section controls what data is copied from Figshare back into the Redbox record.

| Option | What it means |
|---|---|
| `Article ID Target Path` | Destination path for the canonical Figshare article id. |
| `Article URL Target Paths` | Destination path or paths for public article URLs. |
| `Extra Fields` | Additional values copied from the Figshare article, publish result, or asset sync result into record fields. |

Typical defaults:

- `metadata.figshare_article_id`
- `metadata.figshare_article_location`

## Common Configuration Patterns

### Minimal working setup

Use this when you only need basic metadata publishing:

- turn `Enabled` on
- set `Base URL`
- set `Front End URL`
- set `API Token`
- confirm `Title`, `Description`, and `License` bindings resolve correctly
- leave `Publish Mode` as `afterUploadsComplete` or switch to `manual`
- configure the [source hooks](Figshare-Queued-Synchronisation.md#enablement-and-source-hooks) on the record type, with `validateFigshareRecord` before save and `wakeFigshareRecord` after save. Check that the test record and save meet the trigger and worker execution conditions
- complete the [worker cutover checks](Figshare-Queued-Synchronisation.md#cutover-and-rollback), including migration, database indexes, service identity and permissions. Confirm the dispatcher and compatible queue consumers are ready
- enable `figsharePublishing.processing.enabled` for the test brand, reload AppConfig by restarting all portal and worker processes, then verify an eligible test save reaches the worker. The administration flag is optional for publishing

### Publish selected attachments only

Use:

- `Selection -> Attachment Mode = selectedOnly`
- `Selection -> URL Mode = selectedOnly`
- `Assets -> Enable Hosted Files = on`
- `Assets -> Enable Link Files = off` if you do not want URL entries mirrored to Figshare

### Record-driven embargo sync

Use:

- `Embargo -> Mode = recordDriven`
- bind `Access Rights`, `Full Embargo Until`, and `Reason`
- keep `Force Sync = off` unless you need to push changes even when they look identical

### Safe token handling

Instead of pasting a real token into AppConfig, prefer:

- `API Token = $FIGSHARE_TOKEN`

Then provide the real token through environment management in the deployment platform.

## Troubleshooting

| Symptom | Likely cause | What to check |
|---|---|---|
| No new Figshare work appears after saving | Publishing or processing is off, or the save is ineligible | Check `figsharePublishing.enabled` and `figsharePublishing.processing.enabled` on every process. Verify the record type’s source hooks and trigger conditions. After enabling processing, make an eligible test save. Saves during a pause create no new intent. |
| Work stays queued | Dispatcher or worker unavailable, or processing blocked | Check the dispatcher, queue consumers, service identity, permissions and current hook execution conditions. Review [worker logs and pending work](Figshare-Queued-Synchronisation.md#monitoring-and-support). |
| Sync fails with a license error | License binding does not match a Figshare license | Check the license source binding and `Match By` strategy |
| Categories fail validation | No mapping exists for the record's category codes | Mapping-table mode: add rows in `Mapping Table`. Crosswalk mode: confirm the codes exist as entry values or identifiers in the source vocabulary. Either way, `Allow Unmapped Categories` relaxes it |
| Sync fails with `Figshare crosswalk category resolution failed` | The crosswalk is unusable, and resolution fails closed rather than falling back to the mapping table | Check the crosswalk has an approved revision, that its local side is the selected `Source Vocabulary`, and that its Figshare source is not archived |
| Sync fails with `Figshare crosswalk maps to categories removed upstream` | Mappings point at categories Figshare has retired | Re-sync the mirror and remap those entries, or turn on `Allow Unmapped Categories` to drop them with a warning |
| Sync fails with `must use the 'categoryId' output` | The Categories Binding's crosswalk emits labels or source ids | Set the binding's `Output` to `categoryId`; use `label`/`sourceId` crosswalks on keywords or custom fields instead |
| Attachments do not upload | Selection settings exclude them, or hosted files are disabled | Check `Attachment Mode`, `Selected Flag Path`, and `Enable Hosted Files` |
| Uploads fail on large files | The staging disk lacks space or the timeout is too small | Review the `Storage Disk` capacity and the upload timeouts |
| Article is not published automatically | `Publish Mode` is `manual`, or delayed publish has not run yet | Check `Publish Mode` and queue delay values |
| Record never transitions workflow | Transition job is disabled or target article state is never reached | Check `Workflow -> Transition Job` settings and the article field/value pair |

## Save Process

After editing:

1. Review the changed values carefully.
2. Click `SUBMIT`.
3. Test with a non-production record first.
4. Confirm the record receives:
   - a Figshare article id
   - a Figshare article URL
   - updated sync status fields

## Related Pages

- [Figshare Service Technical Guide](Figshare-Service-Technical-Guide.md)
- [Configuration Guide](Configuration-Guide.md)
- [User Guide](User-Guide.md)
