# Desktop console Rust control layer — Implementation Plan

## Checklist

### Phase 1: 基础设施

- [ ] **1.1** 在 `desktop/src-tauri/Cargo.toml` 添加 `agent-bridge-client` 依赖
  - 验证编译通过，处理 uniffi 宏兼容性
  - 若冲突则给 `agent-bridge-client` 加 `uniffi-bindings` feature gate
  - **验证**: `cd desktop && cargo check`

- [ ] **1.2** 创建 `src/controller/mod.rs` 模块结构
  - `ControllerState` struct 注册到 Tauri managed state
  - `ControllerError` 类型及 `From<BridgeError>` 转换
  - **验证**: 编译通过

- [ ] **1.3** 实现 `registry.rs` — 设备注册表
  - `DeviceRegistry::load(path)` / `save()` — JSON 持久化
  - `add_device()`, `remove_device()`, `update_device()`, `list_devices()`
  - 单元测试：CRUD、空文件初始化、损坏文件恢复
  - **验证**: `cargo test controller::registry`

- [ ] **1.4** 实现 Keychain 凭证存储
  - `store_credential()`, `load_credential()`, `remove_credential()`
  - Service name: `com.arclink.desktop.controller`
  - 单元测试（模拟或 live Keychain）
  - **验证**: `cargo test controller::credentials`

### Phase 2: 连接管理

- [ ] **2.1** 实现 `connections.rs` — 连接池
  - `ConnectionPool::connect(device: &RemoteDevice)` → `Arc<BridgeConnection>`
  - `disconnect(device_id)`, `get(device_id)`, `connected_devices()`
  - 健康检查 loop（30s ping）
  - 断线重连 loop（指数退避 2s→5s→10s→30s）
  - **验证**: 编译通过 + 单元测试

- [ ] **2.2** Endpoint 共享验证
  - 确认 controller 和 agentd 使用同一 key_path 时 `SharedEndpoint` 正确复用
  - 在 `runtime.rs` 中传递 key_path 给 controller
  - **验证**: 日志确认只创建一个 iroh endpoint

- [ ] **2.3** 连接状态事件推送
  - `controller-device-state` Tauri event: `{ device_id, state, path_kind, detail }`
  - 在 connect/disconnect/ping-fail/reconnect 时 emit
  - **验证**: 前端 `listen("controller-device-state", ...)` 能收到

### Phase 3: 配对

- [ ] **3.1** 实现配对命令
  - `controller_pair(invitation_json)` → 解析 → `pair_over_iroh_with_network()` → 保存设备
  - 配对进度事件: `controller-pair-progress` → `{ stage: "connecting" | "handshaking" | "awaiting_approval" | "done" | "failed" }`
  - **验证**: 配合真实 Mac 或 test-harness 验证配对流程

### Phase 4: Tauri Commands

- [ ] **4.1** 设备管理 commands
  - `controller_list_devices`, `controller_remove_device`, `controller_rename_device`
  - `controller_connect`, `controller_disconnect`
  - **验证**: 前端能调用并返回正确数据

- [ ] **4.2** 远程系统信息 commands
  - `controller_system_info`, `controller_list_agents`
  - **验证**: 返回真实 Mac 的 agent 列表

- [ ] **4.3** Managed Thread commands
  - 全套: list_projects, create_project, list_threads, create_thread, snapshot, wait, history, send, interrupt, approval, set_provider, set_model
  - **验证**: 完成 创建项目→创建对话→发送消息→等待回复 全链路

- [ ] **4.4** 进程/终端 commands
  - `controller_list_processes`, `controller_start_process`, `controller_stop_process`
  - **验证**: 能启动和停止远程进程

- [ ] **4.5** IO 流转发
  - `controller_attach_io` + `controller_write_stdin` + `controller_detach_io`
  - `IoRelay` 实现 `AgentIoCallback`
  - IO handle 存储和清理
  - **验证**: 前端能实时收到 stdout 事件

### Phase 5: 集成与注册

- [ ] **5.1** 在 `lib.rs` 注册所有 controller commands 到 `invoke_handler`
- [ ] **5.2** 在 `runtime.rs::initialize()` 中调用 `controller::initialize()`
- [ ] **5.3** 全链路集成测试
  - **验证**: 配对→连接→浏览项目→创建对话→发消息→收回复→审批→终端

## Validation Commands

```bash
# 编译检查
cd agent-bridge/desktop && cargo check

# 运行测试
cd agent-bridge/desktop && cargo test

# 全 workspace 测试（确认不影响其他 crate）
cd agent-bridge && cargo test --workspace

# Tauri 开发模式
cd agent-bridge/desktop && pnpm tauri dev
```

## Rollback Points

- Phase 1 完成后：如果 uniffi 兼容性有严重问题，回退到 fork agent-bridge-client 去掉 uniffi 宏
- Phase 2 完成后：如果 endpoint 共享有问题，回退到 controller 使用独立 endpoint
- Phase 4 完成后：如果某个 command 链路不通，可以先 stub 返回空数据让 UI 开发不阻塞
