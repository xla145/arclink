# Desktop console Rust control layer

## Goal

在 Tauri 后端新增 `controller` 模块，使桌面端能作为**客户端**连接并控制远程 Mac 上的 Agent。核心是把 `agent-bridge-client` crate（原本只给 iOS uniffi 用）直接作为 Rust 依赖集成到 `src-tauri`，包装为 Tauri commands。

## Requirements

### R1 — 设备注册表（DeviceRegistry）

持久化存储已配对的远程 Mac 信息：

```rust
struct RemoteDevice {
    device_id: String,          // Mac 的 iroh endpoint ID
    name: String,               // 用户可编辑的设备名
    relay_url: Option<String>,  // 中继服务器地址
    credential_ref: String,     // Keychain 中凭证的引用 key
    paired_at: String,          // ISO 8601
    last_seen: Option<String>,  // 最后在线时间
}
```

- 设备列表持久化到 `app_data_dir/controller/devices.json`
- Relay access key 存入 macOS Keychain（`security-framework`），devices.json 中只存 `credential_ref`
- 支持增删改查设备、删除时同时清理 Keychain 条目

### R2 — 连接生命周期管理

每台远程设备维护一个 `BridgeConnection` 实例（来自 `agent-bridge-client`）：

- **自动连接**：应用启动时对所有已注册设备尝试连接
- **状态推送**：连接状态变化通过 Tauri event (`controller-device-state`) 推送到前端
- **健康检查**：已连接设备定期 ping，超时标记为 Disconnected
- **自动重连**：Disconnected 设备按指数退避重试
- **endpoint 共享**：控制端与 agentd 被控端共用同一个 iroh endpoint（节省端口和 relay 注册）

### R3 — 配对流程

通过粘贴邀请 JSON 配对远程 Mac（与 iOS 相同格式）：

```json
{
  "version": 1,
  "token": "...",
  "session_id": "...",
  "endpoint_id": "...",
  "device_name": "xula-mbp",
  "network": {
    "relay_url": "https://iroh.classktv.com/",
    "relay_access_key": "...",
    "direct_addresses": ["192.168.1.5:12345"]
  }
}
```

- 解析邀请 → 调用 `pair_over_iroh_with_network()` → 保存设备到注册表
- 配对进度通过 event 推送（Connecting → Handshaking → AwaitingApproval → Done）

### R4 — Tauri Commands（controller_* 命名空间）

**设备管理：**
| Command | 功能 |
|---------|------|
| `controller_list_devices` | 列出所有已配对设备及连接状态 |
| `controller_pair` | 粘贴邀请 JSON 发起配对 |
| `controller_remove_device` | 移除设备并断开连接 |
| `controller_rename_device` | 修改设备显示名称 |
| `controller_connect` | 手动连接指定设备 |
| `controller_disconnect` | 手动断开指定设备 |

**远程操作（均需 `device_id` 参数）：**
| Command | 对应 BridgeConnection 方法 |
|---------|---------------------------|
| `controller_system_info` | `get_system_info()` |
| `controller_list_agents` | `list_agents()` |
| `controller_list_agent_projects` | `list_agent_projects(agent_id)` |
| `controller_list_directory` | `list_directory(path)` |
| `controller_create_directory` | `create_directory(path, name)` |
| `controller_list_git_branches` | `list_git_branches(path)` |
| `controller_prepare_workspace` | `prepare_git_workspace(...)` |
| `controller_list_agent_models` | `list_agent_models(agent_id)` |
| `controller_describe_environment` | `describe_environment()` |

**Managed Thread 操作：**
| Command | 对应方法 |
|---------|---------|
| `controller_list_projects` | `list_managed_projects()` |
| `controller_create_project` | `create_managed_project(...)` |
| `controller_list_threads` | `list_managed_threads(project_id)` |
| `controller_create_thread` | `create_managed_thread(...)` |
| `controller_thread_snapshot` | `get_managed_thread_snapshot(thread_id)` |
| `controller_thread_wait` | `wait_managed_thread(env_id, thread_id, after_seq)` |
| `controller_thread_history` | `managed_thread_history(thread_id, before_id)` |
| `controller_thread_send` | `send_managed_thread(...)` |
| `controller_thread_interrupt` | `interrupt_managed_thread(...)` |
| `controller_thread_approval` | `resolve_managed_approval(...)` |
| `controller_thread_set_provider` | `set_managed_thread_provider(...)` |
| `controller_thread_set_model` | `set_managed_thread_model(...)` |

**进程/终端：**
| Command | 对应方法 |
|---------|---------|
| `controller_list_processes` | `list_processes()` |
| `controller_start_process` | `start_process(...)` |
| `controller_stop_process` | `stop_process(...)` |
| `controller_attach_io` | `attach_io(...)` → 通过 Tauri event 流推送 |

### R5 — 终端 IO 流推送

`attach_io` 返回一个长连接流，需要通过 Tauri event 机制推到前端：

- `controller-io-stdout` — 标准输出帧
- `controller-io-stderr` — 标准错误帧
- `controller-io-exit` — 进程退出
- 前端通过 `controller_write_stdin` command 写入

### R6 — Endpoint 共享

`agentd` 被控端和 `controller` 控制端共用一个 iroh Endpoint：

- `agent-bridge-client::SharedEndpoint` 已按 key path 做了单例共享
- Tauri 初始化时使用相同 key path 创建 controller，自动复用 endpoint
- 避免重复 relay 注册和端口占用

## Acceptance Criteria

- [ ] `Cargo.toml` 新增 `agent-bridge-client` 依赖，编译通过
- [ ] 能粘贴邀请 JSON 配对远程 Mac，凭证存入 Keychain
- [ ] 应用重启后自动连接已配对设备
- [ ] `controller_list_devices` 返回设备列表含实时连接状态
- [ ] `controller_thread_snapshot` / `controller_thread_wait` 能正确返回线程数据
- [ ] `controller_thread_send` 能发送消息并在远程 Mac 执行
- [ ] `controller_attach_io` 能实时推送终端输出到前端
- [ ] 断线后 30s 内自动重连
- [ ] 移除设备时 Keychain 凭证一并清理
- [ ] 现有 agentd 被控端功能不受影响（所有原有 test 通过）

## Constraints

- `agent-bridge-client` 类型带 `#[uniffi(...)]` 属性，但这些在非-uniffi 构建中是 no-op，不影响直接 Rust 调用
- `BridgeConnection::new()` 需要 key_path 和 endpoint_id，从注册表读取
- 所有 controller_* command 需严格检查 `device_id` 对应的 connection 是否存在且已连接
- thread_wait 是长轮询（blocking），需 `tokio::spawn` 以免阻塞 Tauri IPC
