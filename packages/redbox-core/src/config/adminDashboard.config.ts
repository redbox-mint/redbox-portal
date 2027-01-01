import type { DashboardFilterField } from './dashboardtype.config.js';

export interface AdminDashboardAction {
  labelKey: string;
  /** Path relative to the current brand and portal. */
  path: string;
}

export interface AdminDashboardImportAction extends AdminDashboardAction {
  component: 'party-csv-import';
  backLabelKey: string;
  backPath: string;
}

// This registry describes implemented component capabilities, not hook-provided labels.
export const adminDashboardImportComponents: Record<AdminDashboardImportAction['component'], readonly string[]> = {
  'party-csv-import': ['party'],
};

export interface AdminDashboardPresentation {
  recordsKey?: string;
  countItem?: string;
  searchPlaceholderKey?: string;
  emptyTitleKey?: string;
  emptyHelpKey?: string;
  emptyIcon?: string;
  /** Render this column as escaped text linked to the record view. */
  recordLinkColumn?: string;
  /** Plain-text overrides. [] disables interactive search; omit to use workflow filters and templates. */
  textFilters?: Array<Pick<DashboardFilterField, 'name' | 'path'> & { mode?: string }>;
  defaultSort?: { variable: string; direction: 'asc' | 'desc' };
}

export interface RecordTypeDashboardOptions {
  adminDashboard?: boolean;
  showAdminSideBar?: boolean;
  titleKey?: string;
  descriptionKey?: string;
  showAdd?: boolean;
  showImport?: boolean;
  addAction?: AdminDashboardAction | null;
  importAction?: AdminDashboardImportAction | null;
  presentation?: AdminDashboardPresentation;
}

/** Defaults are configuration data; hooks and persisted record-type settings may override them. */
export type AdminDashboardConfig = Record<string, RecordTypeDashboardOptions>;
export const adminDashboard: AdminDashboardConfig = {
  party: {
    adminDashboard: true,
    titleKey: 'admin-nav-party',
    descriptionKey: 'admin-parties-description',
    addAction: { labelKey: 'admin-parties-add', path: '/record/party/edit?returnTo=parties' },
    importAction: {
      labelKey: 'admin-parties-import-title',
      path: '/admin/parties?import=csv',
      component: 'party-csv-import',
      backLabelKey: 'admin-parties-back',
      backPath: '/admin/parties',
    },
    presentation: {
      recordsKey: 'admin-parties-records',
      countItem: 'party',
      searchPlaceholderKey: 'admin-parties-search-placeholder',
      emptyTitleKey: 'admin-parties-empty-title',
      emptyHelpKey: 'admin-parties-empty-help',
      emptyIcon: 'fa-users',
      recordLinkColumn: 'metadata.fullName',
      textFilters: [
        { name: 'admin-parties-all-fields', path: 'metadata.fullName,metadata.email', mode: 'any' },
        { name: 'admin-parties-name', path: 'metadata.fullName' },
        { name: 'admin-parties-email', path: 'metadata.email' },
      ],
      defaultSort: { variable: 'metadata.fullName', direction: 'asc' },
    },
  },
  activity: { adminDashboard: true, descriptionKey: 'admin-activity-description' },
  funding: { adminDashboard: true, descriptionKey: 'admin-funding-description' },
};
