# Bedrock development example

Use an isolated [v6 development portal](../wiki/Development-Guide.md) with
the dev extension, its synthetic records and the normal session and datastore
configuration. The `generation` group uses MongoDB or PostgreSQL with migration
028. Prepare [storage and indexes](../wiki/Configuration-Guide.md#postgresql-repository-selection)
before enabling it.

Supply `DEV_ARTIFACT_KEY` through the development environment as a stable random
32-byte key encoded in hex or base64. The setting below references that variable.
Make the same key and AWS default credentials chain available to the worker.
Keep credentials outside the checkout. Run from the repository root with
the usual v6 configuration inputs.

```sh
export REDBOX_BOOTSTRAP_DATA_PATH="$PWD/support/resources/development/bootstrap-data"
export REDBOX_GENERATION_ENABLED=true
export REDBOX_GENERATION_ADAPTERS=bedrock,fake
export REDBOX_GENERATION_ARTIFACTS_ENCRYPTION_KEY_REF=env:DEV_ARTIFACT_KEY
export REDBOX_GENERATION_OUTBOUND_ALLOWED_HOSTS=bedrock-runtime.ap-southeast-2.amazonaws.com
node app.mjs
```

The [connection](../resources/development/bootstrap-data/generation/11-demo-bedrock-connection.json)
sets the region through the endpoint. Match the host allowlist if changing it.
The [demo profile](../resources/development/bootstrap-data/generation/40-research-activity-rdmp-profile.json)
initially uses the fake deployment. Verify that path first. To send synthetic
context to Bedrock, select the [Bedrock deployment](../resources/development/bootstrap-data/generation/21-demo-bedrock-deployment.json)
in a development profile and check the model and region are available to the
worker. Enabling the adapter alone leaves the profile unchanged.
