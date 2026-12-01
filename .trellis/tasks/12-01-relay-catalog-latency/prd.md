# Cellular relay conversation loading

## Goal
Show available conversations promptly over cellular relay connections and reduce avoidable round trips when loading messages.

## Evidence and authorization
The user reports cellular networking, the actual route label `relay`, and conversations remaining invisible for a long time after connection. After the proposed cache-first, concurrent/incremental loading, refresh coalescing and reduced read-handshake plan, the user explicitly requested implementation ("那你优化一下"). This approves the previously presented scope. HTTPS probes are not authenticated end-to-end relay benchmarks.

Current `AppModel.swift:335` serially requests environment, projects, then each project's threads and publishes only after all succeed. `HomeView.swift:80` and `:86` can both refresh. `connection.rs:965` creates a CONTROL stream per RPC; only ListAgentProjects currently buffers the read request before ACK. Existing uncommitted UI changes must be preserved.

## Requirements
- R1: Previously loaded managed projects/conversations appear from per-device durable cache on relaunch and remain visible while refreshing or offline.
- R2: A slow/failing project must not prevent successful project lists from appearing; bound parallel requests and preserve last successful data on failure.
- R3: Concurrent refresh triggers for a device share one operation; stale work cannot modify a removed/replaced device's data. Explicit refresh remains effective.
- R4: Reduce request setup waits for small, explicitly allowlisted read-only catalog/history/snapshot/replay calls. Preserve Hello/ACK validation, frame limits, exactly-once submission and mutation ordering.
- R5: Preserve pairing, permissions, provider switching, cached message history and the user's unrelated UI edits.

## Acceptance criteria
- AC1: Relaunch/offline/cache-corruption tests demonstrate safe restoration and per-device isolation.
- AC2: Controlled delays prove bounded concurrency, incremental publication, coalescing, and partial failure retaining successful/cached results.
- AC3: Removal/replacement and stale-result tests prevent resurrection and cross-device writes.
- AC4: Protocol fixtures withhold replies until small read frames arrive; cover handshake refusal, oversized fallback, exactly-once and unchanged mutation ordering.
- AC5: Relevant Rust tests and iOS compilation/tests pass where runtime is available. Report limits honestly; no claimed cellular benchmark without a phone measurement.

## Out of scope
Weaker TLS/authorization, UI redesign, new protocol versions, mutation retries, changing unrelated user data/work.

## Authorized relay deployment extension (2026-12-01)
User supplied 47.121.193.181 with root login and explicitly requested deploying the relay there. SSH public-key login is now verified. Deploy an isolated authenticated relay compatible with the current client, preserve existing FRP/OpenClaw services, and validate HTTPS and authenticated forwarding before switching clients. Prepare iroh-cn.classktv.com as a candidate hostname pending user DNS configuration; keep the original relay available during validation. Do not print or commit access keys. Homepage latency alone does not establish cellular RPC performance.

User subsequently selected direct IP with no domain. Target origin is now
`https://47.121.193.181/`; DNS setup is no longer required. Obtain a publicly
trusted IP certificate and configure unattended short-lived certificate renewal;
retain TLS verification and validate public authenticated relay forwarding before
client migration. The domain candidate above is superseded.

## Open decisions
None. Technical choices remain bounded by the approved behavior.
