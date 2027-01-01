# Migration evidence archive

The [manifest](manifest.json) lists original repository paths, byte counts and SHA-256
checksums at source revision `8d884527f0615b30ffa7459b35f5aef67e4adc0b`. The checkout
contains the data needed to restore these files offline without Git history or installed
packages. Current qualification still requires fresh tests, witness receipts and guard mutations.

## Inspect or restore

Run from the repository root with Node 26. Give `show` an original path from the
manifest. Redirect binary output to a file. The restore directory must be new.

```sh
tool=support/tooling/fixture-history.cjs
scratch=$(mktemp -d)
node "$tool" verify
node "$tool" show support/specs/fastify-migration/evidence/FM-043-test-accounting.json > "$scratch/titles.json"
node "$tool" restore "$scratch/originals"
node "$tool" verify . "$scratch/originals"
```

`verify` checks compressed lengths and hashes, the pinned ordered list of original file
identities, and every decoded byte count and hash. With an originals directory it also
compares the bytes directly. Restore writes only the archived files at their original
relative paths. Copy retained harnesses and other inputs into the scratch tree before replay.

The first 211 entries are concatenated in manifest order and compressed as a single
gzip stream in `evidence.gz`. The final two entries are independent gzip files in
`test/fixtures/sails-retirement/`. Core configuration tests decompress only these two,
check their original hashes and compare the 195 retained examples from 474 fixtures to
the typed samples and real loader. Inventory and acceptance retain independent
provenance, order, strict shapes, dispositions and typing exceptions.

Repack with the same Node and zlib versions for byte-identical compressed output.
The packer uses gzip level 9 without timestamps or source filenames and refuses to overwrite files.

```sh
node "$tool" pack "$scratch/repacked" "$scratch/originals"
cmp support/specs/fixture-history/manifest.json "$scratch/repacked/support/specs/fixture-history/manifest.json"
```

## Performance

FM-007 includes 150 attempt results, summaries, installed packages and resource records.
FM-047 includes `comparison.json` and `r5-comparison.json`. Keep the selected
[express-02 baseline and variability caveats](../fastify-migration/evidence/FM-007.md)
with these observations. New measurements cannot reproduce historical timings.

For the [FM-047 comparator](../fastify-migration/evidence/FM-047-data/compare.cjs),
combine the restored attempts with the retained baseline and harness. Set
`candidate_directory` and `candidate_batch` to a separate candidate run directory
with raw telemetry and its batch name.

```sh
evidence=support/specs/fastify-migration/evidence
mkdir -p "$scratch/originals/support/integration-testing"
cp -R support/integration-testing/fastify-performance "$scratch/originals/support/integration-testing/"
cp "$evidence/FM-007-data/baseline.json" "$scratch/originals/$evidence/FM-007-data/"
cp "$evidence/FM-047-data/compare.cjs" "$scratch/originals/$evidence/FM-047-data/"
node "$scratch/originals/$evidence/FM-047-data/compare.cjs" "$candidate_directory" "$candidate_batch"
```

## Test accounting

FM-043 includes the title ledger and the original, r8 and r9 historical mutation reports.
The ledger preserves legacy, retired and default title mappings and exceptions.
The two archived Sails reports cover 7,145 historical HTTP cases and the released-v5
P4 receipt. They do not establish equivalent coverage in the current test suite.
The active authorization inventory, route ordering and recovery fixture remain separate.

## Browser captures

The 46 files under FM-013, FM-031, FM-032, FM-040 and FM-050 preserve recorded
screenshots and metadata. Use the path in the link title or manifest to select a capture.

## Persistence

Waterline P0 supplied the model inventory and the MongoDB 8 EJSON capture.
Prisma cache P5 supplied the operational samples and distributions. See the
[Waterline catalogue](../waterline-retirement/evidence/README.md) and
[Prisma cache validation](../prisma-cache-persistence/p5-validation.md) for conclusions.
