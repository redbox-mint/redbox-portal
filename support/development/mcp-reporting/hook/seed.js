'use strict';
const faculties = ['Arts and Humanities', 'Engineering', 'Medicine', 'Science'];
const stages = ['draft', 'review', 'approved', 'archived'];
const topics = [
  'Machine learning for research discovery',
  'Coastal climate observations',
  'Public health survey analysis',
  'Digital cultural heritage',
  'Renewable energy storage',
];
function fixtures() {
  const records = [];
  let sequence = 0;
  for (const [year, perMonth] of [
    [2024, 6],
    [2025, 9],
    [2026, 12],
  ]) {
    for (let month = 1; month <= 12; month++) {
      for (let index = 0; index < perMonth; index++, sequence++) {
        const monthId = String(month).padStart(2, '0');
        const topic = topics[sequence % topics.length];
        const access = [
          { view: ['reporting-researcher'] },
          { edit: ['reporting-researcher'] },
          { viewRoles: ['Researcher'] },
          { editRoles: ['Researcher'] },
        ][sequence % 4];
        records.push({
          redboxOid: `reporting-demo-${year}-${monthId}-${String(index + 1).padStart(3, '0')}`,
          metadata: {
            title: `${topic} — ${year}/${monthId} project ${index + 1}`,
            description: `Fictional demonstration RDMP for ${topic.toLowerCase()}. The project collects synthetic research datasets; all names and details in this demo are fictional.`,
            faculty: faculties[sequence % 4],
            sensitiveData: sequence % 3 === 0,
            internalDemoNote: 'Not exposed by the reporting view or schema.',
          },
          metaMetadata: {
            type: 'rdmp',
            form: 'rdmp-reporting-demo',
            createdOn: `${year}-${monthId}-${String(index + 2).padStart(2, '0')}T10:00:00.000Z`,
            createdBy: 'reporting-researcher',
            searchCore: 'default',
          },
          workflow: { stage: stages[(sequence + Math.floor(sequence / 4)) % 4] },
          authorization: {
            view: [],
            edit: [],
            viewRoles: [],
            editRoles: [],
            viewPending: [],
            editPending: [],
            ...access,
          },
          demoVisibility: 'visible',
        });
      }
    }
  }
  for (const [visibility, count] of [
    ['hidden', 24],
    ['otherBrand', 12],
  ]) {
    for (let index = 0; index < count; index++) {
      records.push({
        redboxOid: `reporting-demo-${visibility}-${index + 1}`,
        metadata: {
          title: `Machine learning ${visibility} permission fixture ${index + 1}`,
          description: 'This fictional sentinel must not affect the researcher reports.',
          faculty: faculties[index % 4],
          sensitiveData: true,
        },
        metaMetadata: {
          type: 'rdmp',
          form: 'rdmp-reporting-demo',
          createdOn: `2026-${String((index % 12) + 1).padStart(2, '0')}-15T10:00:00.000Z`,
          createdBy: 'reporting-private',
          searchCore: 'default',
        },
        workflow: { stage: 'review' },
        authorization: {
          view: [],
          edit: [],
          viewRoles: visibility === 'otherBrand' ? ['Researcher'] : ['Admin'],
          editRoles: [],
          viewPending: [],
          editPending: [],
        },
        demoVisibility: visibility,
      });
    }
  }
  return records;
}
function expectedResults() {
  const visible = fixtures().filter(record => record.demoVisibility === 'visible');
  const countBy = selector =>
    visible.reduce((counts, record) => {
      const key = selector(record);
      counts[key] = (counts[key] || 0) + 1;
      return counts;
    }, {});
  return {
    visible: visible.length,
    hidden: 24,
    otherBrand: 12,
    yearly: countBy(record => record.metaMetadata.createdOn.slice(0, 4)),
    faculty2026: visible
      .filter(record => record.metaMetadata.createdOn.startsWith('2026'))
      .reduce((counts, record) => {
        counts[record.metadata.faculty] = (counts[record.metadata.faculty] || 0) + 1;
        return counts;
      }, {}),
    monthly: { 2024: 6, 2025: 9, 2026: 12 },
    stages: countBy(record => record.workflow.stage),
    sensitive: visible.filter(record => record.metadata.sensitiveData).length,
    machineLearning: visible.filter(record => record.metadata.title.startsWith('Machine learning')).length,
  };
}
async function indexFixture(oid, records, search) {
  // Match index(oid, record) and remove(oid). getMeta returns the
  // physical Mongo ID, which must never become a second Solr key.
  const record = await records.getMeta(oid);
  if (record?.redboxOid !== oid) throw new Error('Reporting demo record missing or mismatched');
  await search.solrAddOrUpdate({ attrs: { data: { ...record, id: record.redboxOid } } });
}

// The native reporting-demo.seed bootstrap owns writes and readiness.
module.exports = { fixtures, expectedResults, indexFixture };
