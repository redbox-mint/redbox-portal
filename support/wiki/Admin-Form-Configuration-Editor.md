# Admin Form Configuration Editor

Open **Admin → Form Configuration** to edit an installed form for the active brand. The form selector identifies the logical form name and whether the database configuration differs from the registered definition. The API also returns the record types and workflow stages that use the form, including hidden stages.

Use **Structure & Fields** to inspect or reorder fields, edit labels and visibility, and change save button actions. The outline accepts arrow keys, Home, and End. Alt+Up and Alt+Down move the selected component among its siblings. Use **Validation & Save Actions** to edit named operations and group membership. A mixed checkbox in the matrix means that only some of the field's validators belong to the group.

The **JSON** drawer edits the same draft as the workbench. **Diff** compares it with the loaded revision or registered default. The lint strip reports errors with their configuration locations. It can enable a form-ready expression automatically when the template is a literal validation-group change and has no browser dependency. Expressions that route browser events need a manual rewrite.

**Live Preview & Test** constructs the draft for the simulated role and mode and accepts sample record metadata. **Run validation operation** uses the server's record-validation resolver, including record-type and current-stage operation policy, rollout mode, conditional groups, validators, and rich-text handling. The blocking and advisory findings use the active locale where translations exist. Use **Sample JSON** for complex field values.

## Persistence and authority

The editor replaces the brand-specific form configuration in the existing database row. Save and Reset require the revision returned by the latest read. A stale revision returns HTTP 409. Workflow references keep the same form ID. Editor overrides survive automatic form bootstrap, including when `bootstrapAlways` is enabled. Reset restores the definition registered by the currently installed source and resumes normal bootstrap behavior. Database forms without a registered definition can be edited and have no reset target.

Form delivery reads the stored definition and the validation resolver constructs from that same definition. Record form and record-schema artifacts derive their identifiers from the effective configuration, so a change is picked up on subsequent reads without a process-local cache flush. Existing open record forms still use the record save path's form fingerprint and conflict handling.

The session routes used by the Angular app live under `/:branding/:portal/admin/form-config`. The corresponding bearer-capable routes live under `/:branding/:portal/api/form-config`. Both require Admin in the selected brand. Relative routes are:

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/forms` | List installed forms and component classes |
| GET | `/forms/:name` | Get the definition, revision, default, workflow usage, and translations |
| POST | `/forms/:name/validate` | Lint a draft |
| POST | `/forms/:name/draft-preview` | Prepare the draft for the record form app |
| POST | `/forms/:name/test` | Evaluate a validation operation against sample metadata |
| PUT | `/forms/:name/save` | Save a draft using its expected revision |
| POST | `/forms/:name/reset` | Restore the registered form using its expected revision |

## Implementation findings

- The installed form row is the runtime authority. The selector lists a registered form once the brand has an installed row. A form used by multiple stages has one configuration shared by those stages. Saved overrides also mask future changes to the registered definition until Reset.
- The server runs conditional validation groups over deterministic form-ready data. Browser event subscriptions and interaction history have no server equivalent. Lint catches the supported static cases. Use representative samples to check what a JSONata expression returns and which question-tree branches it reaches.
- Advisory membership comes from `SuggestedValidationSummaryComponent` and each field's validator configuration. It is independent of a save button's browser group list. A malformed advisory group, such as one that starts with all validators, must be corrected before the editor can save.
- Live Preview loads the record form app in Edit or View mode using the selected brand roles and sample answers. Changes in the frame update the sample for the validation simulator. The frame disables save, transition and delete. Fixed choice lists and checkbox trees read options from the brand's stored vocabularies. Typeahead and record lookups use labelled sample results. Record integrations, uploads and custom components are unavailable. Use Sample JSON to supply sample values for those fields.
- Preview snapshots live in memory on the server that creates them and expire after two minutes. Multi-server deployments need sticky sessions for the form editor so that the draft request and the iframe's snapshot requests go to the same server. If a snapshot is missing, the editor posts the current draft once more. Use Retry preview if the second attempt fails.
- The Structure tab edits the local reusable reference and overrides. The extension remains the authoring location for shared definitions.
- A validation test uses update semantics against the selected draft. The optional target stage tests the validation operation's target restriction. Production transitions can select the target stage's own form and run additional authorization, record schema, and hook logic.
- The editor validates a JSON snapshot through structural checks and ReDBox construction. Bootstrap's legacy serialization still converts dates to strings and serializes regular-expression objects as empty objects. Extension code and shared definitions remain separate from the installed JSON.
