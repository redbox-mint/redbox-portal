/**
 * Workflow Config Interface
 * (sails.config.workflow)
 *
 * Workflow stage definitions for record types.
 */

import type { ValidationOperationPolicyOverride } from '@researchdatabox/sails-ng-common';

export interface WorkflowStageAuthorization {
    viewRoles: string[];
    editRoles: string[];
    /** Allowed roles in the active brand. Omitted and empty lists leave the transition unrestricted. */
    transitionRoles?: string[];
}

export interface WorkflowTransitionRule {
    /** Optional brand-scoped role names allowed to perform this transition. */
    roles?: string[];
    /** Lodash template receiving { record, metadata, user, today }. Return 'true' or a validation translation key. */
    condition?: string;
    /** Optional error or translation code reported when the condition fails. */
    errorCode?: string;
    pointer?: string;
}

export interface DashboardRowConfig {
    title: string;
    variable: string;
    template: string;
    initialSort?: 'asc' | 'desc';
    defaultSort?: boolean;
}

export interface DashboardFormatRules {
    filterBy?: Record<string, unknown>;
    sortBy?: string;
    groupBy?: string;
    sortGroupBy?: Array<{ rowLevel: number; compareFieldValue: string }>;
}

export interface DashboardRowRule {
    name: string;
    action: 'show' | 'hide';
    mode?: 'all' | 'alo';
    renderItemTemplate: string;
    evaluateRulesTemplate?: string;
}

export interface DashboardRulesConfig {
    ruleSetName: string;
    applyRuleSet: boolean;
    type?: string;
    separator?: string;
    rules: DashboardRowRule[];
    mode?: 'all' | 'alo';
}

export interface DashboardTableConfig {
    rowConfig: DashboardRowConfig[];
    formatRules?: DashboardFormatRules;
    rowRulesConfig?: DashboardRulesConfig[];
    groupRowConfig?: DashboardRowConfig[];
    groupRowRulesConfig?: DashboardRulesConfig[];
}

// Startup declarations can leave columns to the dashboard normalizer or legacy converter.
export type DashboardTableSeedConfig = Omit<DashboardTableConfig, 'rowConfig'> & {
    rowConfig?: DashboardRowConfig[];
};

export interface DashboardConfig {
    table?: DashboardTableSeedConfig;
    showAdminSideBar?: boolean;
}

export interface WorkflowStageConfig {
    workflow: {
        stage: string;
        stageLabel: string;
    };
    authorization: WorkflowStageAuthorization;
    form: string;
    displayIndex?: number;
    baseRecordType?: string;
    dashboard?: DashboardConfig;
    /** Workflow-stage overrides and restrictions layered over record-type operations. */
    recordValidation?: WorkflowStageValidationConfig;
}

export interface WorkflowStageValidationConfig {
    operations?: Record<string, ValidationOperationPolicyOverride>;
}

export interface WorkflowStageDefinition {
    config: WorkflowStageConfig;
    starting?: boolean;
    hidden?: boolean;
}

export interface WorkflowRecordType {
    [stageName: string]: WorkflowStageDefinition;
}

export interface WorkflowConfig {
    [recordTypeName: string]: WorkflowRecordType;
}

/**
 * Default workflows are no longer shipped in core.
 *
 * The demo workflow stage definitions now live in the redbox-hook-dev package
 * and are merged into sails.config.workflow by the loader when that hook is
 * installed. Core ships pristine.
 */
export const workflow: WorkflowConfig = {};
