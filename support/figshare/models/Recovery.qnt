// One record. Attempt numbers stand for distinct provisional titles in one
// verified account. Only Figshare actions and properties inspect remote truth.
module Recovery {
  var local: { phase: str, attempts: int, token: int, bound: int, lost: bool, verified: int }
  var pending: Set[int]
  var drafts: Set[int]
  var visible: Set[int]

  action init = all {
    local' = { phase: "ready", attempts: 0, token: 0, bound: 0, lost: false, verified: 0 },
    pending' = Set(), drafts' = Set(), visible' = Set(),
  }
  action unchangedRemote = all { pending' = pending, drafts' = drafts, visible' = visible }
  action prepare = all {
    local.phase == "ready", local.attempts < 2,
    local' = { ...local, phase: "prepared", attempts: local.attempts + 1, token: local.attempts + 1 },
    unchangedRemote,
  }
  action refused = all {
    local.phase == "prepared", local.attempts == 1,
    local' = { ...local, token: 0, phase: "paused" }, unchangedRemote,
  }
  action send = all {
    local.phase == "prepared", local' = { ...local, phase: "sent" },
    pending' = pending.union(Set(local.token)), drafts' = drafts, visible' = visible,
  }
  // A remote request can finish even after cancellation or local abandonment.
  action commit = {
    nondet id = pending.oneOf()
    all {
      local' = local, pending' = pending.exclude(Set(id)),
      drafts' = drafts.union(Set(id)), visible' = visible,
    }
  }
  action expose = {
    nondet id = drafts.exclude(visible).oneOf()
    all { local' = local, pending' = pending, drafts' = drafts, visible' = visible.union(Set(id)) }
  }
  action loseReply = all {
    local.phase == "sent", not(local.lost),
    local' = { ...local, phase: "uncertain", lost: true }, unchangedRemote,
  }
  action noCommit = all {
    local.phase == "uncertain", pending.contains(local.token),
    pending' = pending.exclude(Set(local.token)), drafts' = drafts, visible' = visible, local' = local,
  }
  action verifyReply = all {
    local.phase == "sent", visible.contains(local.token),
    local' = { ...local, phase: "bound", verified: local.token, bound: local.token }, unchangedRemote,
  }
  action read = all {
    Set("uncertain", "repair").contains(local.phase),
    local' = if (visible.contains(local.token))
      { ...local, phase: "bound", verified: local.token, bound: local.token }
      else { ...local, phase: "repair" },
    unchangedRemote,
  }
  action abandon = all {
    local.phase == "repair", not(visible.contains(local.token)),
    local' = { ...local, phase: "paused", token: 0 }, unchangedRemote,
  }
  action resume = all {
    local.phase == "paused", local' = { ...local, phase: "ready" }, unchangedRemote,
  }
  action idle = all { local' = local, unchangedRemote }
  action step = any { prepare, refused, send, commit, expose, loseReply, noCommit, verifyReply, read, resume, idle }
  action unsafeStep = any { step, abandon }

  val noDuplicates = drafts.size() <= 1
  val validBinding = local.bound == 0 or
    (local.bound == local.token and local.bound == local.verified and drafts.contains(local.bound))
  val safe = noDuplicates and validBinding
  val neverRecovered = not(local.lost and local.phase == "bound")
  val neverStuck = not(local.phase == "repair" and drafts.size() == 0 and pending.size() == 0)

  // Check progress separately. Eventual visibility and fair successful reads
  // are assumptions about the environment, not production safety guards.
  temporal progress = and {
    always(drafts.contains(local.token) implies eventually(visible.contains(local.token))),
    weakFair(read, (local, pending, drafts, visible)),
  } implies always((local.lost and drafts.contains(local.token)) implies eventually(local.bound != 0))
}
