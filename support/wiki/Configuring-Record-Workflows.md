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

Configure `workflowGuards` on the record type. The service checks `initialStages` on creation. When a `transitions` map is present, a move must be declared under its source and target stages. Creating directly in a different stage also requires the transition from the starting stage. Ordinary edits use the current stage's `saves` rule when one is configured.

The service checks stage permissions and brand-scoped roles before running pre-save hooks. It evaluates each rule's metadata condition against the final candidate after pre-save hooks, validation and cleanup. This also applies to transitions requested by synchronous post-save hooks. A condition can still reject the save at that point. Keep external side effects out of pre-save hooks if they depend on the save succeeding.

When `managedRoles` is configured, creation establishes the complete starting stage's view and edit roles. Each subsequent transition, including a target selected during creation, replaces only the listed roles using the target stage's grants. Other role grants and individual permissions persist. Create access discovery uses the same role calculation.

A synchronous `postSync` hook that writes metadata in the same stage continues the authorised save. The service does not reapply `saves` to this follow-up write. If the hook requests a different stage, the service checks the target's transition roles and the configured transition rule before persisting the change.

### Integration status

Use `integrationStatus.roles` on the record type to restrict access to the status endpoint by brand. The form's `technicalDetailRoles` setting only controls the technical panel. Anyone with endpoint access can read the returned details, including the starter when an action is configured.

With `integrationStatus.action` configured, the panel uses the latest attempt for each integration to decide what to display and when to poll. Technical details include the ten most recent attempts for the selected action plus the current attempt of any other matching integration.

### Deploying guards to existing record types

Rebootstrap record types whenever you add, change or remove `workflowGuards`, `deleteRoles` or `integrationStatus`. With `appmode.bootstrapAlways` disabled, startup reuses existing definitions for the brand. Changing the configuration files alone leaves the previous permissions in force.

1. Back up the database and reconcile local changes with the configuration for each affected brand. Bootstrap replaces the brand's record-type definitions and can also rebuild workflow steps, forms and dashboard definitions.
2. During a maintenance window, start one instance with the updated configuration and `appmode.bootstrapAlways` set to `true`. Wait for bootstrap to complete before starting other instances.
3. Verify the stored settings for each affected record type and brand. Test an allowed operation and a denied operation with accounts in that brand before reopening access.
4. Restore the deployment's usual `appmode.bootstrapAlways` setting for subsequent starts.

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
