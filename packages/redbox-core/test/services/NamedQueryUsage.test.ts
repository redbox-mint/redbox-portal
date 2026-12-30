import { expect } from 'chai';
import { buildNamedQueryUsage, configuredQueryNames } from '../../src/queries/namedQueryUsage.js';

const empty = () => ({
  reports: [],
  dashboards: {},
  dashboardTypes: [],
  recordTypes: [],
  workflowSteps: [],
  views: {},
  vocabularies: {},
  forms: [],
  appConfigs: [],
});

describe('Named query usage', () => {
  it('finds database reports, never Solr or partial-name matches', () => {
    const usage = buildNamedQueryUsage({
      ...empty(),
      reports: [
        { name: 'one', title: 'One', reportSource: 'database', databaseQuery: { queryName: 'query' } },
        { name: 'two', reportSource: 'database', databaseQuery: { queryName: 'query-long' } },
        { name: 'solr', reportSource: 'solr', databaseQuery: { queryName: 'query' } },
      ],
    });
    expect(usage.query).to.deep.equal([{ type: 'report', name: 'One', path: '/admin/report/one' }]);
    expect(usage['query-long']).to.have.length(1);
    expect(usage.quer).to.equal(undefined);
  });

  it('finds workflow, view-step and dashboard-type data sources and deduplicates a target', () => {
    const source = { dataSource: { type: 'namedQuery', name: 'query' } };
    const usage = buildNamedQueryUsage({
      ...empty(),
      dashboards: { workflows: { party: { draft: source } }, views: { parties: { all: source } } },
      dashboardTypes: [{ name: 'party', ...source }],
      recordTypes: [{ id: 'rt', name: 'party' }],
      workflowSteps: [{ recordType: 'rt', name: 'draft', config: source }],
    });
    expect(usage.query.map(consumer => consumer.name)).to.deep.equal(['party · draft', 'parties · all', 'party']);
    expect(decodeURIComponent(usage.query[0].path)).to.include('["workflow","party","draft"]');
  });

  it('finds vocabulary aliases, form typeaheads and integration settings', () => {
    const usage = buildNamedQueryUsage({
      ...empty(),
      vocabularies: {
        alias: { querySource: 'database', databaseQuery: { queryName: 'query' } },
        solr: { querySource: 'solr', databaseQuery: { queryName: 'query' } },
      },
      forms: [
        {
          name: 'form',
          configuration: {
            fields: [
              { sourceType: 'namedQuery', queryId: 'alias' },
              { sourceType: 'static', queryId: 'alias' },
            ],
          },
        },
      ],
      appConfigs: [{ configKey: 'figshare', configData: { workflow: { transitionJob: { namedQuery: 'query' } } } }],
    });
    expect(usage.query.map(consumer => consumer.type)).to.deep.equal(['vocabulary', 'form', 'configuration']);
    expect(JSON.stringify(usage)).not.to.include('transitionJob');
  });

  it('ignores incidental text and query bodies', () => {
    expect(
      configuredQueryNames({
        title: 'query',
        template: 'query',
        queryName: 'query',
        mongoQuery: { namedQuery: 'query' },
        dataSource: { type: 'solr', name: 'query' },
      })
    ).to.deep.equal([]);
  });
});
