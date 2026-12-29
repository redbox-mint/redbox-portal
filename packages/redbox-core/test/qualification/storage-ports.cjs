// The provider worker only uses document operations. Records fixtures supply
// their own type and form readers and route file IO through StandardDatastream.
function unexpected() {
  throw new Error('Unexpected storage collaborator in standalone qualification');
}

exports.storagePorts = (log, recordTypes = { get: unexpected }, forms = { getFormByName: unexpected }) => ({
  log,
  recordTypes,
  forms,
  disks: { disk: unexpected, stagingDisk: unexpected },
  translate: key => key,
  exportMaxRecords: 100,
});
