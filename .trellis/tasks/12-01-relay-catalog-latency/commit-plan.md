# Proposed commit

`perf(会话): 优化中继加载与离线目录缓存`

One coherent change spanning request setup and its iOS catalog consumers:

- `agent-bridge/crates/agent-bridge-client/src/connection.rs`
- `agent-bridge/ios/AgentBridge/AppModel.swift`
- `agent-bridge/ios/AgentBridge/HomeView.swift`
- `agent-bridge/ios/AgentBridge/ManagedCatalogCache.swift`
- `agent-bridge/ios/AgentBridge/ManagedThreadView.swift` — catalog state/load hunks only
- `agent-bridge/ios/AgentBridge/NewManagedTaskSheet.swift`
- `agent-bridge/ios/AgentBridge/ProjectViews.swift`
- `agent-bridge/ios/AgentBridgeTests/ManagedCatalogTests.swift`
- Both tracked iOS device/simulator `AgentBridgeClient.xcframework` static libraries
- `.trellis/spec/backend/agent-bridge-private-relay.md`
- `.trellis/spec/frontend/agent-bridge-ios.md`
- `.trellis/tasks/12-01-relay-catalog-latency/` planning/verification/context artifacts

Exclude pre-existing unrelated changes: ChatView.swift, MacMessageViews.swift, Xcode UserInterfaceState.xcuserstate and ManagedThreadView's MessageActionBar hunk. No push. Wait for user confirmation per workflow Phase 3.4.

Validation: 9/9 Swift catalog tests, 14/14 Rust connection tests, independent review clean, signed device build and signature verification passed. Full Rust suite has an unresolved relay-only pairing fixture timeout (20/21 passed); real cellular acceptance awaits unlocked phone.
