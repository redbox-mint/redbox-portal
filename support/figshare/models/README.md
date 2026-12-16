# Checking Figshare synchronisation protocols

Use Node from the portal's .nvmrc, a Java 21 runtime, curl, tar, sha256sum and GNU timeout. From this directory run

```sh
npm ci --ignore-scripts
npm test
```

The [driver](verify.sh) runs 500 TypeScript simulations with seed 1234, then Quint 0.35.0 with TLC through Apalache 0.62.4. The driver prints the Java and verifier versions. Each verification has a 180 second timeout. Each model must exhaust its bounded state space for `safe`. The separately named witness checks **must** find counterexamples. A verifier error or an unexpected success fails the script.

The driver checks the [release archive](https://github.com/apalache-mc/apalache/releases/tag/v0.62.4) against its published SHA-256 on every run and extracts it into a temporary Quint home. CircleCI caches the archive in `~/.cache/figshare-model`. If checksum verification fails, inspect the file and the upstream release before removing the cached archive and retrying.

Quint 0.35.0 depends on a version of npm's tar package with high-severity advisories. The isolated model package pins tar 8.1.8. Its extraction API changed, so the driver uses the system tar after verifying the checksum. Use `npm test` to set up the verifier. Running Quint's automatic installer directly with this override fails on an empty cache.

## Draft recovery

[Recovery.qnt](Recovery.qnt) covers one record in one verified context, at most two prepared attempts, one lost reply and at most one effective manual abandonment. A fresh integer identifies each attempt and its matching draft. Figshare can commit once per POST, before or after local cancellation. Listing visibility can lag indefinitely. Only remote actions and properties inspect hidden truth. A successful read represents a unique, fully verified article. Credential, owner and multiple-match rejection are implementation checks. No external absence oracle is assumed.

Local run on OpenJDK 21.0.2 with TLC2 2026.12.14.200719 and Apalache 0.62.4, build 7954daf.

| Check | Generated | Distinct | Result |
| --- | ---: | ---: | --- |
| Safe rule, binding and conditional progress | 76 | 31 | Exhausted at depth 10 with an empty queue, no violation |
| Unsafe abandonment on an empty listing | 143 | 62 | Two drafts after the second commit |
| Claim that recovery never succeeds | 72 | 31 | Recovered a committed draft after losing the reply |
| Claim that unresolved repair is unreachable | 70 | 31 | A request never committed and the read was empty |

The last three counts are witness searches and can vary with exploration order. Safety holds without fairness within these bounds. The separate temporal property assumes eventual visibility of committed drafts and weak fairness of successful recovery reads. This requires a scheduled worker or operator resume, continued eligibility and working access. Under these assumptions a committed draft with a lost response is eventually bound. A permanently failed request can remain in repair. The model does not establish provider consistency, uniqueness across separate records, transport behavior outside the worker, or publication safety.

## Trace to implementation

See the [controlled HTTP and Mongo tests](../../../packages/redbox-core/test/services/figshare-queued.test.ts). The fixture counts every article POST and keeps hidden drafts in memory. A model token is represented by the persisted create operation. A verified binding is the matching article ID and verifiedId. A queued retry with evidence invokes read again. The model omits that scheduling step.

| Actions | Mocha example and outcome |
| --- | --- |
| prepare, refused, resume, prepare, send, commit, expose, verifyReply | “discards a create refused before sending” changes the generation at the durable checkpoint. Zero POSTs before refusal, then one bound draft. |
| prepare, send, commit, loseReply, read, abandon, resume, prepare, send, commit | “retains create evidence after drop through abandonment and resume” reproduces the unsafe prefix. The old rule gave two drafts. Both admin modes now refuse and the next worker reuses the first. The save variant restores visibility after another empty read. |
| loseReply, commit, read, expose, read | The “late” variants destroy the response before committing. The remote operation can finish after a local retry. The token remains and the next resume binds the sole draft. |
| commit, loseReply, expose, read | “retains create evidence after http” covers a committed 400. “recovers under the original owner” changes investigator before recovery. The prior failed outcome is retained. |
| loseReply, noCommit, read, idle | The “uncommitted” variants see the same empty listing as a hidden draft, keep the token and stay in repair with one POST and zero drafts. |
| read with conflicting evidence | “refuses ambiguous, wrong-owner and inaccessible draft matches” and “rejects a token change between the recovery read and worker checkpoint” cover cases abstracted out of the successful model read. |

## Exploring races

The default `step` checks the fixed protocol against every listed property. The witness tables describe the **previous** rules, enabled only by `unsafeStep`. An expected counterexample must still reproduce there. Operator confirmations assume accurate, request-specific evidence from the provider. Keep single-process transformations in the TypeScript property tests.

For a quick replay after installation, run the deterministic examples or search for one violation with the TypeScript backend. The second command should exit nonzero and print a trace.

```sh
./node_modules/.bin/quint test Handover.qnt --backend=typescript --seed=1234
./node_modules/.bin/quint run Publish.qnt --backend=typescript --step=unsafeStep --invariant=atomicPublication --seed=1234 --max-samples=500
```

### Delayed publication

[Publish.qnt](Publish.qnt) starts with generation 1 ready to publish. Generation 2 changes metadata, files and embargo in [worker order](../../../packages/redbox-core/src/services/figshare-v2/worker.ts#L540). The worker sees the exposed version and the curation lock. A curator return cancels the first request. The positive test follows that return through successful resubmission. A newer save waits for visibility or a confirmed return. The worker carries the observed version forward when submitting the next generation. This assumes no unrelated publisher advances the version.

| Witness | Trace and assumption to verify |
| --- | --- |
| `atomicPublication` | Lose the first reply, save, supersede, update metadata, then deliver the first POST. The new metadata publishes with the old files and embargo **if** Figshare reads the mutable draft at delivery. |
| `noFalseConfirmation` | Commit generation 1 but hide its version. Submit generation 2 against the old visible version. Expose generation 1 and retry. Its version bump satisfies the check for generation 2. This also works with immutable snapshots if reads lag and edits remain possible. |
| `noDuplicateReset` | A hidden commit passed the old [reset checks](../../../packages/redbox-core/src/services/figshare-v2/admin.ts#L109). Resume submits the same content again. Two versions require a provider that accepts both POSTs. Reset itself sends no POST. |

### Lease handover

[Handover.qnt](Handover.qnt) explores one delayed HTTP mutation at a time. Two ticks expire W1's renewable lease. W2 takes over with a stable lease and a newer eligible generation. The safety check protects W2's Mongo checkpoint and a single verified create. A late create can leave W2 in repair with the token retained. [Recovery.qnt](Recovery.qnt) covers later recovery reads.

| Witness | Trace after takeover |
| --- | --- |
| `metadataCurrent` | W2 writes generation 2. W1's delayed update overwrites it. W1 loses its checkpoint while [W2 records the generation 2 hash](../../../packages/redbox-core/src/services/figshare-v2/worker.ts#L319). A later sync can detect the mismatch. |
| `filePresent` | W2 reselects unchanged bytes. [Asset mirroring](../../../packages/redbox-core/src/services/figshare-v2/managed-assets.ts#L61) can restore a deleting receipt to available from the remote listing. W1's delayed delete removes that file despite losing its checkpoint. |

The worker records pending metadata before sending and requires confirmed settlement after a lost checkpoint. A deleting receipt cannot be reactivated from a listing. Once the file disappears, replacement uses a fresh ID. The deterministic tests cover recovery from both waits. Multipart transport and operator-approved resume are outside this model.

### Cleanup and ordinary saves

[Cleanup.qnt](Cleanup.qnt) checks one conditional [projection](../../../packages/redbox-core/src/services/figshare-v2/worker.ts#L683) and subsequent [asset reconciliation](../../../packages/redbox-core/src/services/figshare-v2/managed-assets.ts#L23). The original attachment is selected throughout. A stale form restoring that attachment reuses the available receipt because local bytes are retained. A save before projection makes the version check fail.

The `preserveSelection` witness needs a different payload. A form opened **after** projection saves the ignored URL without its receipt key. The old rule found no desired hosted key or link. The deletion loop then targets the receipt-owned file. This assumes the form can lose the key and Figshare accepts deletion on the editable article. It makes no claim about historical published versions. After deletion, two separate tests replay another tab saving the old attachment (upload) or the receipt URL (repair).

The fixed mirror recovers the unique receipt before selecting entries. Ambiguity and deliberate deselection are separate implementation cases.

### Local verification

With Node 24.22.1, OpenJDK 21.0.13.1 and the pinned tools, TLC exhausted 47 distinct states for publication, 74 for handover and 24 for cleanup without violating `safe`. All six previous counterexamples reproduced under `unsafeStep`. The eight deterministic examples passed.

The [Mongo and HTTP tests](../../../packages/redbox-core/test/services/figshare-queued.test.ts) cover delayed replies, competing work, pre-send refusals and attempt-specific admin recovery. The [asset tests](../../../packages/redbox-core/test/services/figshare-managed-assets.test.ts) cover deletion during reselection and the receipt key disappearing from a projected URL. The fixtures do not establish live provider behavior or which form serializers lose keys.

### Reviewed administration corrections

[Preview.qnt](Preview.qnt) covers the separate preview and sync writes in
[admin-commit.ts](../../../packages/redbox-core/src/services/figshare-v2/admin-commit.ts).
A claim spends one review. The lease advances the reviewed revision once, including
an exclusive insert for reviewed absence. A competing writer can advance the
revision after verification, or the lease can expire. The sync CAS records work
and correction evidence together. A crash can leave the preview applying, and
the bounded correction history can later evict that evidence. Recovery reads
the correction without starting another attempt.

Two callers compete for one review and one target. An independent worker can
claim the lease before either caller or take over an expired lease. One source
import may also change the revision. Expiry and lease loss remain in the safety
history even if a later transition changes the preview state. Only a successful
claim enables work. Either caller can recover a committed result. The model
combines successful release with commit. It cannot establish atomicity
between a separate record or provider read and the sync CAS, or eventual resolution
after a crash. The [Mongo tests](../../../packages/redbox-core/test/services/figshare-admin-commit.test.ts)
exercise real claims, the exclusive insert, changed evidence, late publication
visibility and failures on either side of the outcome write.

TLC exhausted 154 distinct states at depth 10 for `safe` (505 generated).
Each preview produced at most one effect, and no invalidated review changed
the target. The two negative controls reproduced duplicate work after replay
and a stale write. The five deterministic examples cover recovery, eviction,
a competing import, worker takeover and an expired claim that violates safety.
In separate mutation checks, allowing an expired claim, allowing a second
claim during apply and removing the final owner check each violated `safe`.
