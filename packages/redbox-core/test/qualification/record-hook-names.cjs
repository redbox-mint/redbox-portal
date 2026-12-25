'use strict';
// @ts-check
// Persisted pre-retirement record-type values. Never invoke a stored expression.
/** @typedef {Readonly<{create: string, saved: string}>} PersistedPdfHooks */
/** @type {PersistedPdfHooks} */
const historicalPdf = Object.freeze({
  create: 'sails.services.pdfservice.createPDF',
  saved: 'sails.services.pdfservice.queueSavedVersionPdf',
});

module.exports = { historicalPdf };
