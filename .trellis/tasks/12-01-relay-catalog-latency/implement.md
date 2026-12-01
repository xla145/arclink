# Implementation plan

User approved the concrete scope already presented in chat by requesting optimization; no unresolved product decisions.

1. iOS implement agent owns cache, bounded concurrency, incremental publication, coalescing, consumer integration and focused tests. Preserve existing UI edits. Coordinate native rebuild before final iOS build.
2. Rust implement agent owns connection.rs early reads, protocol tests and cargo tests; rebuild both iOS XCFramework slices and regenerate unchanged bindings if required by the existing script. No Swift application/spec edits.
3. Main coordinates artifacts, updates contracts and dispatches independent Trellis check of lifecycle, partial errors, isolation and mutation ordering.
4. Record validation and device limits; commit only task-owned changes when safely separable, then session journal and completion workflow.

Validation: cargo test -p agent-bridge-client --locked; targeted iOS catalog tests and device/simulator xcodebuild. Controlled delayed transports demonstrate concurrency. Run git diff --check.

2026-12-01 scope extension: user authorized installing the relay on root@47.121.193.181. Dedicated implement agent owns isolated server deployment and deployment artifacts; main coordinates hostname/DNS and independent verification. Preserve existing services and old relay until authenticated new relay validation passes. DNS configuration is pending user input.

Final server choice is direct IP HTTPS (no DNS). Deployment, public authenticated
forwarding, missing/wrong-token rejection, renewal dry-run and certificate reload
passed; see deployment/README.md and deployment-independent-check.md. Client
migration remains pending: current release has no accessible external hot-update
interface and CUA access to ArcLink was denied. Updating Keychain alone does not
refresh a running endpoint; normal app shutdown stops managed processes. Obtain
a safe restart window before configuration/restart, then have iPhone use the
existing-device re-scan flow to preserve identity/history. Do not silently restart.

User subsequently approved restart. Main safely migrated the Keychain descriptor
with key preserved and a Keychain-only rollback backup. Desktop had already
exited cleanly; launching the installed app loaded the new URL and established
TCP to the new IP on 443. macOS migration is complete; only iPhone same-device
re-scan and cellular performance validation remain. See deployment/README.md.
