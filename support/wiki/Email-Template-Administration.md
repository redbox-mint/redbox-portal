# Email template administration

Sign in as a brand Admin and open `/:branding/:portal/admin/email-templates`.
The catalogue starts from supplied Handlebars files. Configure the template
directory, permitted context roots, size limits and delivery through
[Email notifications](Configuring-Email-Notifications.md#managing-templates-for-a-brand).

## Drafts, publication and defaults

1. Open a template and edit the subject, body and format. The brand shares one
   draft per template. Saving a draft leaves outgoing email unchanged.
2. Validate and preview using sample JSON or a record you can access. Check
   required values and guard optional fields with a Handlebars `if` block.
   Unknown roots and disallowed helpers can block publication. Schema warnings
   help identify missing fields without blocking a valid template.
3. Publish the reviewed draft to replace the brand's live override. If another
   editor changed the draft or live version, preserve your edits, reload and
   compare before retrying. A newer autosave survives publication.
4. **Reset** returns delivery to the supplied default and preserves the draft.
   **Restore** copies an applied publication into a draft. Review and publish
   it to change delivery. A reset event has no restorable body. Updated files
   do not replace a live override automatically.

## Browser requests

The [Fastify routes](../../packages/redbox-core/src/http/emailRoutes.ts) use
`/:branding/:portal/app/email-templates`. They require a current brand Admin
session. Send JSON and the session CSRF token for writes, validation and
preview. Responses are uncached. Use `GET /catalogue` for IDs, then
`GET /templates/:templateId` for editor state. The suffixes below are relative
to that template.

| Request | Body or result |
| --- | --- |
| PUT `/draft` | `content` and `expectedDraftRevision`. Use null for a new draft. |
| DELETE `/draft` | Current `expectedDraftRevision` |
| POST `/draft/from-default` or `/history/:version/restore` | `expectedDraftRevision`, including null if no draft exists |
| POST `/validate` | `content`, optionally `recordType` and `stage` for field diagnostics |
| POST `/preview` | `content` and `context` as a JSON-encoded string |
| POST `/publish` | Saved `expectedDraftRevision` and current `expectedLiveToken`. Use null for the token when no override exists. |
| POST `/reset` | Current `expectedLiveToken` from `live.token` |
| GET `/history` or `/history/:version` | List versions or inspect an event |

Example preview body for a record notification

```json
{
  "content": {"subject": "Plan updated", "body": "<p>{{record.metadata.title}}</p>", "format": "html"},
  "context": "{\"record\":{\"metadata\":{\"title\":\"Example plan\"}}}"
}
```

A stale revision returns 409. Read `error.code` and `diagnostics` on failure.
The [native request test](../../packages/redbox-core/test/http/fastify/EmailTemplateAdminMongo.test.ts)
shows the JSON sequence from draft through restore.

## Schema assistance and preview

At the base path use `GET /schema-targets` and
`GET /context-schema?recordType=rdmp&stage=draft&templateId=test`. Check
`precision` before relying on suggestions. Integration notifications have
their own payload, for example `GET /context-schema?templateId=integrationFailure`.
For a record, use `GET /preview-records?q=Example` then
`GET /preview-records/:oid/context?templateId=test`. Preview context is temporary.
Preview never sends mail.

Load the returned `frameUrl` in a sandboxed iframe. The sanitised document is
bound to the brand, user and session. It can load remote images and fonts.
Keep preview and frame requests on the same worker. Render again after a restart,
eviction, 60 seconds or four reads. An unavailable frame returns 404.

## Storage and interrupted publication

The `emailTemplates` group uses MongoDB by default or PostgreSQL with migration
021. Migrate live content, drafts, counters, history, heads and reconciliation
decisions together. For `INCOMPLETE_LIVE_TRANSITION` or `PUBLISHED_DRAFT_RETAINED`,
drain writers, back up the database and follow the
[maintenance procedure](Configuring-Email-Notifications.md#persistence-and-interrupted-publication)
using the database brand ID. Reconciliation is a service operation with no HTTP
route. Preserve the head and history. A rolled-back version stays consumed.
Before resuming writers, verify a null pending version, a consistent outcome
and an empty inconsistency report for that template.
