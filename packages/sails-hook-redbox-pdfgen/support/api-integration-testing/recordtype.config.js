'use strict';
// Application overlay only. The rehearsal development extension supplies forms,
// workflow, assignment, validation, size checks and unrelated record types.
const render = () => ({
  function: 'pdf.create',
  options: {
    readinessStrategy: 'selector',
    waitForSelector: 'redbox-form .rb-form-components:not([aria-hidden="true"])',
    pdfPrefix: 'rdmp-pdf',
  },
});
exports.recordtype = {
  rdmp: { hooks: {
    onCreate: { post: [render()] },
    onUpdate: { post: [render()] },
  } },
};
