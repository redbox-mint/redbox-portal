exports.recordtype = { rdmp: { packageType: 'rdmp' } };
exports.workflow = {
  rdmp: {
    draft: { config: { authorization: { viewRoles: [], editRoles: [] } } },
    review: { config: { authorization: { viewRoles: [], editRoles: [], transitionRoles: [] } } },
  },
};
