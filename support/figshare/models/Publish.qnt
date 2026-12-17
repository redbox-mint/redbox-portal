// One private draft, two automatic POSTs. Generation 2 changes all three
// components, including adding an embargo. Only Figshare sees pending POSTs.
module Publish {
  type Draft = { metadata: int, files: int, embargo: int }
  var worker: { phase: str, source: int, sent: int, generation: int, previous: int }
  var draft: Draft
  var remote: { pending: Set[int], locked: bool, version: int, visible: int,
                committed: Draft, publicCopy: Draft }

  pure def content(g: int): Draft = { metadata: g, files: g, embargo: g }
  action init = all {
    worker' = { phase: "ready", source: 1, sent: 0, generation: 0, previous: 0 },
    draft' = content(1),
    remote' = { pending: Set(), locked: false, version: 0, visible: 0,
                committed: content(0), publicCopy: content(0) },
  }
  action unchanged = all { draft' = draft, remote' = remote }
  action submit = all {
    worker.phase == "ready", worker.sent < 2, not(remote.locked),
    worker' = { ...worker, phase: "sent", sent: worker.sent + 1,
                generation: worker.source, previous: remote.visible },
    remote' = { ...remote, pending: remote.pending.union(Set(worker.sent + 1)) },
    draft' = draft,
  }
  action loseReply = all {
    worker.phase == "sent", worker' = { ...worker, phase: "unknown" }, unchanged,
  }
  action save = all {
    worker.phase == "unknown", worker.source == 1, worker.sent == 1,
    worker' = { ...worker, source: 2 }, unchanged,
  }
  val unresolved = worker.phase == "unknown" and remote.visible <= worker.previous
  // A return confirmation is specific to the first request. A private
  // read alone never supplies it. The old rule is retained for witnesses.
  action supersede(legacy: bool): bool = all {
    (worker.phase == "observed" or worker.phase == "returned" or (legacy and unresolved)),
    not(remote.locked), worker.source > worker.generation,
    worker' = { ...worker, phase: "metadata", generation: 0 }, unchanged,
  }
  // Admin reset followed by resume, without a source change.
  action resetPublish(legacy: bool): bool = all {
    (worker.phase == "returned" or (legacy and unresolved)),
    not(remote.locked), worker.sent == 1, worker.source == worker.generation,
    worker' = { ...worker, phase: "ready", generation: 0 }, unchanged,
  }
  action metadata = all {
    worker.phase == "metadata", not(remote.locked),
    draft' = { ...draft, metadata: worker.source }, remote' = remote,
    worker' = { ...worker, phase: "files" },
  }
  action files = all {
    worker.phase == "files", not(remote.locked),
    draft' = { ...draft, files: worker.source }, remote' = remote,
    worker' = { ...worker, phase: "embargo" },
  }
  action embargo = all {
    worker.phase == "embargo", not(remote.locked),
    draft' = { ...draft, embargo: worker.source }, remote' = remote,
    worker' = { ...worker, phase: "ready" },
  }
  action review = all {
    remote.pending.contains(1), not(remote.locked),
    remote' = { ...remote, locked: true }, worker' = worker, draft' = draft,
  }
  action curatorReturn = all {
    remote.locked, worker.phase == "unknown", worker.sent == 1, remote' = { ...remote, locked: false, pending: remote.pending.exclude(Set(1)) },
    worker' = { ...worker, phase: "returned" }, draft' = draft,
  }
  // Hypothesis: a delayed POST publishes the mutable draft at delivery.
  action commit = {
    nondet id = remote.pending.oneOf()
    all {
      not(remote.locked) or id == 1,
      remote' = { ...remote, version: remote.version + 1, committed: draft,
                  locked: false, pending: remote.pending.exclude(Set(id)) },
      worker' = worker, draft' = draft,
    }
  }
  action expose = all {
    remote.visible < remote.version,
    remote' = { ...remote, visible: remote.version, publicCopy: remote.committed },
    worker' = worker, draft' = draft,
  }
  action observe = all {
    worker.phase == "unknown", remote.visible > worker.previous,
    worker' = { ...worker, phase: "observed" }, unchanged,
  }
  action idle = all { worker' = worker, unchanged }
  action step = any { submit, loseReply, save, supersede(false), resetPublish(false), metadata, files,
                      embargo, review, curatorReturn, commit, expose, observe, idle }

  action unsafeStep = any { step, supersede(true), resetPublish(true) }

  val accounting = remote.visible <= remote.version and remote.version + remote.pending.size() <= worker.sent
             and (worker.phase == "sent" implies draft == content(worker.generation))
  val atomicPublication = remote.committed == content(remote.committed.metadata)
  // Require an intact old version, isolating visibility lag from mixed content.
  val noFalseConfirmation = not(worker.phase == "observed" and worker.generation == 2
                                and remote.publicCopy == content(1))
  val noDuplicateReset = not(worker.sent == 2 and worker.source == 1 and remote.version == 2)

  val safe = accounting and atomicPublication and noFalseConfirmation and noDuplicateReset

  run returnedTest = init.then(submit).then(review).then(loseReply).then(save)
    .then(curatorReturn).then(supersede(false)).then(metadata).then(files).then(embargo)
    .then(submit).then(commit).then(loseReply).then(expose).then(observe)
    .expect(worker.phase == "observed" and remote.publicCopy == content(2) and remote.version == 1)
}
