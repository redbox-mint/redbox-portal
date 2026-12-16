// One W1 request can outlive the lease. W2 imports generation 2 on takeover.
// Each run isolates one operation. A delete targets unchanged, reselected bytes.
module Handover {
  var db: { owner: int, ticks: int, checkpoint: int, receipt: str, token: bool, updating: bool }
  var http: { operation: str, status: str }
  var remote: { metadata: int, file: bool, drafts: int }
  var w2: str

  action init = all {
    db' = { owner: 1, ticks: 2, checkpoint: 0, receipt: "available", token: false, updating: false },
    http' = { operation: "none", status: "idle" },
    remote' = { metadata: 0, file: true, drafts: 0 }, w2' = "idle",
  }
  action send(op: str): bool = all {
    db.owner == 1, http.status == "idle",
    db' = { ...db, token: op == "create", updating: op == "update",
            receipt: if (op == "delete") "deleting" else db.receipt },
    http' = { operation: op, status: "pending" }, remote' = remote, w2' = w2,
  }
  action keepCalls = all { http' = http, remote' = remote, w2' = w2 }
  action renew = all {
    db.owner == 1, db.ticks == 1, db' = { ...db, ticks: 2 }, keepCalls,
  }
  action tick = all {
    db.owner == 1, http.status != "idle",
    db' = { ...db, ticks: db.ticks - 1, owner: if (db.ticks == 1) 0 else 1 }, keepCalls,
  }
  action acquire = all {
    db.owner == 0, db' = { ...db, owner: 2, ticks: 2 },
    w2' = "read", http' = http, remote' = remote,
  }
  // Cancellation cannot retract a request already on the wire.
  action deliver = all {
    http.status == "pending", http' = { ...http, status: "reply" },
    remote' = matchOperation(http.operation, remote), db' = db, w2' = w2,
  }
  pure def matchOperation(op, r) =
    if (op == "update") { ...r, metadata: 1 }
    else if (op == "delete") { ...r, file: false }
    else { ...r, drafts: r.drafts + 1 }

  action cas1 = all {
    http.status == "reply",
    http' = { ...http, status: if (db.owner == 1) "saved" else "lost" },
    db' = if (db.owner == 1)
      { ...db, checkpoint: 1, updating: false, receipt: if (http.operation == "delete") "removed" else db.receipt }
      else db,
    remote' = remote, w2' = w2,
  }
  action readWith(legacy: bool): bool = all {
    w2 == "read", db.owner == 2,
    w2' = if (db.token) (if (remote.drafts == 1) "verified" else "repair")
          else if (db.updating and not(legacy)) "repair"
          else if (http.operation == "update") "write"
          else if (not(remote.file)) "replace"
          else if (db.receipt == "deleting" and not(legacy)) "repair" else "verified",
    db' = db, http' = http, remote' = remote,
  }
  action read = readWith(false)
  // The provider confirms the exact PUT has settled. No read implies this.
  action confirm = all {
    w2 == "repair", db.updating, http.status == "lost",
    db' = { ...db, updating: false }, w2' = "read", http' = http, remote' = remote,
  }
  action retryDelete = all {
    w2 == "repair", db.receipt == "deleting",
    w2' = "read", db' = db, http' = http, remote' = remote,
  }
  action replace = all {
    w2 == "replace", remote' = { ...remote, file: true },
    w2' = "verified", db' = db, http' = http,
  }
  action update2 = all {
    w2 == "write", db.owner == 2,
    remote' = { ...remote, metadata: 2 }, w2' = "verified", db' = db, http' = http,
  }
  action cas2 = all {
    w2 == "verified", db.owner == 2,
    db' = { ...db, checkpoint: 2, receipt: "available" },
    w2' = "done", remote' = remote, http' = http,
  }
  action idle = all { db' = db, keepCalls }
  action step = any { send("update"), send("delete"), send("create"), renew, tick,
                      acquire, deliver, cas1, read, confirm, retryDelete, replace, update2, cas2, idle }
  action unsafeStep = any { step, readWith(true) }

  val accounting = (w2 == "done" implies db.checkpoint == 2) and remote.drafts <= 1
             and ((db.token and db.checkpoint > 0) implies remote.drafts == 1)
  val settled = w2 == "done" and http.status == "lost"
  val metadataCurrent = (settled and http.operation == "update") implies remote.metadata == db.checkpoint
  val filePresent = (settled and http.operation == "delete" and db.receipt == "available") implies remote.file

  val safe = accounting and metadataCurrent and filePresent

  run lateCreateTest = init.then(send("create")).then(tick).then(renew).then(tick)
    .then(tick).then(acquire).then(read).then(deliver).then(cas1)
    .expect(w2 == "repair" and db.token and remote.drafts == 1 and http.status == "lost")
  run lateUpdateTest = init.then(send("update")).then(tick).then(tick).then(acquire)
    .then(read).expect(w2 == "repair").then(deliver).then(cas1).then(confirm)
    .then(read).then(update2).then(cas2).expect(safe and settled)
  run lateDeleteTest = init.then(send("delete")).then(tick).then(tick).then(acquire)
    .then(read).expect(w2 == "repair").then(deliver).then(cas1).then(retryDelete)
    .then(read).then(replace).then(cas2).expect(safe and settled)
}
