# Configuring Email Notifications

V6 configuration is explicit: put these section values in a deployment-owned data
module, select its absolute filename with `REDBOX_APPLICATION_CONFIG`, or return
them in a neutral extension declaration's `config`. See the [Configuration Guide](Configuration-Guide.md).
Section fragments below are merged into that object; files are never discovered
by their name or directory.

## Introduction

The ReDBox portal has a flexible email notification system that can be customised to your needs.

## Configuring Email Settings

The `emailnotification` section provides configuration properties relating to the sending of emails.

```
api
|
|- send
|
settings
|
|- enabled
|
|- from
|
|- templateDir
|
defaults
|
|- from
|
|- subject
|
|- format
|
templates
|
|- <template name>
    |
    |- subject
    |
    |- template
|
```
Where <> are property labels that are variables.

| Field            | Description                                                                                                                                                                              | Required | Example        |
|------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|----------|----------------|
| api/send    | The URL and HTTP method of the API endpoint to send emails (via ReDBox) | Yes      | N/A           |
| settings    | Section used to capture email notification settings  | Yes      | N/A           |
| settings/enabled    | Whether email notifications are enabled | Yes      | true         |
| settings/from    | The from address to use when sending emails | Yes      | noreply@redboxresearchdata.com.au         |
| settings/templateDir    | The template directory that contains the email template files | Yes      | views/emailTemplates/        |
| defaults   | Section used to capture default properties for emails (when not otherwise set) | Yes      | N/A          |
| defaults/from    | The default from address | Yes      | redbox@redboxresearchdata.com.au             |
| defaults/subject    | The default from email subject | Yes      | A notification from ReDBox         |
| defaults/format    | The email format, can either be in HTML or plain text | Yes      | html         |

### Example
```
api: {
  send: {method: 'post', url: "/api/v1/messaging/emailnotification"}
},
settings: {
  enabled: true,
  from: "noreply@redbox",
  templateDir: "views/emailTemplates/"
},
defaults: {
  from: "redbox@dev",
  subject: "ReDBox Notification",
  format: "html"
},
```

## Customising Email Templates

Both the subjects and the contents of email notifications can be customised via configuration and templates.

### Configuring email subjects and templates
The templates section of the `emailnotification` section contains configuration to customise the subject and template for an email notification.

```
<email-code>
|
|- subject
|
|- template
|
```

| Field            | Description                                                                                                                                                                              | Required | Example        |
|------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|----------|----------------|
| < email-code >    | The email code used by the application to find the configuration to trigger an email | Yes      | transferOwnerTo           |
| < email-code >/subject    | The email's subject, falling back to the configured default | No      | Ownership of DMP record/s has been transferred to you |
| < email-code >/template    | The template file (located in the directory specified in the settings/templateDir property) to use to render the contents, defaulting to the template ID | No      | transferOwnerTo |

### Example
```
templates: {
  transferOwnerTo: {subject: 'Ownership of DMP record/s has been transferred to you', template: 'transferOwnerTo'}
}
```

### Managing templates for a brand

See [Email template administration](Email-Template-Administration.md) for
the editor workflow, request bodies and revision conflict handling.

Sign in with the selected brand's Admin role and open **Admin → Email templates**.
The catalogue reads the supplied `.hbs` files in `settings.templateDir`. It creates
no database rows until an administrator saves a draft or publishes an override.
Use an absolute directory if the service starts outside the portal directory.

A draft belongs to one brand and template. Saving a draft leaves outgoing email
unchanged. Preview a record you can view or edit the sample data. The field
selector uses your record creation permissions for the selected workflow stage.
An integration alert has its own sample payload and field list.

Publishing replaces the live subject, body and format together. A changed
draft or live version produces a conflict. Reload and review the latest changes.
If another editor saves during publication, the newer draft remains available.
**Reset** returns to the supplied file and keeps the draft. **Restore** copies an
applied history version into a draft for review. Publish that draft to use it.
A changed default is flagged for review. The override continues to be used.

HTML is sanitised before preview and delivery. Use absolute HTTP or HTTPS links
and images. Links can also use `mailto:`. Plain text is delivered as text. The
preview frame is restricted to the current session, user and brand. A frame expires
after 60 seconds or four reads. Route preview and frame requests to the same
worker in a multi-worker deployment.

### Template context

Templates use Handlebars. For a record notification the display context includes
`oid`, record metadata, selected dates and workflow details, and the alias
`imports.record`. The template receives a `portal` object containing `appUrl`,
`brandUrl`, `brandName` and `portalName`. Use this example in a record template.

```hbs
<p>{{record.metadata.title}}</p>
{{#if record.viewUrl}}<a href="{{record.viewUrl}}">Open record</a>{{/if}}
```

The compatibility root `sailsConfig` contains `appUrl` and only the paths in
`emailnotification.settings.exposedConfigPaths`. Select public display values
individually. A selected object includes all its descendants. Keep credentials,
transport settings and authentication configuration out of the allowlist.

A hook that provides a display object such as `scuEmail` should include its
root name in `additionalContextRoots`. The hook must still supply the value.
Retain the response object when calling `super.buildFromTemplateAsync(name, data, response)`
so that the trusted brand and preview context reach the renderer.

```json
{
  "emailnotification": {
    "settings": {
      "exposedConfigPaths": ["appUrl"],
      "additionalContextRoots": ["scuEmail"],
      "maxSubjectBytes": 998,
      "maxBodyBytes": 1048576,
      "maxTemplateNesting": 64,
      "maxTemplateExpressions": 1024,
      "maxPreviewContextBytes": 262144,
      "historyMaxVersions": 50
    }
  }
}
```

All six numeric settings must be positive safe integers. Source and rendered
text use UTF-8 byte limits. A trusted notification configuration can opt into
related metadata with `relatedMetadata.relations`, using relation IDs defined
by the record type. Only readable records and their configured metadata fields
are eligible. An explicit `null` in notification options disables the template
default for that notification.

### Persistence and interrupted publication

The repository group is `emailTemplates`. MongoDB uses the application datastore.
For PostgreSQL apply migration `021-email-templates.sql` before selecting the
group. Include all six stores when moving providers. Keep the original IDs,
draft revision counters, history, lifecycle heads and reconciliation decisions
alongside the live and draft content. Apply the normal persistence index
preflight before starting writers.

For a maintenance operation, use the running application's
`portal.providers.emailTemplates`. Run `reportInvalidOverrides(brandId)` before
a policy change and `reportInconsistencies(brandId)` after an interrupted
publication. These checks return diagnostics without the template body.

If a reservation remains pending, stop and drain competing writers. Inspect
`reconcileTransition(brandId, templateId)` and check the live token, pending
version and history. For a missing history event, roll back the unused reservation.
Complete an already applied event. When the prior live state still matches and
history exists, choose whether to complete the recorded change or roll it back.
Pass the inspected version and the operator's identity to the maintenance call.

```ts
import type { PortalApplicationContext } from '@researchdatabox/redbox-core/portal';

export async function completeAfterDrainingWriters(
  portal: PortalApplicationContext,
  brandId: string,
  templateId: string,
  inspected: { version: number },
  operator: { id: string; name: string }
) {
  return portal.providers.emailTemplates.reconcileTransition(brandId, templateId, {
    action: 'complete',
    expectedVersion: inspected.version,
    writersQuiesced: true,
    actor: { id: operator.id, name: operator.name }
  });
}
```

Use `action: 'rollback'` for a rollback. The selected outcome is audited and
the version remains consumed. Repeat the inspection before resuming writers.

## Sending a template from a hook or service

Use the injected email service with a trusted brand for per-brand overrides.

```ts
import type { PortalApplicationContext } from '@researchdatabox/redbox-core/portal';

type Email = ReturnType<PortalApplicationContext['providers']['email']['get']>;

export function sendTest(email: Email, recipient: string, data: Record<string, unknown>, brand: { id: string }) {
  return email.sendTemplate(recipient, undefined, 'test', data, { brandId: brand.id });
}
```

Passing an explicit subject or format takes precedence over a saved override.
Calls without a trusted brand use the supplied files. The renderer ignores brand
selection in template data.

`email.sendTemplate(to, subject, template, data)` returns a
`Promise<{ success: boolean, msg: string }>` that resolves after template building
and delivery complete, with the successful `sendMessage` result. It rejects for
build or delivery errors, a non-200 template build status, or a delivery result
with `success: false`. A template build's `ex` is propagated when present;
otherwise the rejection describes the failed build status or delivery message.
When email is disabled, the existing successful “Email services disabled.” result
is preserved.

```typescript
import type { ILogger } from '@researchdatabox/redbox-core';
import type { PortalApplicationContext } from '@researchdatabox/redbox-core/portal';

type Email = ReturnType<PortalApplicationContext['providers']['email']['get']>;

export async function notify(email: Email, log: ILogger, to: string, subject: string, data: Record<string, unknown>) {
  try {
    const result = await email.sendTemplate(to, subject, 'my-template', data);
    log.info(result.msg);
  } catch (error) {
    log.error(error);
    throw error;
  }
}
```

The return value was previously `void`. Sending still starts immediately and
occurs once per call, including when older hooks ignore the return value.
Failures are also logged by the service so ignored returns do not cause unhandled
Promise rejections. Await or catch the returned Promise when the caller needs to
react to completion or failure. This helper does not change the separate
`sendRecordNotification` workflow.
