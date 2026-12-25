# Effect Hook Execution Verification Handoff

This page records reproducible checks for the Effect-based record-hook
execution change. Commands are run from the repository root.

## Toolchains

- Current host checks use Node 26.15.1 from the root `.nvmrc` and npm 11.20.0.
  The original host smoke check used Node 24.
- Container smoke toolchain: the development image's Node 26 runtime. Confirm
  with `sudo -n docker exec development-rbportal-mount-1 node --version` while
  `npm run dev:run` is running.

## Effect 4 compatibility

Core pins Effect to `4.1.2`. Native Effect hooks and custom publishing layers
must use Effect 4 as well; Effect 3 values belong to a different runtime.
Promise, Observable, and plain-value hook interfaces retain their existing
behavior. The PDF hook still uses its own Effect `3.22.1` runtime internally and
returns an Observable at the record-hook boundary.

The original migration used the [upstream Effect 4 migration guide](https://github.com/Effect-TS/effect/blob/effect%404.0.2/MIGRATION.md).
Service keys use `Context.Service`, timeout fallbacks use
`Effect.timeoutOrElse`, and callback adapters use `Effect.callback`.
Retry schedules retain bounded attempts and capped exponential delays, and
logger adapters read annotations from the executing fiber.

## Focused checks

Run the packages' own test scripts so their Mocha setup is applied. Core's
`.mocharc.js` loads tests through ts-node in transpile-only mode; run the
focused type check separately to check the Effect callers and their fixtures.

```sh
npm run compile:server

cd packages/redbox-core
npm run typecheck:effect
npm test
cd ../..

cd packages/sails-hook-redbox-storage-mongo
npm test
cd ../..
```

The action-execution and RecordsService suites cover legacy characterization,
deterministic retry scheduling, native Effect actions, supervised teardown,
cross-layer save boundaries, bounded detached audit finalization, replacement
projection for partially completed detached work, non-overlapping timeout retry
policy, audit queue payloads, and public response safety. Operation logs emit a
single final `record_hook_operation_completed` event per execution; the
save-boundary event is `record_hook_operation_dispatched`.
The Mongo suite covers bounded summary sanitization and persistence.

## Container smoke check

Use the [full development build](Compiling-and-running-the-development-environment.md) before mount startup. Run the HTTP check from a second terminal after the portal reaches readiness.

```sh
export REDBOX_SESSION_SECRET="$(openssl rand -hex 32)"
APP_URL=http://localhost:1500 npm run dev:all
curl -fsSL -D - -o /tmp/redbox-home.html http://localhost:1500/
```

The compose interpolation maps `APP_URL` to `REDBOX_PUBLIC_URL` unless already set. A healthy stack
redirects `/` to the branded home route and returns `200 OK` for the rendered
ReDBox page. Container logs should include structured
`record_hook_action_completed`, `record_hook_operation_dispatched`, and one
`record_hook_operation_completed` event per execution;
raw hook arguments and execution summaries must not appear in business-record
payloads.

## Cancellation and drain

Promise and plain-value results retain their existing values; Observables retain
first-value semantics. Configured legacy Promise, Observable and Effect containers
may hide non-cancellable I/O, so an action timeout ends its outer wait but retains
the actual result lifetime. Timeout retry is suppressed until cancellation can be
proved; a container type alone is insufficient. A never-settling legacy container
therefore causes an observable stop deadline failure and retains its dependencies.
Native executor actions with a cooperative cancellation contract still interrupt.
Record hooks and notification success callbacks receive their own admitted
completion scope, including when launched by a worker or schedule. Their final
writes and the record audit stay admitted after the initiating request/job ends.
A failed queue drain deadline retains those scoped completion permissions for
cleanup retry; unrelated callers remain denied. The PDF hook still uses its own Effect 3 runtime internally and
returns an Observable at the record-hook boundary.
