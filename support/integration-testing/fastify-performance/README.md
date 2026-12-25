# Express baseline / FM-047 replay

[FM-005](../../specs/fastify-migration/evidence/FM-005.md) fixes the protocol.
This harness runs the complete production portal composition with the bundled
synthetic `dataRecord` configuration, real standalone Mongo 9, Solr 10 and FS
attachments. It does not qualify WSU or a release image. No application source,
dependency version or supported HTTP contract is changed.

Select Node 26.15.1/npm 11.20.0, rebuild core first, then run all commands serially
with external timeouts. Reserve the host for the benchmark. Only containers with recorded IDs and matching run and capture labels qualify for cleanup among
`fm007-*` containers. `start` creates
an invoking-UID-owned `fm007-state` (or `fm007-state-SUFFIX`) directory with the
`.fm007-disposable-state` ownership marker. Existing unmarked directories, unsafe
names and symlinked state/ancestors/markers are rejected. The same guard runs
before services, resets and cleanup deletions, including `all` failure cleanup. Ports are fixed
in `protocol.cjs`; Solr also reserves its stop port 18571. Check availability first.
The attachment filesystem must have at least 20 GiB free. Do not lower the portal's
10 GiB disk threshold. Preserve artifacts outside temporary state.

Use an isolated clean committed descendant of the reconciled Express revision.
Set FM007_CAPTURE_SHA to its independently approved full SHA and FM007_BASE_IMAGE
to the locally inspected full sha256 image ID of a compatible, trusted Node/npm
base. Use an exclusive local Docker daemon and a builder sharing its image
store. Disable registry access externally during capture. Build networking
flags alone do not isolate FROM resolution. Keep other tag writers stopped
throughout setup and capture. Prepare the required local tag once, reusing an
existing tag only when it already identifies the approved base.

```bash
set -euo pipefail
[[ "$FM007_BASE_IMAGE" =~ ^sha256:[0-9a-f]{64}$ ]]
[[ "$(timeout 10 docker image inspect -f '{{.Id}}' "$FM007_BASE_IMAGE")" == "$FM007_BASE_IMAGE" ]]
export FM007_BASE_REF="localhost/redbox-fm007-base:${FM007_BASE_IMAGE#sha256:}"
existing=$(timeout 10 docker image ls --filter "reference=$FM007_BASE_REF" --format '{{.Repository}}:{{.Tag}}')
if [[ -z "$existing" ]]; then
  timeout 10 docker image tag "$FM007_BASE_IMAGE" "$FM007_BASE_REF"
fi
[[ "$(timeout 10 docker image inspect -f '{{.Id}}' "$FM007_BASE_REF")" == "$FM007_BASE_IMAGE" ]]
```

The freezer checks that exact tag before and after using it in FROM. It
requires the exact ordered base prefix and one new, nonempty COPY layer.
The only permitted suffix is a single canonical empty tar diffID (1,024 zero
bytes) that BuildKit may emit for WORKDIR. The artifact records the full
imageLayers array, snapshotLayer and workdirLayer (null when absent).
All disposable runtime and access probes have a one-CPU, 2 GiB limit.

Supply absolute,
disjoint FM007_OUTPUT, FM007_ARTIFACTS and FM007_STATE paths beneath existing
private external directories. The first two must be new. Reserve a fresh external
FM007_RAW_ARCHIVE file outside all three. Keep all variables exported.

Run freeze and all samples with the same nonzero numeric UID and GID. The
overlay assigns the snapshot to those IDs without widening source permissions.
Before archiving, isolated no-network containers check Node/npm, owner syntax,
module loading and access to the bundled files as the sample user. These
checks do not start the application. Rebuild the server dependencies, demo
hook and public assets before capture if they are missing or stale. With
rootless Docker or user namespaces, confirm the IDs map to writable state and
output mounts on the host. The image-only probe cannot verify bind mounts.

```bash
set -euo pipefail
umask 077
source ~/.nvm/nvm.sh
nvm use
h=support/integration-testing/fastify-performance
timeout 600 npm run compile:core
timeout 30 node --test --test-concurrency=1 "$h/protocol.test.cjs" "$h/capture.test.cjs"
timeout 3600 node "$h/freeze.cjs"
FM007_IMAGE=$(node -p 'require(process.env.FM007_OUTPUT + "/artifact.json").image')
export FM007_IMAGE FM007_BATCH=express-01
timeout 180 node "$h/run.cjs" start
FM007_TLS=true FM007_TLS_CERT="$FM007_STATE/tls/cert.pem" \
  timeout 600 node "$h/sample.cjs" proxy-W3-0-c1 "$FM007_OUTPUT/tls-smoke" --smoke
timeout 180 node "$h/run.cjs" clean
timeout 43200 node "$h/run.cjs" all
```

`freeze.cjs` copies the current built tree, assets and physical installed package
graph into an immutable overlay on the recorded local Node 26 image. The saved
Docker archive, image metadata, every tracked lock hash, installed package manifest,
source/tree SHA and harness digests identify the measured artifact. It is a saved
current-build baseline, not a claim that inherited installed dependencies match
every lock entry or that the overlay is the final production runtime target.
The clean release graph/user/platform gates remain FM-044–046.

The fixture manifest selects the real Mongo storage extension and bundled forms.
`owner.cjs` calls `createPortalHost` without replacing domain factories or
repositories. Its loopback diagnostic server seeds/verifies state and exposes
owned stop/drain; it is outside timed paths. Diagnostic logs are suppressed with
the existing `nothingLogger`, identically across samples. Node runs nonroot as the
invoking UID/GID, with one CPU/2 GiB and `--max-old-space-size=1024`. Mongo and Solr
have the exact FM-005 resource limits; Nginx is limited to 256 MiB. All share the
two host CPUs, without CPU affinity. The generator is the host Node process.

After the owner launches, a 180-second monotonic deadline covers readiness
through seed admission. The harness verifies owned listeners and global
`/readyz` (HTTP 200 and JSON `ready: true`) before the seed phase command
and again immediately before seeding. Each startup HTTP probe is capped at
five seconds or the remaining budget, whichever is shorter. The result field
`startupElapsedMs` is diagnostic only. This wait remains inside the 600-second
attempt limit and outside warmup, measurement and drain.

Each attempt drops four guarded databases and the persisted Solr index, clears
attachment disks, and starts a fresh portal owner. The real storage service creates 1,000 deterministic measured
and 100 warm records at server revision zero, with exactly 8,192 UTF-8 metadata
bytes each, deriving brand/type/form/workflow/ACL inputs from the selected production configuration. No extra template record is persisted. Initial Solr data is
bulk-loaded using the selected service's actual `SolrDocument`/`preIndex` mapping,
then committed. This preparation is outside the timed workload. Initial indexing
is not artificially mixed into request throughput.

W1/W3 round-robin the full namespace. W2 has a disjoint singleton set per worker
(measured records 0–3 or warm records 0–3) and alternates the exact 1,024-byte patch
on every PUT. Seed ETags are fetched before timing; each successful response must
advance the revision by one and supply its new tag. No refresh GET is issued in
the timed window. Search remains queued with four workers/locks, other queue
defaults remain unchanged, and Agenda polls every 0.1 seconds. Every affected
record, audit count and final Solr title is verified after drain. Warm audits,
completed queue/history rows and warm index documents are cleared before timing;
all 1,000 measured records are reverified at seed revisions and metadata hashes.

The 1 MiB/32 MiB deterministic files are stored on the real FS primary disk through
the selected datastream service. Streams must consume all bytes and match SHA-256;
TTFB and last-byte completion are separate metrics. The agent validates login,
ACLs, v2 fields, HTML title/record/form bootstrap, unauthorized access and strict
missing-precondition refusal before each sample. Sessions remain persisted/touched.

HTTP/1.1 keepalive is enabled with one persistent connection per closed-loop
worker. Compression is explicitly `identity`/off; proxy buffering is off and
upgrades/forwarded headers are configured in the retained Nginx file. Direct uses
empty root; proxy uses `/research` with explicit loopback trust. Nginx also offers
a real terminated-TLS control, using a disposable self-signed IP certificate
generated by `run.cjs start`. A smoke with `FM007_TLS=true` and
`FM007_TLS_CERT=$FM007_STATE/tls/cert.pem` verifies a Secure cookie. TLS is not
silently included in the HTTP timing comparison. Socket/Companion/adverse-network
qualification and actual institution proxy/operator inputs remain separate gates.

No short smoke qualifies: `sample.cjs CELL OUTPUT --smoke` requires an explicitly
identified image and a new external attempt directory; every result has
`smoke:true` and `valid:false`. All modes forbid live source mounts.

`run.cjs start`/`run`/`clean` split lifecycle for diagnosis. `FM007_CELLS` selects
comma-separated cells and `FM007_BATCH` labels an entire five-sample rerun; neither
permits selecting individual favorable repetitions. Existing attempt directories
cannot be overwritten. `attempts.jsonl` records start/finish/failure, including
outer timeouts. Every attempt retains its own result; failures stop the driver.
Always run `clean` on an interrupted diagnostic run. It removes owned containers,
anonymous volumes, mutable app/attachment state and disposable TLS keys.
Preserve the TLS fixture privately before clean if exact replay is needed.
If startup fails before ownership is recorded, no cleanup is authorized.
If an ID is missing or mismatched, stop and investigate manually. Never remove
a container by name. Use a single operator and an isolated Linux host with a
local Docker daemon, private container PID namespaces, visible procfs TCP tables
and free fixed ports. Keep state private and free of bind aliases. A new run
requires absent or empty marked state. Host networking requires external network
isolation throughout startup and execution. Listener checks require shell and
ls inside each image and access to the serving process file descriptors.

`requests.jsonl.gz` retains per-request monotonic start/first-byte/end, status,
errors, bytes, SHA-256, reused-connection flag, cell/worker/record and revisions.
Scheduling stops at 120 seconds. Late completions remain separate and cannot
increase timed throughput. Latency quantiles include all successful offered work,
including late completions, with late latency also retained separately. Completion plus owned queue drain shares one bounded
60-second budget. Unexpected errors/timeouts, fewer than 100 timed completions,
wrong bytes/fields/revisions, failed/draining queues or leaked pools reject a run.

Node RSS/heap/cumulative CPU/resource usage and host/provider/proxy/generator
CPU/RSS/cgroup/pressure observations are sampled every second. Telemetry and seeds
are compressed after stop. With raw logs present, `report.cjs` independently
recomputes request metrics and checks telemetry coverage. `--save-resources`
preserves the derived CPU/RSS/heap/provider summaries bound to each unchanged
`result.json` SHA-256. Without raw logs, reporting uses the per-attempt results
and `resource-summaries.json`; the external archive is optional. Invalid completed
attempts retain error/timeout metrics and their disposition, and cannot enter
aggregates. All five valid samples are aggregated with median/min/max and
`(max-min)/median*100`. CPU percentages use one core = 100%; proxy/provider RSS sums
can include shared pages. Retained memory is captured immediately after queue
drain and separately after verification. Raw cgroup throttling and host conditions
are retained to investigate noise and generator/proxy saturation.

FM-047 must reload the saved Express image (`gzip -dc ... | docker image load`),
capture the candidate independently, and run complete five-sample pairs in the
fixed E/F, F/E, E/F, F/E, E/F order, resetting between every owner. This Express-only
driver intentionally does not implement candidate selection or make a Fastify
performance claim. Preserve the protocol/client/seed/configuration and resource
limits; any necessary host bootstrap adapter change must be identified and reviewed.
Above-10% variability requires investigation and complete affected-cell repeats;
generator/proxy saturation requires another runner and recapturing both baselines.
Never compare a different setup to this local baseline. Final deterioration remains
`(F_p95/E_p95-1)*100` / `(1-F_throughput/E_throughput)*100`, independently per cell.

Complete all repeats before saving summaries. Keep each batch distinct.
Review attempt counts, invalid runs, variability and saturation before sealing.
The archive command verifies members and keeps all raw originals.
Keep both archives and manifests durably. Use the unchanged capture harness.

```bash
timeout 120 node "$h/report.cjs" "$FM007_OUTPUT" --save-resources
timeout 1800 python3 "$h/archive-raw.py" create --root "$FM007_OUTPUT" \
  --archive "$FM007_RAW_ARCHIVE" --measured-harness "$h"
timeout 600 python3 "$h/archive-raw.py" verify --root "$FM007_OUTPUT" --archive "$FM007_RAW_ARCHIVE"
timeout 120 node "$h/report.cjs" "$FM007_OUTPUT"
```

An existing summary is preserved on replay. For independent verification use
`--verify-raw --raw-root DIRECTORY` with the verified extracted archive.
Historical FM-007 data and review identities remain at
`687880e63e724c5ebe5276f9fb2188486005ee25`. Never reuse them for this capture.
