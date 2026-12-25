'use strict';

const { Cache } = require('@researchdatabox/redbox-core/dist/Cache.js');
const { Contrast } = require('@researchdatabox/redbox-core/dist/branding/Contrast.js');

function createCache(input) {
  return new Cache(input);
}

function attachments(repository) {
  // Keep detached calls safe while preserving the selected repository as receiver.
  const methods = [
    'upsert',
    'findByOid',
    'findUnresolvedByOid',
    'findUnresolvedByStagingFileId',
    'prepareMutations',
    'markMutation',
    'hasCleanupClaim',
    'claimExpiredStagingCleanup',
    'beginStagingCleanup',
    'authorizeStagingCleanup',
    'releaseStagingCleanup',
    'completeStagingCleanup',
    'recoverStagingCleanup',
    'rebindOid',
    'markDeleted',
    'findOneByStorageKey',
    'deleteByStorageKey',
    'recordAccess',
  ];
  return Object.fromEntries(methods.map(name => [name, (...args) => repository[name](...args)]));
}

module.exports = { createCache, Contrast, attachments };
