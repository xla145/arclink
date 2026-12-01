# ArcLink 0.1.7 release review

Reviewed isolated worktree `/private/tmp/arclink-release-0.1.7` before release commit.

## Fixed

- Desktop controller registry commits atomically before memory publication; corrupt registry stays read-only; failed changes preserve saved records. Added rollback and duplicate endpoint tests.
- Pairing stages unique credential references, cleans only staged credentials on persistence failure, rejects existing endpoints before network/key writes, and persists removal before deleting credentials.
- Pairing bridge uses 190/210-second deadlines, bounded 20-second short-code HTTP calls, and releases the invitation mutex before HTTP.
- Console discards stale device/project/thread results, cleans late subscriptions, and avoids nested buttons.
- Update cleanup closes outgoing controller connections after owned-host cleanup, matching confirmed quit.
- Short-code service bounds requests, payloads, active codes and read time; validates fields/code syntax; prohibits caching; documents HTTPS-only proxy.
- HTTP updater fixture explicitly sets accepted sockets blocking and reads complete headers. This fixes premature close/IncompleteMessage on macOS without changing update assertions.
- Desktop specification synchronized with persistence, deadlines, controller lifecycle and short-code service contracts.

## Verification

- Frontend: 54/54 tests; TypeScript and Vite build pass (release_prepare).
- Desktop Rust: 23/23 tests pass.
- Shared client Rust: 21/21 tests pass.
- Short-code service: 9/9 tests pass.
- Clippy desktop lib: pass, existing nonblocking warnings remain.
- Changed Rust files rustfmt check and git diff --check: pass.

## Limits / follow-up

- Generic Console action error handling may show an old selection's failure after switching devices; actual data responses are isolated. Nonblocking follow-up.
- Existing Rust dead-code/style warnings retained; no unrelated cleanup.
- Unit/build checks do not establish actual cellular performance, signed public artifacts or isolated updater installation. Those require separate post-publication verification.
- No runtime app restart, production mutation, commit or release mutation performed by reviewer.
