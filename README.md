# dsh-enhance

One filter before every message: rewrites a task into a task order, keeps the original, never blocks a send.

- **EN switch**: on = rewrite everything (`strengthenMode: all`), off = untouched.
- Failure or timeout passes the original through.
- Config: `chain`, `strengthenTimeoutMs`, `strengthenMaxChars`.

Tests: `node --test test/*.test.mjs`
