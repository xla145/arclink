# Desktop console Rust control layer — Technical Design

## Module Structure

```
desktop/src-tauri/src/
├── controller/
│   ├── mod.rs           # 公开接口和 ControllerState
│   ├── registry.rs      # DeviceRegistry — 持久化设备注册表
│   ├── connections.rs   # 连接池 — 管理多台设备的 BridgeConnection
│   ├── commands.rs      # Tauri controller_* commands
│   └── io_relay.rs      # 终端 IO 流 → Tauri event 转发
├── commands.rs          # 现有被控端 commands（不动）
├── runtime.rs           # 现有 agentd 初始化（增加 controller 初始化调用）
├── ...                  # 其他现有模块不变
```

## Key Types

### ControllerState（Tauri managed state）

```rust
pub struct ControllerState {
    pub registry: Mutex<DeviceRegistry>,
    pub connections: RwLock<HashMap<String, Arc<BridgeConnection>>>,
    pub endpoint_key_path: PathBuf,
}
```

注册到 Tauri `app.manage(ControllerState::new(...))` ，所有 controller_* command 通过 `app.state::<ControllerState>()` 获取。

### DeviceRegistry

```rust
pub struct DeviceRegistry {
    path: PathBuf, // app_data_dir/controller/devices.json
    devices: Vec<RemoteDevice>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct RemoteDevice {
    pub device_id: String,
    pub endpoint_id: String,
    pub name: String,
    pub relay_url: Option<String>,
    pub credential_ref: String,       // Keychain 中的 key
    pub direct_addresses: Vec<String>,
    pub paired_at: String,
    pub last_seen: Option<String>,
}
```

存储格式：JSON 文件 + Keychain 凭证。

### 凭证存储

```rust
// 使用 security-framework（已在 Cargo.toml 中）
fn store_credential(reference: &str, access_key: &str) -> Result<()>;
fn load_credential(reference: &str) -> Result<Option<String>>;
fn remove_credential(reference: &str) -> Result<()>;

// Keychain service name: "com.arclink.desktop.controller"
// Keychain account name: credential_ref（如 "controller:{device_id}"）
```

## Connection Lifecycle

```
App 启动
  ↓
runtime::initialize()
  ├─ agentd 启动（现有逻辑）
  └─ controller::initialize()
       ├─ 加载 DeviceRegistry
       ├─ 获取 endpoint key path（与 agentd 共享）
       └─ 对每个已注册设备 spawn connect_device()

connect_device(device):
  ↓
  读取 Keychain 凭证
  ↓
  BridgeConnection::with_network(key_path, endpoint_id, network)
  ↓
  connection.connect()
  ├─ Connected → emit("controller-device-state", {device_id, state: "connected"})
  │             spawn health_check_loop()
  └─ Failed → emit("controller-device-state", {device_id, state: "failed"})
              spawn reconnect_loop()

health_check_loop():
  loop {
    sleep(30s)
    if connection.ping().is_err() {
      emit("controller-device-state", {device_id, state: "disconnected"})
      break → reconnect_loop()
    }
  }

reconnect_loop():
  for delay in [2s, 5s, 10s, 30s, 30s, ...] {
    sleep(delay)
    if connection.reconnect() == Connected {
      emit("controller-device-state", {device_id, state: "connected"})
      return → health_check_loop()
    }
  }
```

## Endpoint 共享

`agent-bridge-client` 的 `SharedEndpoint` 已基于 key_path 做了进程内单例。只要 controller 使用和 agentd 相同的 iroh secret key 文件路径，就自动共享 endpoint：

```rust
// runtime.rs 中现有的 key path
let agentd_key_path = data_dir.join("iroh-key");

// controller 使用同一路径
let controller = ControllerState::new(agentd_key_path.clone(), registry_dir);
```

## Tauri Command 模式

所有 controller commands 遵循统一模式：

```rust
#[tauri::command]
pub async fn controller_list_projects(
    app: AppHandle,
    device_id: String,
) -> Result<Vec<ManagedProject>, ControllerError> {
    let state = app.state::<ControllerState>();
    let conn = state.connection(&device_id)?;  // 检查设备存在且已连接
    conn.list_managed_projects()
        .await
        .map_err(ControllerError::from)
}
```

错误类型转换：

```rust
#[derive(Debug, Serialize)]
pub struct ControllerError {
    pub code: String,
    pub message: String,
}

impl From<agent_bridge_client::BridgeError> for ControllerError { ... }
```

## IO 流转发

```rust
pub async fn controller_attach_io(
    app: AppHandle,
    device_id: String,
    process_id: String,
    generation: String,
) -> Result<String, ControllerError> {
    let conn = ...;
    let lease_id = uuid::Uuid::new_v4().to_string();
    let handle = conn.attach_io(process_id, generation, Box::new(
        IoRelay { app: app.clone(), lease_id: lease_id.clone() }
    )).await?;

    // Store handle so stdin writes can find it
    state.io_handles.lock().unwrap().insert(lease_id.clone(), handle);
    Ok(lease_id)
}

struct IoRelay { app: AppHandle, lease_id: String }

impl AgentIoCallback for IoRelay {
    fn on_stdout(&self, data: Vec<u8>) {
        let _ = self.app.emit("controller-io-stdout", IoEvent {
            lease_id: self.lease_id.clone(),
            data: String::from_utf8_lossy(&data).into_owned(),
        });
    }
    fn on_stderr(&self, data: Vec<u8>) { ... }
    fn on_exit(&self, code: Option<i32>) { ... }
}
```

## Cargo.toml 变更

```toml
[dependencies]
# 新增
agent-bridge-client = { path = "../../crates/agent-bridge-client" }

# 现有（不变）
bridge-network = { path = "../../crates/bridge-network" }
agentd = { path = "../../crates/agentd" }
```

注意：`agent-bridge-client` 现有 `uniffi::setup_scaffolding!` 宏。在非-uniffi 构建中该宏为 no-op，但需确认 Tauri 构建不会触发 uniffi bindgen。如果冲突，可能需要给 `agent-bridge-client` 加一个 feature gate：`uniffi-bindings = ["uniffi"]` 默认启用，Tauri 侧用 `default-features = false`。

## Testing

- 单元测试：DeviceRegistry 的 CRUD、凭证引用生成
- 集成测试：使用 `abp-test-harness` 模拟一台远程 agentd，验证 pair → connect → RPC 全链路
- 现有 test 不受影响（agentd 侧逻辑无修改）
