# Fastify migration

F1 records the [Express parent](evidence/FM-001.md) for the v6 migration.
**Full G0 and G1 remain open.** No Fastify cutover, WSU qualification or release acceptance
is claimed. The [wiki](../../wiki/Home.md) describes the running system.

The [design](design.md) takes precedence over the [original proposal](proposal.md).
Use the [implementation plan](implementation_plan.md) and [task list](tasks.md)
for dependencies and acceptance criteria.

## Local F2 scope

F2 ports the internal host and registration work onto F1 commit
`56978ceb8c87dc2d149f74569f2d5e1e562e0e9c`. Local validation excludes
WSU hook verification and repeated performance benchmarking. The internal
composition can be exercised against a declared controller on a real listener
while Express continues to serve production. This establishes a separate
scope for local work without changing the full qualification requirements.

Review the [dependency candidate](evidence/FM-008.md), [typed registration](evidence/FM-009.md),
[route comparison](evidence/FM-010.md), [host admission](evidence/FM-011.md)
[shutdown controls](evidence/FM-012.md) and [minimal controller composition](evidence/FM-013.md). These records describe what
to verify on the assembled candidate. Fresh G1 evidence is pending.

## Reproduce the focused inventory checks

From the repository root with Node 26.15.1, npm 11.20.0, locked dependencies
installed and core built, run serially.

```sh
E=support/specs/fastify-migration/evidence
timeout 300 node --no-experimental-strip-types "$E/generate-FM-002.cjs" --check
timeout 300 node --no-experimental-strip-types "$E/generate-FM-004.cjs" --check
timeout 300 node --no-experimental-strip-types node_modules/mocha/bin/mocha.js --no-config --node-option no-experimental-strip-types --forbid-only --fail-zero --reporter dot --timeout 30000 "$E/FM-002.test.cjs"
```

The F1 trial recorded 32 passing inventory tests. The generators compare
[route identities](evidence/FM-002.md) and [ordering](evidence/FM-004.md)
with committed JSON. To refresh, omit `--check` on both generators in that
order, review both diffs and repeat the checks. Separate F1 disposable trials passed 1,077 of 1,077 adjacent HTTP cases and
the focused compatibility typecheck. See [commands and scope](evidence/FM-001.md)
and the [HTTP matrix](evidence/FM-003.md). Repeat on the assembled candidate.

The [qualification protocol](evidence/FM-005.md), [WSU inputs](evidence/FM-006.md)
and [performance baseline](evidence/FM-007.md) require separate review.
Historical links preserve earlier evidence without carrying results forward.
