# dsh-enhance

One filter in front of every message: turn a task into a task order, keep the original verbatim, never block a request.

Extracted from Evolution Engine, where it did not belong.

- **EN switch** next to the composer: on rewrites every message (`strengthenMode: all`), off leaves them untouched.
- Failure or timeout passes the original through untouched — it can never block a send.
- Config: `chain` (providers), `strengthenTimeoutMs`, `strengthenMaxChars`.

Tests: `node --test test/*.test.mjs`
