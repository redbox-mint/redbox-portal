# Checking Figshare draft recovery

Use Node from the portal's .nvmrc, a Java 21 runtime, curl, tar, sha256sum and GNU timeout. From this directory run

```sh
npm ci --ignore-scripts
npm test
```

The [driver](verify.sh) runs 500 TypeScript simulations with seed 1234, then Quint 0.35.0 with TLC through Apalache 0.62.4. The driver prints the Java and verifier versions. Each verification has a 180 second timeout. The last three runs **must** find counterexamples. A verifier error or an unexpected success fails the script.

The driver checks the [release archive](https://github.com/apalache-mc/apalache/releases/tag/v0.62.4) against its published SHA-256 on every run and extracts it into a temporary Quint home. CircleCI caches the archive in `~/.cache/figshare-model`. If checksum verification fails, inspect the file and the upstream release before removing the cached archive and retrying.

Quint 0.35.0 depends on a version of npm's tar package with high-severity advisories. The isolated model package pins tar 8.1.8. Its extraction API changed, so the driver uses the system tar after verifying the checksum. Use `npm test` to set up the verifier. Running Quint's automatic installer directly with this override fails on an empty cache.

## Scope and results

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
