# Design

## iOS catalog owner
Keep AppStore as the authoritative publisher. Reuse device storage/cache conventions; add a small managed-catalog owner if needed, with atomic writes and explicit versioning. Cache only display data, never runtime/credentials. Restore per-device data before network waits. A successful empty response is authoritative; failures preserve previous successful data and surface existing localized errors.

Fetch environment and projects in compatibility order; then request at most two project thread lists concurrently (host MAX_STREAMS is eight; reserve capacity for legacy reads, health, active wait and mutations). Publish each completed project immediately under device/transport/generation checks. Coalesce ordinary refreshes; explicit pull-to-refresh and post-mutation refresh must ensure a new read after any older in-flight operation, with duplicate queued refreshes coalesced. Persist successful snapshots and clean up on device removal/replacement. Restored values must not fabricate completion notifications. Route existing catalog consumers through this owner where feasible. Foreground reconnection must refresh even if the connection state still says connected after background suspension.

## Rust setup
Extend early_request using an explicit safe-read allowlist for environment.describe, projects.list, threads.list/get/snapshot/history/replay/wait and existing ListAgentProjects, where justified. Encoded frames must fit MIN_PEER_FRAME_BYTES. Mutations and unknown methods remain post-ACK. Validate Hello and ACK before accepting results. Exactly one submission; no host schema changes, pooling or retries.

## Boundaries
Expected edits: AppModel, managed-catalog cache/loader, HomeView orchestration, ManagedThreadView catalog load function, post-mutation refresh arguments in ProjectViews/NewManagedTaskSheet, DeviceStorage only if reuse requires it, Swift tests/project registration; connection.rs and protocol tests. Preserve dirty UI presentation edits. Swift ABI remains unchanged; rebuild iOS Rust libraries for the transport change.

## Risks / rollback
Bound concurrency to host stream limits. Fence device changes and preserve cached data on failure. Revert only task hunks to roll back. Real cellular acceptance is distinct from deterministic tests.
