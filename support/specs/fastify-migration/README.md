# Fastify migration

F1 records the [Express parent](evidence/FM-001.md) for the v6 migration.
**G0 remains open.** No Fastify cutover, WSU qualification or release acceptance
is claimed. The [wiki](../../wiki/Home.md) describes the running system.

The [design](design.md) takes precedence over the [original proposal](proposal.md).
Use the [implementation plan](implementation_plan.md) and [task list](tasks.md)
for dependencies and acceptance criteria.

## Reproduce the focused inventory checks

From the repository root with Node 26.15.1, npm 11.20.0, locked dependencies
installed and core built, run serially.

```sh
E=support/specs/fastify-migration/evidence
timeout 300 node --no-experimental-strip-types "$E/generate-FM-002.cjs" --check
timeout 300 node --no-experimental-strip-types "$E/generate-FM-004.cjs" --check
timeout 300 node --no-experimental-strip-types node_modules/mocha/bin/mocha.js --no-config --node-option no-experimental-strip-types --forbid-only --fail-zero --reporter dot --timeout 30000 "$E/FM-002.test.cjs"
```

The trial recorded 32 passing inventory tests. The generators compare
[route identities](evidence/FM-002.md) and [ordering](evidence/FM-004.md)
with committed JSON. To refresh, omit `--check` on both generators in that
order, review both diffs and repeat the checks. Separate disposable trials passed 1,077 of 1,077 adjacent HTTP cases and
the focused compatibility typecheck. See [commands and scope](evidence/FM-001.md)
and the [HTTP matrix](evidence/FM-003.md). Repeat on the assembled candidate.

The [qualification protocol](evidence/FM-005.md), [WSU inputs](evidence/FM-006.md)
and [performance baseline](evidence/FM-007.md) require separate review.
Historical links preserve earlier evidence without carrying results forward.
