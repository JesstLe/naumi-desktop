# Fable 5.2 context and output capacity

## Module and ownership
Bundled model capacity only; baseline e3f08da38272bd3b4547bc6b5c86df397d166e9c, branch codex/fable-context-1m-20261204. One functional slice. Existing shared dirty files are untouched.

## Interface and state
A pure bundledModelCapacity adapter matches exact wire ID claude-fable-5-2, never the display label. Stage applies it before final validation/hash; BundledModels applies the same policy to a copy before constructing native routes. No new execution path, model selection, credential storage, backend catalog, or retry path.

## Implementation
Fable contextWindow is 1000000 and maxTokens capacity metadata is 128000. Official Claude Platform model overview, checked 2026-12-04: https://platform.claude.com/docs/en/models/fable-5-2/overview declares 1M context and 128K output. This is not proof that the existing third-party channel offers the same maximum. Other models, input capabilities, routing, URL, credentials and history remain unchanged. Ordinary provider-default requests still omit implicit output limit fields; explicit caller and compaction limits remain supported.

## Verification
Existing baseline: 21/21 pass. New regression against original code: exit1, actual 128000 vs expected 1000000. Focused staging/native catalog/recovery/migration/output-policy suite: 50/50 pass, exit0. Source fixtures and loopback only; zero real supplier calls. Evidence and copy-only rollback: C:/NaumiDiagnostics/fable-context-1m-20261204/.

## Delivery state
Source change only; no installer, published asset, original profile, active process, production sidecar or remote server modified. Existing 0.4.26 release remains immutable; installed clients need a later verified release to receive this change. No claim that a running client has already adopted these values.

Final regression: 1393/1393 PASS, exit0. Initial full-suite failures were missing isolated-worktree dependencies (desktop dependencies, offline CUA, bundled operations Python); after restoring those declared inputs, all tests pass without business-code changes. Actual immutable 0.4.26 configuration exercised through the new staging and native adapter: 14 models, exactly one changed, 1M/128K, no implicit output ceiling, source byte-identical and zero network. Copy-only rollback restored six files and baseline 21/21 PASS. No new release was requested in this configuration question; current installer remains 0.4.26.
