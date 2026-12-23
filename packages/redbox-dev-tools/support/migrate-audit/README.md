# Phase 0A static corpus baseline

The sample covers 12 distinct locally available client hooks. Each line of [revisions.txt](revisions.txt) pins one Git snapshot. We used the local remote default revisions containing legacy forms, selecting the last pre-move revision for the hook whose default branch had archived its forms. We excluded the demo, alternate checkouts, portal repositories and third-party service hooks. No client source or repository locations are included here.

From the redbox-dev-tools package directory, with local clones containing the pinned commits, run

```bash
npm run build
bash support/migrate-audit/reproduce.sh /path/to/client-clones/*
```

The script finds each commit locally, extracts its tracked files to a temporary directory in manifest order, runs the CLI with redaction and compares the entire result to [baseline.json](baseline.json). It exits unsuccessfully for missing revisions or any difference. It never checks out a branch or installs hook dependencies.

The scan identified 77 registered modules, 81 shared fragments, 30 other reachable dependencies and 12 unreferenced candidates. Two duplicate files left 198 unique files. Expanded counts include each dependency once per registered module. Fragments added to computed, unresolved or external targets count once per hook if no registered module reaches them. Unreferenced candidates are excluded.

| Pattern | Unique files, summed occurrences | Expanded occurrences |
| --- | ---: | ---: |
| setVisibility | 387 | 677 |
| disabledExpression | 261 | 826 |
| setProp | 67 | 67 |
| updateVisibility | 21 | 21 |
| publish.fields | 7 | 7 |
| setRequired* | 20 | 70 |
| runTemplate | 368 | 633 |
| Unmapped class and component pairs | 242 | 362 |

There were zero read, package or source parse failures. The graph has 22 unresolved relative imports, two dynamic require calls and 19 fragment mutations with computed or unresolved form targets. Some imports refer to portal or generated files outside the snapshots. Counts describe the available static source only. The defence team's separate profile is still needed to prioritise migration work.
