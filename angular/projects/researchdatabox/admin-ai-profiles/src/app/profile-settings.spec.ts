import { clone, profileProblems } from './profile-settings';
import { definition, overview } from './test-fixtures';

describe('Drafting profile publication checks', () => {
  it('accepts context limits at the server caps and flags invalid byte and chunk budgets', () => {
    expect(profileProblems(definition, overview)).toEqual([]);
    for (const limits of [
      { totalBytes: 0 },
      { totalBytes: overview.limits.context.maxTotalBytes + 1 },
      { maxKnowledgeChunks: -1 },
      { maxKnowledgeChunks: 1.5 },
      { maxKnowledgeChunks: overview.limits.context.maxKnowledgeChunks + 1 },
      { maxChunkBytes: 0 },
      { maxChunkBytes: overview.limits.context.maxChunkBytes + 1 },
    ]) {
      const draft = { ...definition, contextLimits: { ...definition.contextLimits, ...limits } };
      expect(profileProblems(draft, overview))
        .withContext(JSON.stringify(limits))
        .toEqual([jasmine.objectContaining({ section: 'model', messageKey: 'ai-profiles-problem-model-limits' })]);
    }
  });

  it('links unavailable sources, stale defaults and oversized fields to the affected editor rows', () => {
    const draft = clone(definition);
    draft.sourceSlots[0].allowedPaths = ['/removed'];
    draft.sourceSlots[0].maxBytes = overview.limits.context.maxFieldBytes + 1;
    draft.questions[0].sourceDefaultExpression = '/title';
    draft.targetFields[0].maxLength = 201;
    const problems = profileProblems(draft, overview);
    expect(problems).toEqual(
      jasmine.arrayContaining([
        jasmine.objectContaining({
          section: 'source',
          row: '/removed',
          messageKey: 'ai-profiles-problem-source-field',
        }),
        jasmine.objectContaining({ section: 'source', messageKey: 'ai-profiles-problem-source-size' }),
        jasmine.objectContaining({ section: 'questions', row: 'question', label: 'What will you collect?' }),
        jasmine.objectContaining({ section: 'fields', row: 'summary', messageKey: 'ai-profiles-problem-length' }),
      ])
    );
  });

  it('accepts reordered target choices but flags a removed value', () => {
    const draft = clone(definition);
    const catalogue = clone(overview);
    draft.targetFields[0].output = { kind: 'enum', values: ['b', 'a'] };
    const target = catalogue.forms[1].fields[0];
    target.output = { kind: 'enum', values: ['a', 'b'] };
    expect(profileProblems(draft, catalogue)).toEqual([]);
    target.output.values.pop();
    expect(profileProblems(draft, catalogue)).toEqual([
      jasmine.objectContaining({ row: 'summary', messageKey: 'ai-profiles-problem-field-changed' }),
    ]);
  });
});
