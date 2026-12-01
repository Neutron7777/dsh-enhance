# Changelog

## Unreleased

- Extracted from Evolution Engine: the rewriter now lives in its own plugin.
- EN switch asks nothing; on = every message rewritten (`strengthenMode: all`).
- Failure or timeout passes the original through untouched.
- Contract tests (`test/e2e.test.mjs`): original text survives verbatim, failed rewrites are dropped.
