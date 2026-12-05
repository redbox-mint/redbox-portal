import {
    FieldComponentConfigFrame,
    FieldComponentConfigOutline,
    FieldComponentDefinitionFrame,
    FieldComponentDefinitionOutline
} from "../field-component.outline";
import {FormComponentDefinitionFrame, FormComponentDefinitionOutline} from "../form-component.outline";
import {AvailableFieldLayoutDefinitionFrames, AvailableFieldLayoutDefinitionOutlines} from "../dictionary.outline";
import {
    FieldComponentConfigFrameKindType, FieldComponentConfigKindType,
    FieldComponentDefinitionFrameKindType, FieldComponentDefinitionKindType,
    FormComponentDefinitionFrameKindType, FormComponentDefinitionKindType
} from "../shared.outline";

export const IntegrationStatusComponentName = "IntegrationStatusComponent" as const;
export type IntegrationStatusComponentNameType = typeof IntegrationStatusComponentName;

export interface VersionedPdfConfig {
    prefix: string;
    downloadLabel?: string;
    fileName?: string;
    /** Name of the existing form Save button whose action the panel can reuse. */
    saveButton?: string;
    /** Name of the form section containing the support links. */
    supportField?: string;
}

export interface IntegrationStatusFieldComponentConfigFrame extends FieldComponentConfigFrame {
    integrationNames?: string[];
    versionedPdf?: VersionedPdfConfig;
    pollIntervalMs?: number;
    maxPollAttempts?: number;
    // Duration (ms) after a save during which the panel rapid-polls for status,
    // and the interval (ms) between those rapid polls.
    rapidPollDurationMs?: number;
    rapidPollIntervalMs?: number;
    heading?: string;
    technicalDetailRoles?: string[];
    // When true, the panel only renders while there is integration activity worth showing
    // (in-progress or an error/failure), or one observed in-progress this session. This
    // suppresses the idle/empty "no integration yet" panel for all roles, including the
    // privileged roles that would otherwise always see it.
    hideWhenInactive?: boolean;
}

export interface IntegrationStatusFieldComponentConfigOutline extends IntegrationStatusFieldComponentConfigFrame, FieldComponentConfigOutline {
}

export interface IntegrationStatusFieldComponentDefinitionFrame extends FieldComponentDefinitionFrame {
    class: IntegrationStatusComponentNameType;
    config?: IntegrationStatusFieldComponentConfigFrame;
}

export interface IntegrationStatusFieldComponentDefinitionOutline extends IntegrationStatusFieldComponentDefinitionFrame, FieldComponentDefinitionOutline {
    class: IntegrationStatusComponentNameType;
    config?: IntegrationStatusFieldComponentConfigOutline;
}

export interface IntegrationStatusFormComponentDefinitionFrame extends FormComponentDefinitionFrame {
    component: IntegrationStatusFieldComponentDefinitionFrame;
    model?: never;
    layout?: AvailableFieldLayoutDefinitionFrames;
}

/**
 * Displays status information for configured external integrations.
 *
 * @extensionPoint Use `IntegrationStatusComponent` to surface integration state without adding a submitted model value.
 * @see https://github.com/redbox-mint/redbox-portal/wiki/Configuring-Record-Forms
 */
export interface IntegrationStatusFormComponentDefinitionOutline extends IntegrationStatusFormComponentDefinitionFrame, FormComponentDefinitionOutline {
    component: IntegrationStatusFieldComponentDefinitionOutline;
    model?: never;
    layout?: AvailableFieldLayoutDefinitionOutlines;
}

export type IntegrationStatusTypes =
    { kind: FieldComponentConfigFrameKindType, class: IntegrationStatusFieldComponentConfigFrame }
    | { kind: FieldComponentDefinitionFrameKindType, class: IntegrationStatusFieldComponentDefinitionFrame }
    | { kind: FormComponentDefinitionFrameKindType, class: IntegrationStatusFormComponentDefinitionFrame }
    | { kind: FieldComponentConfigKindType, class: IntegrationStatusFieldComponentConfigOutline }
    | { kind: FieldComponentDefinitionKindType, class: IntegrationStatusFieldComponentDefinitionOutline }
    | { kind: FormComponentDefinitionKindType, class: IntegrationStatusFormComponentDefinitionOutline }
    ;
