ReDBox workflows manage the lifecycle of different record types, from creation to archiving. This guide details configuring workflow stages, customizing the researcher dashboard, and utilizing template imports for dynamic data presentation.

V6 configuration is explicit: put these section values in a deployment-owned data
module, select its absolute filename with `REDBOX_APPLICATION_CONFIG`, or return
them in a neutral extension declaration's `config`. See the [Configuration Guide](Configuration-Guide.md).
Section fragments below are merged into that object; files are never discovered
by their name or directory.

## Workflow Configuration Overview

Define the lifecycle stages for records, specifying settings for access control and associated forms to guide users through their data management processes.

### Configuring Workflows

Workflows are specified within the `configuration.workflow` object, mapping stages to each record type:

```javascript
module.exports.workflow = {
  "rdmp": {
    "draft": {
      config: {
        workflow: { stage: 'draft', stageLabel: 'Draft' },
        authorization: { viewRoles: ['Admin', 'Librarians'], editRoles: ['Admin', 'Librarians'] },
        form: 'default-1.0-draft'
      },
      starting: true
    }
    // Additional stages...
  },
  "dataRecord": {
    // Stages for dataRecord...
  },
  "dataPublication": {
    // Stages for dataPublication...
  }
  // Further record types...
};

```

**Key Components**:

- **`stage` and `stageLabel`**: Define the workflow stage and its user-friendly label.
- **`authorization`**: Dictates which roles can view or edit records in this stage.
- **`form`**: Specifies the form template used during this stage.
- **`starting`**: Indicates if this is the initial stage for the workflow.


**Best Practices**:
- Ensure stage labels are clear and consistent.
- Set access controls according to your institution's security policies.
- Select forms that match the data collection requirements for each stage.

## Record-type workflow guards

Use `recordtype.<type>.workflowGuards` to restrict the allowed initial stages, stage changes and ordinary edits. For example, a dataset can start as a draft and move to review only when a researcher has supplied a title.

```javascript
workflowGuards: {
  initialStages: ['draft'],
  transitions: {
    draft: {
      review: {
        roles: ['Researcher'],
        condition: "<%= metadata.title ? 'true' : '@title-required' %>"
      }
    }
  },
  saves: { review: { roles: ['Reviewer'] } },
  managedRoles: ['Researcher', 'Reviewer']
}
```

Once you supply a `transitions` map, declare every allowed source and destination pair. Use `true` to allow a pair without extra conditions. Creation in a different stage also needs a permitted transition from the starting stage. Stage `transitionRoles` still apply. Role checks use the active brand. Set `deleteRoles` on the record type to restrict deletion.

The service checks stage and role permissions before pre-save hooks. It evaluates conditions against the prepared candidate after hooks, validation and cleanup. Conditions receive `record`, `metadata`, `user` and `today`. Configure `record.calendarTimeZone` for calendar dates. Keep pre-save hooks free of external effects that require a successful save. A same-stage `postSync` write continues the authorised operation without repeating the save rule. A stage change requested by a hook must pass the transition checks.

With `managedRoles`, creation starts with the starting stage's complete view and edit grants. Moving to another stage replaces only the managed roles with that stage's grants. Other roles and individual permissions persist. Create access discovery uses the same calculation.

### Integration status

Use `integrationStatus.roles` on the record type to restrict who can read integration status in the brand. The form's `technicalDetailRoles` controls panel visibility. Anyone authorised for the endpoint can read its response. Set `integrationStatus.action` to limit results to a specific action.

### Refreshing stored definitions

When both `appmode.bootstrapAlways` and `appmode.refreshConfiguredDefinitions` are disabled, startup reuses existing definitions. To apply changes to a populated deployment, back up the database and reconcile any local edits first. On PostgreSQL apply the reference migrations through 031 before starting the new version.

Set `appmode.refreshConfiguredDefinitions` to `true` and leave `appmode.bootstrapAlways` disabled. Startup refreshes the brand's configured record types, stages and forms in place, including standalone forms. Each configured stage must reference a registered form with a component definitions array. Historical definitions remain available to existing records. Duplicate rows are consolidated and workflow links are repaired. Stored form editor overrides take precedence over registered defaults, so review those overrides separately.

After startup, check the stored definitions and test both allowed and denied actions in the affected brand. Leave refresh enabled to reconcile configuration on each startup, or disable it to reuse the stored definitions.

## Example: Data Publication Workflow

Here is an example workflow configuration for 'dataPublication', encompassing stages like 'Draft', 'Queued for Review', and 'Published':

```javascript
"dataPublication": {
  "draft": {
    config: {
      workflow: { stage: 'draft', stageLabel: 'Draft' },
      authorization: { viewRoles: ['Admin', 'Librarians'], editRoles: ['Admin', 'Librarians'] },
      form: 'dataPublication-1.0-draft'
    },
    starting: true
  },
  "queued": {
    // Configuration for 'Queued for Review' stage...
  },
  // Additional stages...
};
```

This structured approach streamlines the process from initial creation to the final publication, ensuring clarity and consistency at each step.

## Customizing Dashboard Tables (`dashboard.tableConfig`)

Enhance dashboard visibility and data access by customizing table layouts for different workflow stages:

```javascript
"dashboard": {
  "table": {
    "rowConfig": [
      // Column configurations...
    ]
  }
}
```

Tailor columns and data presentation to improve user experience according to specific workflow stage requirements.

### Default Table Layout

ReDBox uses a default layout if `dashboard.tableConfig` is not defined for a workflow stage. However, defining custom configurations enables more tailored data presentation for each stage.

### Leveraging Template Imports for Dynamic Data Display

Templates in `dashboard.tableConfig` use lodash's `_.template`, accessing predefined imports for flexible data presentation:

**Available Imports**:
- **`metadata`, `metaMetadata`, `workflow`**: Access different aspects of record data for dynamic content rendering.
- **`branding`, `rootContext`, `portal`**: Contextual information for constructing URLs and paths.
- **`translationService`**: Facilitates multilingual support within templates.
- **`oid`, `name`**: Essential for creating links and referencing records.

```html
<a href='/<%= rootContext %>/<%= branding %>/<%= portal %>/record/view/<%= oid %>'><%= metadata.title %></a>
```

**Best Practices**:
- Utilize imports to efficiently convey relevant information.
- Ensure template clarity, security, and proper rendering under all expected conditions.
- Conduct comprehensive testing to ensure templates function correctly and display data as intended.

### Best Practices for Dashboard Configuration
- Focus on relevant, stage-specific information for display.
- Maintain clear and accessible column titles and data formatting.
- Ensure user-friendly navigation and data interaction on the dashboard.

## Conclusion

Effectively configuring workflows, customizing dashboard displays, and using dynamic templates enhances ReDBox's utility in managing the research data lifecycle. Tailor these settings to align with your institution's workflows and user needs, facilitating a seamless experience. Regularly review and update configurations to ensure they continue to meet evolving data management requirements.