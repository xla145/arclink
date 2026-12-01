# Validation — 2026-12-01

## Scope and evidence
User reports cellular + selected relay route, with very slow/absent conversations after successful connection. Mac HTTPS probes returned 200 with approximately 1.5 s cold and 0.35–0.45 s reused responses; these are not a phone RPC benchmark. No relay/server configuration changes made.

## Rust
- `cargo test -p agent-bridge-client --locked connection::tests`: 14/14 passed. Log `/tmp/arclink-relay-latency-rust-tests.log`.
- Read fixtures cover 9 allowlisted methods with withheld server replies, incompatible Hello, denied Open ACK, exactly-once submission, oversized fallback and mutation/unknown ordering.
- Full crate: 20/21 passed; `endpoint::tests::relay_only_pairing_waits_for_approval_and_delivers_success` timed out after about 20.3 s at endpoint.rs:440 (full and isolated command outputs returned directly by tools, no durable log). The pairing path does not call modified `BridgeConnection::call`, but a HEAD baseline was NOT executed: its approval wait was interrupted before process launch. Do not claim a proven pre-existing failure.
- `cargo fmt -p agent-bridge-client -- --check` and `git diff --check` passed.
- `scripts/ios-build-client.sh` rebuilt optimized device and simulator libraries. ABI/bindings unchanged. Log `/tmp/arclink-relay-latency-native-build.log`. Script successfully created XCFramework despite sandbox CoreSimulator service warnings.

## iOS
- Initial `ManagedCatalogTests`: 8/8 passed on iPhone 17 simulator (iOS 26.4), including cache restore/corruption/isolation, bounded incremental concurrency, coalescing, partial failure, empty data, removal/background fencing and environment replacement.
- Final amended `ManagedCatalogTests`: 9/9 passed after adding foreground resume, forced/post-mutation follow-up refresh, concurrent limit 2, and task ownership/foreground generation race guards. Log `/private/tmp/arclink-relay-catalog-ios-test.log`; xcresult `/private/tmp/arclink-relay-catalog-ios/Logs/Test/Test-AgentBridge-2026.12.01_10-44-26-+0800.xcresult`.
- Independent full-scope Trellis review found no remaining source blockers after those fixes; final simulator compilation and whitespace checks passed. Signed device build succeeded after allowing Xcode to use existing local provisioning profiles. `codesign --verify --deep --strict` passed outside sandbox (sandbox verification could not access trust data). Bundle remains `com.xula.ArcLink`; app: `/private/tmp/arclink-relay-catalog-device/Build/Products/Debug-iphoneos/AgentBridge.app`. Existing unrelated compiler warnings remain unchanged.

## Device / limits
Paired iPhone 16 Pro detected. `devicectl device info apps` failed with CoreDevice error 10003: phone locked; requested unlock asynchronously. Post-build device check initially remained locked. After the user unlocked the phone and explicitly requested installation, `devicectl device install app` succeeded for `com.xula.ArcLink`, followed by successful `device process launch`. Installation was in place with no uninstall or data reset; app-level data/content and cellular performance have not been independently observed. Actual cellular acceptance remains unmeasured; no claimed speedup percentage.

## Preservation / bookkeeping
Existing ChatView, MacMessageViews and Xcode UI state edits retained. Existing ManagedThreadView action-bar hunk recorded separately at `/private/tmp/relay-catalog-preexisting-managed-view.patch`; only catalog hunks belong to this task. No commit/push or archive yet.

## Next steps
Optimized app installed and launched on the paired iPhone 16 Pro. Await actual cellular acceptance. Commit plan prepared in `commit-plan.md`; waiting user confirmation under workflow Phase 3.4. Leave task active until these acceptance/bookkeeping steps are resolved.

## Installation follow-up
User authorized installation after unlock. Installed the signed Debug app from `/private/tmp/arclink-relay-catalog-device/Build/Products/Debug-iphoneos/AgentBridge.app` on UDID `00008140-000C711434C2801C`; install and launch both exited 0. No code changes, commit or push during this follow-up.
