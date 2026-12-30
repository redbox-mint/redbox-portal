import { Ajv } from 'ajv';
import { ONI_PUBLISHING_SCHEMA } from './OniPublishing.js';
import { RAID_PUBLISHING_SCHEMA } from './RaidPublishing.js';
import { INTEGRATION_NOTIFICATION_SCHEMA } from './IntegrationNotificationConfig.js';

const ajv = new Ajv({
  strict: false,
  allErrors: false,
  useDefaults: false,
  coerceTypes: false,
  removeAdditional: false,
});
const validateOni = ajv.compile({ ...ONI_PUBLISHING_SCHEMA, required: [] });
const validateRaid = ajv.compile({ ...RAID_PUBLISHING_SCHEMA, required: [] });
const validateNotifications = ajv.compile({ ...INTEGRATION_NOTIFICATION_SCHEMA, required: [] });

function validOverride(key: string, value: unknown): boolean {
  switch (key) {
    case 'oniPublishing':
      return validateOni(value);
    case 'raidPublishing':
      return validateRaid(value);
    case 'integrationNotification':
      return validateNotifications(value);
    default:
      return true; // Extensions own their schemas.
  }
}

export class IntegrationConfigError extends Error {
  readonly status = 400;
}

/** Saved overrides may be partial. Validate supplied values without filling defaults or pruning extensions. */
export function validateIntegrationConfig(key: string, value: unknown): void {
  if (!validOverride(key, value)) {
    // Values and detailed AJV errors can contain credentials; never include them in errors or logs.
    throw new IntegrationConfigError('Invalid integration configuration');
  }
}
