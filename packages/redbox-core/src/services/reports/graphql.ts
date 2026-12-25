import * as domain from './owned';
export * from './owned';

const comparison: domain.ReportGraph = {
  get config() { return sails.config; },
  get graphExecution() { return RecordGraphqlService; },
  get namedQueries() { return NamedQueryService; },
};

type ArgumentsAfterOwner<T> = T extends [unknown, ...infer Args] ? Args : never;

export function graphqlReportPage(...args: ArgumentsAfterOwner<Parameters<typeof domain.graphqlReportPage>>) {
  return domain.graphqlReportPage(comparison, ...args);
}

export function graphqlReportCsv(...args: ArgumentsAfterOwner<Parameters<typeof domain.graphqlReportCsv>>) {
  return domain.graphqlReportCsv(comparison, ...args);
}

export function describeGraphqlReport(...args: ArgumentsAfterOwner<Parameters<typeof domain.describeGraphqlReport>>) {
  return domain.describeGraphqlReport(comparison, ...args);
}

export function graphqlReportLimits(...args: ArgumentsAfterOwner<Parameters<typeof domain.graphqlReportLimits>>) {
  return domain.graphqlReportLimits(comparison, ...args);
}
