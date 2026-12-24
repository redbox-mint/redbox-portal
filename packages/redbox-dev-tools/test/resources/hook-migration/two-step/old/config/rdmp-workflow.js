exports.workflow = {
  rdmp: {
    draft: {
      starting: true,
      config: {
        workflow: { stage: 'draft', stageLabel: 'Draft' },
        authorization: { viewRoles: ['Researcher'], editRoles: ['Researcher'] },
        form: 'draft',
      },
    },
    review: {
      config: {
        workflow: { stage: 'review', stageLabel: 'Review' },
        authorization: { viewRoles: ['Researcher'], editRoles: ['Researcher'], transitionRoles: ['Researcher'] },
        form: 'review',
      },
    },
  },
};
