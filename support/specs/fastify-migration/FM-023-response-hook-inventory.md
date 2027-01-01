# FM-023 response compatibility hooks

The production portal installs the following hooks during HTTP preparation.
The RecordTypes pilot inherits them through Fastify encapsulation.
[Portal host](../../../packages/redbox-core/src/application/portal/host.ts)

| Hook | Current behavior | Follow-up retirement condition |
| --- | --- | --- |
| Page empty-error `onSend` | On page-enabled hosts, an absent payload for a non-HEAD error gets `Content-Length: 0` and loses `Transfer-Encoding` when session persistence is unnecessary. | Consolidate into a transport-wide empty-response path once page, parser and auth denials preserve their headers and session save behavior. |
| Selected reference `onSend` | For selected reference, query, download, identity, mutation, integration and progress bindings, emits length zero for empty non-HEAD errors. Identity, mutation, integration and download bindings retain their session-end exception when a session must be saved or touched. | Retire after the common response path derives the same session-aware result. Exercise fresh, persisted and modified sessions, `saveUninitialized`, and response hooks that substitute a payload. |
| HTTPS reference `onRequest` | Emits `Cross-Origin-Opener-Policy: same-origin-allow-popups` for the selected bindings on HTTPS configurations, including early parser and policy denials. Page-enabled hosts also apply page headers in their own `onRequest` hook. | Consolidate header ownership when reference-only hosts and early errors receive the same HTTPS header. Qualify HTTPS and HTTP public URLs, with and without pages. |

Compare status, body, `Content-Length`, `Transfer-Encoding`, COOP and session
effects on raw HTTP. Include HEAD and early denials before running Bruno and
Playwright through the production host.
