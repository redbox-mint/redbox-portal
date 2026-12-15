// Two callers submit one review. Revision zero also represents absence before
// an exclusive insert. Only the winning caller may attempt the admin lease.
module Preview {
  var preview: str
  var callers: str -> str
  var row: { revision: int, owner: str, evidence: bool, imported: bool }
  // Safety history survives changes to preview status. Recovery cannot read it.
  var history: { claims: int, effects: int, invalidated: bool, staleWrite: bool }

  action init = all {
    preview' = "ready", callers' = Map("A" -> "idle", "B" -> "idle"),
    row' = { revision: 0, owner: "none", evidence: false, imported: false },
    history' = { claims: 0, effects: 0, invalidated: false, staleWrite: false },
  }
  action unchanged = all { row' = row, history' = history }
  action keepReview = all { preview' = preview, callers' = callers }
  action claimWith(id: str, allowExpired: bool): bool = all {
    callers.get(id) == "idle",
    preview == "ready" or (allowExpired and preview == "expired"),
    preview' = "applying", callers' = callers.set(id, "claimed"), row' = row,
    history' = { ...history, claims: history.claims + 1 },
  }
  action claim(id: str): bool = claimWith(id, false)
  action expire = all {
    preview == "ready", preview' = "expired", callers' = callers, row' = row,
    history' = { ...history, invalidated: true },
  }
  action acquire(id: str): bool = all {
    callers.get(id) == "claimed", row.revision == 0, row.owner == "none",
    callers' = callers.set(id, "leased"), preview' = preview,
    row' = { ...row, revision: 1, owner: id }, history' = history,
  }
  action verify(id: str): bool = all {
    callers.get(id) == "leased", row.owner == id, row.revision == 1,
    callers' = callers.set(id, "verified"), preview' = preview, unchanged,
  }
  // A source import advances the revision without transferring the lease.
  action sourceImport = all {
    not(row.imported), keepReview,
    row' = { ...row, revision: row.revision + 1, imported: true },
    history' = { ...history, invalidated: true },
  }
  action loseLease = all {
    Set("A", "B").contains(row.owner), keepReview, row' = { ...row, owner: "none" },
    history' = { ...history, invalidated: true },
  }
  action workerClaim = all {
    row.owner == "none", keepReview,
    row' = { ...row, owner: "worker", revision: row.revision + 1 },
    history' = { ...history, invalidated: true },
  }
  action commitWith(id: str, skipGuard: bool): bool = all {
    callers.get(id) == "verified", skipGuard or (row.owner == id and row.revision == 1),
    row' = { ...row, revision: row.revision + 1, owner: "none", evidence: true },
    history' = { ...history, effects: history.effects + 1, staleWrite: history.staleWrite or history.invalidated },
    callers' = callers.set(id, "committed"), preview' = preview,
  }
  action commit(id: str): bool = commitWith(id, false)
  action reject(id: str): bool = all {
    preview == "applying",
    (callers.get(id) == "claimed" and row.revision != 0) or
      (Set("leased", "verified").contains(callers.get(id)) and (row.owner != id or row.revision != 1)),
    callers' = callers.set(id, "done"), preview' = "rejected", history' = history,
    row' = if (row.owner == id) { ...row, owner: "none" } else row,
  }
  action crash(id: str): bool = all {
    preview == "applying", Set("claimed", "leased", "verified", "committed").contains(callers.get(id)),
    callers' = callers.set(id, "gone"), preview' = preview, unchanged,
  }
  action evict = all {
    row.evidence, row' = { ...row, evidence: false }, history' = history, keepReview,
  }
  // A second caller can complete an outcome only from durable evidence.
  action finish(id: str): bool = all {
    preview == "applying", callers.get(id) == "committed" or row.evidence,
    preview' = "applied", callers' = callers.set(id, "done"), unchanged,
  }
  action call(id: str): bool = any {
    claim(id), acquire(id), verify(id), commit(id), reject(id), crash(id), finish(id),
  }
  action idle = all { keepReview, unchanged }
  action step = any { call("A"), call("B"), expire, sourceImport, loseLease, workerClaim, evict, idle }

  // Negative controls only. Replay a lost claim as fresh work, bypass the
  // lease and revision check, or spend an expired review.
  action replay = all {
    preview == "applying", callers.get("A") == "gone", not(row.evidence), row.owner == "none",
    row' = { ...row, revision: 1, owner: "A" }, history' = history,
    preview' = preview, callers' = callers.set("A", "verified"),
  }
  action unsafeStep = any { step, replay, commitWith("A", true) }
  val atMostOnce = history.effects <= 1
  val noInvalidatedWrite = not(history.staleWrite)
  val safe = atMostOnce and noInvalidatedWrite and history.claims <= 1
    and (preview == "applied" implies history.effects == 1)
    and (Set("expired", "rejected").contains(preview) implies history.effects == 0)

  run recoverTest = init.then(claim("A")).then(acquire("A")).then(verify("A")).then(commit("A"))
    .then(crash("A")).then(finish("B")).expect(preview == "applied" and history.effects == 1)
  run unresolvedTest = init.then(claim("B")).then(acquire("B")).then(verify("B")).then(commit("B"))
    .then(crash("B")).then(evict).then(idle).expect(preview == "applying" and history.effects == 1)
  run competingImportTest = init.then(claim("A")).then(acquire("A")).then(verify("A")).then(sourceImport)
    .then(reject("A")).expect(preview == "rejected" and history.effects == 0)
  run workerTakeoverTest = init.then(claim("B")).then(acquire("B")).then(verify("B")).then(loseLease)
    .then(workerClaim).then(reject("B")).expect(row.owner == "worker" and history.effects == 0)
  run expiredBypassTest = init.then(expire).then(claimWith("A", true)).then(acquire("A")).then(verify("A"))
    .then(commit("A")).expect(history.effects == 1 and not(noInvalidatedWrite) and not(safe))
}
