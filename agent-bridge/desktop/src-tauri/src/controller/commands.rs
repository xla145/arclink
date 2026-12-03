//! Tauri commands for the controller subsystem.
//!
//! All commands are prefixed `controller_` to distinguish them from the
//! existing agentd (server-side) commands. Each remote-operation command
//! takes a `device_id` and looks up the live `BridgeConnection`.

use super::{
    ControllerState,
    io_relay::{IoHandles, IoRelay},
    registry::{self, RemoteDevice},
};
use agent_bridge_client::{BridgeConnection, ConnectionState};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};

// ---------------------------------------------------------------------------
// Error type
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
pub struct ControllerError {
    pub code: String,
    pub message: String,
}

impl From<agent_bridge_client::BridgeError> for ControllerError {
    fn from(e: agent_bridge_client::BridgeError) -> Self {
        Self {
            code: e.code(),
            message: e.to_string(),
        }
    }
}

impl From<String> for ControllerError {
    fn from(message: String) -> Self {
        Self {
            code: "controller_error".into(),
            message,
        }
    }
}

impl std::fmt::Display for ControllerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

type Result<T> = std::result::Result<T, ControllerError>;

/// Helper: get the connection for a device, or error.
fn conn(
    app: &AppHandle,
    device_id: &str,
) -> std::result::Result<Arc<BridgeConnection>, ControllerError> {
    let state = app.state::<ControllerState>();
    // We can't hold the async lock in a sync fn, so use try_lock with a
    // fallback message. In practice the pool lock is never held long.
    let pool = state.pool.try_lock().map_err(|_| ControllerError {
        code: "busy".into(),
        message: "控制器正忙，请稍后重试。".into(),
    })?;
    pool.get(device_id).ok_or_else(|| ControllerError {
        code: "device_not_found".into(),
        message: "设备未找到或未连接。".into(),
    })
}

/// Async version for commands that need pool access inside async context.
async fn conn_async(
    app: &AppHandle,
    device_id: &str,
) -> std::result::Result<Arc<BridgeConnection>, ControllerError> {
    let state = app.state::<ControllerState>();
    let pool = state.pool.lock().await;
    pool.get(device_id).ok_or_else(|| ControllerError {
        code: "device_not_found".into(),
        message: "设备未找到或未连接。".into(),
    })
}

// ---------------------------------------------------------------------------
// Device management commands
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct ControllerDevice {
    pub device_id: String,
    pub endpoint_id: String,
    pub name: String,
    pub relay_url: Option<String>,
    pub paired_at: String,
    pub last_seen: Option<String>,
    pub state: String,
    pub path_kind: Option<String>,
}

#[tauri::command]
pub async fn controller_list_devices(app: AppHandle) -> Result<Vec<ControllerDevice>> {
    let state = app.state::<ControllerState>();
    let reg = state.registry.lock().await;
    let pool = state.pool.lock().await;
    let devices = reg
        .list()
        .iter()
        .map(|d| {
            let (state_label, path_kind) = if let Some(c) = pool.get(&d.device_id) {
                let s = c.state();
                (
                    match &s {
                        ConnectionState::Idle => "idle",
                        ConnectionState::Connecting => "connecting",
                        ConnectionState::Connected => "connected",
                        ConnectionState::Disconnected => "disconnected",
                        ConnectionState::Failed { .. } => "failed",
                    }
                    .to_string(),
                    None, // path_kind requires async; will be filled by events
                )
            } else {
                ("idle".to_string(), None)
            };
            ControllerDevice {
                device_id: d.device_id.clone(),
                endpoint_id: d.endpoint_id.clone(),
                name: d.name.clone(),
                relay_url: d.relay_url.clone(),
                paired_at: d.paired_at.clone(),
                last_seen: d.last_seen.clone(),
                state: state_label,
                path_kind,
            }
        })
        .collect();
    Ok(devices)
}

#[tauri::command]
pub async fn controller_pair(app: AppHandle, invitation: String) -> Result<ControllerDevice> {
    if invitation.len() > 16_384 {
        return Err(ControllerError::from("邀请信息过长。".to_string()));
    }
    // Parse invitation JSON (same format as iOS QR payload).
    let payload: Value = serde_json::from_str(&invitation).map_err(|_| ControllerError {
        code: "invalid_invitation".into(),
        message: "无法解析邀请信息，请检查格式。".into(),
    })?;

    let endpoint_id = payload["endpoint_id"]
        .as_str()
        .ok_or_else(|| ControllerError {
            code: "invalid_invitation".into(),
            message: "邀请中缺少 endpoint_id。".into(),
        })?
        .to_string();
    let session_id = payload["session_id"].as_str().unwrap_or("").to_string();
    let token = payload["token"]
        .as_str()
        .ok_or_else(|| ControllerError {
            code: "invalid_invitation".into(),
            message: "邀请中缺少 token。".into(),
        })?
        .to_string();
    let device_name = payload["device_name"]
        .as_str()
        .unwrap_or("远程 Mac")
        .to_string();

    let network_obj = &payload["network"];
    let relay_url = network_obj["relay_url"].as_str().map(String::from);
    let relay_access_key = network_obj["relay_access_key"].as_str().map(String::from);
    let direct_addresses: Vec<String> = network_obj["direct_addresses"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();

    let state = app.state::<ControllerState>();
    if state.registry.lock().await.contains_endpoint(&endpoint_id) {
        return Err(ControllerError::from(
            "这台 Mac 已配对；请先移除原设备后再重新配对。".to_string(),
        ));
    }
    let key_path = state.key_path.to_string_lossy().to_string();
    let local_relay = super::load_local_relay(&app).await;
    let effective_pair_key = relay_access_key.clone().or_else(|| {
        local_relay.as_ref().and_then(|local| {
            super::canonical_relay_matches(relay_url.as_deref(), local.hints.relay_url.as_deref())
                .then(|| local.relay_access_key.clone())
                .flatten()
        })
    });

    let network_config = agent_bridge_client::PeerNetworkConfig {
        relay_url: relay_url.clone(),
        relay_access_key: effective_pair_key.clone(),
        direct_addresses: direct_addresses.clone(),
    };

    // Emit progress.
    let _ = app.emit(
        "controller-pair-progress",
        serde_json::json!({ "stage": "connecting" }),
    );

    let outcome = agent_bridge_client::pair_over_iroh_with_network(
        endpoint_id.clone(),
        session_id,
        token,
        "ArcLink Desktop".to_string(),
        key_path.clone(),
        network_config,
    )
    .await;

    if !outcome.ok {
        return Err(ControllerError {
            code: outcome.error_code,
            message: outcome.error_message,
        });
    }

    // Store credential in Keychain.
    let cred_ref = format!(
        "{}:{}",
        registry::credential_ref(&endpoint_id),
        uuid::Uuid::new_v4()
    );
    if let Some(key) = &effective_pair_key {
        tokio::task::spawn_blocking({
            let cred_ref = cred_ref.clone();
            let key = key.clone();
            move || registry::store_credential(&cred_ref, &key)
        })
        .await
        .map_err(|_| ControllerError::from("凭证存储失败。".to_string()))?
        .map_err(ControllerError::from)?;
    }

    // Register or refresh device in place so re-pairing updates relay/direct hints.
    let device = RemoteDevice {
        device_id: endpoint_id.clone(),
        endpoint_id,
        name: device_name.clone(),
        relay_url: relay_url.clone(),
        credential_ref: cred_ref.clone(),
        direct_addresses,
        paired_at: chrono::Utc::now().to_rfc3339(),
        last_seen: Some(chrono::Utc::now().to_rfc3339()),
    };
    let saved = state.registry.lock().await.add(device.clone());
    if let Err(error) = saved {
        if effective_pair_key.is_some() {
            let _ =
                tokio::task::spawn_blocking(move || registry::remove_credential(&cred_ref)).await;
        }
        return Err(ControllerError::from(error));
    }

    // Start (or replace) live connection with refreshed network hints.
    {
        let mut pool = state.pool.lock().await;
        pool.replace(
            device.clone(),
            &key_path,
            effective_pair_key.as_deref(),
            app.clone(),
        )
        .await?;
    }

    Ok(ControllerDevice {
        device_id: device.device_id,
        endpoint_id: device.endpoint_id,
        name: device.name,
        relay_url: device.relay_url,
        paired_at: device.paired_at,
        last_seen: device.last_seen,
        state: "connecting".into(),
        path_kind: None,
    })
}

#[tauri::command]
pub async fn controller_remove_device(app: AppHandle, device_id: String) -> Result<()> {
    let state = app.state::<ControllerState>();
    // Only disconnect/delete credentials after the removal is durably saved.
    let removed = state
        .registry
        .lock()
        .await
        .remove(&device_id)
        .map_err(ControllerError::from)?;
    state.pool.lock().await.remove(&device_id).await;
    if let Some(device) = removed {
        let cred_ref = device.credential_ref;
        let _ = tokio::task::spawn_blocking(move || registry::remove_credential(&cred_ref)).await;
    }
    Ok(())
}

#[tauri::command]
pub async fn controller_rename_device(
    app: AppHandle,
    device_id: String,
    name: String,
) -> Result<()> {
    let state = app.state::<ControllerState>();
    let mut reg = state.registry.lock().await;
    reg.rename(&device_id, name).map_err(ControllerError::from)
}

#[derive(Deserialize)]
pub struct DeviceRelayUpdate {
    /// Target HTTPS relay URL; None or empty resets to default/public relay.
    pub relay_url: Option<String>,
    /// None keeps the existing saved key (when keeping the same relay URL);
    /// Some("") clears it; Some(key) saves a new access key in Keychain.
    pub relay_access_key: Option<String>,
    /// When true, copy this desktop's enabled private relay URL & access key.
    #[serde(default)]
    pub use_local_relay: bool,
}

#[tauri::command]
pub async fn controller_update_device_relay(
    app: AppHandle,
    device_id: String,
    update: DeviceRelayUpdate,
) -> Result<ControllerDevice> {
    let state = app.state::<ControllerState>();
    let existing = {
        let reg = state.registry.lock().await;
        reg.get(&device_id)
            .cloned()
            .ok_or_else(|| ControllerError {
                code: "device_not_found".into(),
                message: "设备未找到。".into(),
            })?
    };

    let local_relay = super::load_local_relay(&app).await;
    let explicit_key_clear = !update.use_local_relay
        && matches!(update.relay_access_key.as_deref(), Some(k) if k.trim().is_empty());

    let (validated_url, validated_key) = if update.use_local_relay {
        let Some(local) = local_relay.as_ref() else {
            return Err(ControllerError {
                code: "local_relay_disabled".into(),
                message: "本机尚未启用私有中继，请先在「设置 → 连接」中开启并保存。".into(),
            });
        };
        (
            local.hints.relay_url.clone(),
            local.relay_access_key.clone(),
        )
    } else {
        let raw_url = update
            .relay_url
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let raw_key = match &raw_url {
            None => match update.relay_access_key.as_deref() {
                Some(k) if !k.trim().is_empty() => {
                    return Err(ControllerError {
                        code: "invalid_network".into(),
                        message: "填写访问密钥时必须同时提供有效的 HTTPS 中继地址。".into(),
                    });
                }
                _ => None,
            },
            Some(url) => match update.relay_access_key {
                Some(k) if k.trim().is_empty() => None,
                Some(k) => Some(k),
                None => {
                    if super::canonical_relay_matches(
                        existing.relay_url.as_deref(),
                        Some(url.as_str()),
                    ) {
                        let cred_ref = existing.credential_ref.clone();
                        tokio::task::spawn_blocking(move || registry::load_credential(&cred_ref))
                            .await
                            .map_err(|_| ControllerError::from("凭证读取失败。".to_string()))?
                            .map_err(ControllerError::from)?
                    } else {
                        None
                    }
                }
            },
        };
        let validated = bridge_network::PeerNetwork {
            hints: bridge_network::AddressHints {
                relay_url: raw_url,
                direct_addresses: vec![],
            },
            relay_access_key: raw_key,
        }
        .validate()
        .map_err(|_| ControllerError {
            code: "invalid_network".into(),
            message: "请输入有效的 HTTPS 中继地址与访问密钥。".into(),
        })?;
        (validated.hints.relay_url, validated.relay_access_key)
    };

    let new_cred_ref = format!(
        "{}:{}",
        registry::credential_ref(&existing.device_id),
        uuid::Uuid::new_v4()
    );
    if let Some(key) = &validated_key {
        tokio::task::spawn_blocking({
            let cred_ref = new_cred_ref.clone();
            let key = key.clone();
            move || registry::store_credential(&cred_ref, &key)
        })
        .await
        .map_err(|_| ControllerError::from("凭证存储失败。".to_string()))?
        .map_err(ControllerError::from)?;
    }

    let (updated, retire_old) = {
        let mut registry = state.registry.lock().await;
        let updated =
            registry.update_relay(&device_id, &existing, validated_url, new_cred_ref.clone());
        let retire_old =
            updated.is_ok() && !registry.credential_ref_in_use(&existing.credential_ref);
        (updated, retire_old)
    };
    let updated = match updated {
        Ok(device) => device,
        Err(error) => {
            if validated_key.is_some() {
                let _ =
                    tokio::task::spawn_blocking(move || registry::remove_credential(&new_cred_ref))
                        .await;
            }
            return Err(ControllerError::from(error));
        }
    };
    if retire_old {
        let _ = tokio::task::spawn_blocking(move || {
            registry::remove_credential(&existing.credential_ref)
        })
        .await;
    }

    let effective_key = if validated_key.is_some() || explicit_key_clear {
        validated_key
    } else {
        local_relay.as_ref().and_then(|local| {
            super::canonical_relay_matches(
                updated.relay_url.as_deref(),
                local.hints.relay_url.as_deref(),
            )
            .then(|| local.relay_access_key.clone())
            .flatten()
        })
    };

    log::info!(
        "Controller: updated relay for {} ({}) -> {}",
        updated.name,
        updated.device_id,
        updated.relay_url.as_deref().unwrap_or("default/public")
    );

    let key_path = state.key_path.to_string_lossy().to_string();
    {
        let mut pool = state.pool.lock().await;
        pool.replace(
            updated.clone(),
            &key_path,
            effective_key.as_deref(),
            app.clone(),
        )
        .await?;
    }

    Ok(ControllerDevice {
        device_id: updated.device_id,
        endpoint_id: updated.endpoint_id,
        name: updated.name,
        relay_url: updated.relay_url,
        paired_at: updated.paired_at,
        last_seen: updated.last_seen,
        state: "connecting".into(),
        path_kind: None,
    })
}

#[tauri::command]
pub async fn controller_connect(app: AppHandle, device_id: String) -> Result<()> {
    let state = app.state::<ControllerState>();
    let device = {
        let reg = state.registry.lock().await;
        reg.get(&device_id)
            .cloned()
            .ok_or_else(|| ControllerError {
                code: "device_not_found".into(),
                message: "设备未找到。".into(),
            })?
    };
    let local_relay = super::load_local_relay(&app).await;
    let credential = super::resolve_device_credential(&device, local_relay.as_ref())
        .await
        .map_err(ControllerError::from)?;

    let key_path = state.key_path.to_string_lossy().to_string();
    let mut pool = state.pool.lock().await;
    pool.add(device, &key_path, credential.as_deref(), app.clone())?;
    Ok(())
}

#[tauri::command]
pub async fn controller_disconnect(app: AppHandle, device_id: String) -> Result<()> {
    let state = app.state::<ControllerState>();
    let mut pool = state.pool.lock().await;
    pool.remove(&device_id).await;
    Ok(())
}

// ---------------------------------------------------------------------------
// Remote system info
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn controller_system_info(app: AppHandle, device_id: String) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let info = c.get_system_info().await?;
    Ok(serde_json::to_value(info).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_list_agents(app: AppHandle, device_id: String) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let agents = c.list_agents().await?;
    Ok(serde_json::to_value(agents).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_list_agent_projects(
    app: AppHandle,
    device_id: String,
    agent_id: String,
) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let projects = c.list_agent_projects(agent_id).await?;
    Ok(serde_json::to_value(projects).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_list_agent_models(
    app: AppHandle,
    device_id: String,
    agent_id: String,
) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let models = c.list_agent_models(agent_id).await?;
    Ok(serde_json::to_value(models).unwrap_or(Value::Null))
}

// ---------------------------------------------------------------------------
// File system
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn controller_list_directory(
    app: AppHandle,
    device_id: String,
    path: String,
) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let listing = c.list_directory(Some(path)).await?;
    Ok(serde_json::to_value(listing).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_create_directory(
    app: AppHandle,
    device_id: String,
    parent: String,
    name: String,
) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let result = c.create_directory(parent, name).await?;
    Ok(serde_json::to_value(result).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_list_git_branches(
    app: AppHandle,
    device_id: String,
    path: String,
) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let info = c.list_git_branches(path).await?;
    Ok(serde_json::to_value(info).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_prepare_workspace(
    app: AppHandle,
    device_id: String,
    path: String,
    mode: String,
    branch: Option<String>,
) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let result = c.prepare_git_workspace(path, mode, branch).await?;
    Ok(serde_json::to_value(result).unwrap_or(Value::Null))
}

// ---------------------------------------------------------------------------
// Managed projects & threads
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn controller_describe_environment(app: AppHandle, device_id: String) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let desc = c.describe_environment().await?;
    Ok(serde_json::to_value(desc).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_list_projects(app: AppHandle, device_id: String) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let projects = c.list_managed_projects().await?;
    Ok(serde_json::to_value(projects).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_create_project(
    app: AppHandle,
    device_id: String,
    command_id: String,
    path: String,
    name: String,
) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let project = c.create_managed_project(command_id, path, name).await?;
    Ok(serde_json::to_value(project).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_list_threads(
    app: AppHandle,
    device_id: String,
    project_id: String,
) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let threads = c.list_managed_threads(project_id).await?;
    Ok(serde_json::to_value(threads).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_create_thread(
    app: AppHandle,
    device_id: String,
    command_id: String,
    project_id: String,
    provider_id: String,
    title: String,
) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let thread = c
        .create_managed_thread(command_id, project_id, provider_id, title)
        .await?;
    Ok(serde_json::to_value(thread).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_thread_snapshot(
    app: AppHandle,
    device_id: String,
    thread_id: String,
) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let snapshot = c.get_managed_thread_snapshot(thread_id).await?;
    Ok(serde_json::to_value(snapshot).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_thread_wait(
    app: AppHandle,
    device_id: String,
    environment_id: String,
    thread_id: String,
    after_sequence: String,
) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let replay = c
        .wait_managed_thread(environment_id, thread_id, after_sequence)
        .await?;
    Ok(serde_json::to_value(replay).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_thread_history(
    app: AppHandle,
    device_id: String,
    thread_id: String,
    before_id: Option<String>,
) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let history = c.managed_thread_history(thread_id, before_id).await?;
    Ok(serde_json::to_value(history).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_thread_send(
    app: AppHandle,
    device_id: String,
    command_id: String,
    thread_id: String,
    client_message_id: String,
    text: String,
    expected_revision: String,
    images: Option<Vec<String>>,
) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let result = c
        .send_managed_thread_with_images(
            command_id,
            thread_id,
            client_message_id,
            text,
            Some(expected_revision),
            images.unwrap_or_default(),
        )
        .await?;
    Ok(serde_json::to_value(result).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_thread_interrupt(
    app: AppHandle,
    device_id: String,
    command_id: String,
    thread_id: String,
) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let result = c.interrupt_managed_thread(command_id, thread_id).await?;
    Ok(serde_json::to_value(result).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_thread_approval(
    app: AppHandle,
    device_id: String,
    command_id: String,
    thread_id: String,
    approval_id: String,
    approved: bool,
) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let result = c
        .resolve_managed_approval(command_id, thread_id, approval_id, approved)
        .await?;
    Ok(serde_json::to_value(result).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_thread_set_provider(
    app: AppHandle,
    device_id: String,
    command_id: String,
    thread_id: String,
    provider_id: String,
    model: Option<String>,
    expected_revision: String,
) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let result = c
        .set_managed_thread_provider(
            command_id,
            thread_id,
            provider_id,
            model,
            Some(expected_revision),
        )
        .await?;
    Ok(serde_json::to_value(result).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_thread_set_model(
    app: AppHandle,
    device_id: String,
    command_id: String,
    thread_id: String,
    model: Option<String>,
    expected_revision: Option<String>,
) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let result = c
        .set_managed_thread_model(command_id, thread_id, model, expected_revision)
        .await?;
    Ok(serde_json::to_value(result).unwrap_or(Value::Null))
}

// ---------------------------------------------------------------------------
// Processes & terminal IO
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn controller_list_processes(app: AppHandle, device_id: String) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let processes = c.list_processes().await?;
    Ok(serde_json::to_value(processes).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_start_process(
    app: AppHandle,
    device_id: String,
    agent_id: String,
    cwd: String,
) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let operation_id = uuid::Uuid::new_v4().to_string();
    let info = c.start_process(operation_id, agent_id, cwd).await?;
    Ok(serde_json::to_value(info).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_stop_process(
    app: AppHandle,
    device_id: String,
    process_id: String,
    generation: String,
) -> Result<Value> {
    let c = conn_async(&app, &device_id).await?;
    let operation_id = uuid::Uuid::new_v4().to_string();
    let result = c.stop_process(operation_id, process_id, generation).await?;
    Ok(serde_json::to_value(result).unwrap_or(Value::Null))
}

#[tauri::command]
pub async fn controller_attach_io(
    app: AppHandle,
    device_id: String,
    process_id: String,
    generation: String,
) -> Result<String> {
    let c = conn_async(&app, &device_id).await?;
    let lease_id = uuid::Uuid::new_v4().to_string();
    let callback = Box::new(IoRelay::new(app.clone(), lease_id.clone()));
    let handle = c.attach_io(process_id, generation, callback).await?;
    let io_handles = app.state::<IoHandles>();
    io_handles.insert(lease_id.clone(), handle);
    Ok(lease_id)
}

#[tauri::command]
pub async fn controller_write_stdin(app: AppHandle, lease_id: String, data: String) -> Result<()> {
    let io_handles = app.state::<IoHandles>();
    let handle = io_handles.get(&lease_id).ok_or_else(|| ControllerError {
        code: "io_not_found".into(),
        message: "IO 会话未找到。".into(),
    })?;
    handle
        .write_stdin(data.into_bytes())
        .await
        .map_err(ControllerError::from)
}

#[tauri::command]
pub async fn controller_detach_io(app: AppHandle, lease_id: String) -> Result<()> {
    let io_handles = app.state::<IoHandles>();
    if let Some(handle) = io_handles.remove(&lease_id) {
        handle.close();
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Short-code pairing via pair relay
// ---------------------------------------------------------------------------

const PAIR_RELAY_URL: &str = "https://arclink.classktv.com/pair-relay";

/// Pair with a remote Mac using a short code (e.g. "ABC-123").
/// Fetches the invitation from the pair relay, then proceeds with normal pairing.
#[tauri::command]
pub async fn controller_pair_by_code(app: AppHandle, code: String) -> Result<ControllerDevice> {
    let code = code.trim().to_uppercase();
    if code.len() != 7
        || code.as_bytes()[3] != b'-'
        || !code
            .bytes()
            .enumerate()
            .all(|(i, b)| i == 3 || b.is_ascii_uppercase() || b.is_ascii_digit())
    {
        return Err(ControllerError {
            code: "invalid_code".into(),
            message: "请输入完整配对码，例如 ABC-234。".into(),
        });
    }

    // Fetch invitation from relay
    let url = format!("{PAIR_RELAY_URL}/codes/{code}");
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|_| ControllerError::from("无法创建配对中转连接。".to_string()))?;
    let response = client.get(&url).send().await.map_err(|e| ControllerError {
        code: "network_error".into(),
        message: format!("无法连接配对中转服务：{e}"),
    })?;

    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Err(ControllerError {
            code: "code_not_found".into(),
            message: "配对码无效或已过期，请重新获取。".into(),
        });
    }
    if response.status() == reqwest::StatusCode::GONE {
        return Err(ControllerError {
            code: "code_expired".into(),
            message: "配对码已过期，请重新获取。".into(),
        });
    }
    if !response.status().is_success() {
        return Err(ControllerError {
            code: "relay_error".into(),
            message: format!("配对中转服务返回错误：{}", response.status()),
        });
    }

    let invitation = response.text().await.map_err(|e| ControllerError {
        code: "parse_error".into(),
        message: format!("无法读取配对信息：{e}"),
    })?;

    // Delegate to the existing JSON-based pair command
    controller_pair(app, invitation).await
}
