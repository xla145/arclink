//! Pool of live connections to remote Macs.
//!
//! Each paired device gets one `BridgeConnection` instance and a background
//! task that keeps it alive (periodic ping + exponential-backoff reconnect).

use super::registry::RemoteDevice;
use agent_bridge_client::{BridgeConnection, ConnectionState, PeerNetworkConfig};
use serde::Serialize;
use std::{collections::HashMap, sync::Arc};
use tauri::{AppHandle, Emitter};

/// Serialised to `controller-device-state` events.
#[derive(Debug, Clone, Serialize)]
pub struct DeviceStateEvent {
    pub device_id: String,
    pub state: String,
    pub path_kind: Option<String>,
    pub detail: Option<String>,
}

struct ManagedConnection {
    pub device: RemoteDevice,
    pub connection: Arc<BridgeConnection>,
    keepalive: Option<tokio::task::JoinHandle<()>>,
}

pub struct ConnectionPool {
    connections: HashMap<String, ManagedConnection>,
}

impl ConnectionPool {
    pub fn new() -> Self {
        Self {
            connections: HashMap::new(),
        }
    }

    /// Register a device and start connecting in the background.
    pub fn add(
        &mut self,
        device: RemoteDevice,
        key_path: &str,
        access_key: Option<&str>,
        app: AppHandle,
    ) -> Result<(), agent_bridge_client::BridgeError> {
        let device_id = device.device_id.clone();
        if self.connections.contains_key(&device_id) {
            return Ok(());
        }
        let network = PeerNetworkConfig {
            relay_url: device.relay_url.clone(),
            relay_access_key: access_key.map(String::from),
            direct_addresses: device.direct_addresses.clone(),
        };
        let conn = BridgeConnection::with_network(
            key_path.to_string(),
            device.endpoint_id.clone(),
            network,
        )?;
        let keepalive = tokio::spawn(keepalive_loop(
            device_id.clone(),
            conn.clone(),
            app,
        ));
        self.connections.insert(
            device_id,
            ManagedConnection {
                device,
                connection: conn,
                keepalive: Some(keepalive),
            },
        );
        Ok(())
    }

    /// Replace an existing connection (if any) and start dialing with updated settings.
    pub async fn replace(
        &mut self,
        device: RemoteDevice,
        key_path: &str,
        access_key: Option<&str>,
        app: AppHandle,
    ) -> Result<(), agent_bridge_client::BridgeError> {
        self.remove(&device.device_id).await;
        self.add(device, key_path, access_key, app)
    }

    /// Whether the given device currently has a live connected transport.
    pub fn is_connected(&self, device_id: &str) -> bool {
        self.connections
            .get(device_id)
            .is_some_and(|m| m.connection.state() == ConnectionState::Connected)
    }

    /// Get the live connection for a device.
    pub fn get(&self, device_id: &str) -> Option<Arc<BridgeConnection>> {
        self.connections.get(device_id).map(|m| m.connection.clone())
    }

    /// Snapshot of all devices with their current connection states.
    pub fn device_states(&self) -> Vec<DeviceStateEvent> {
        self.connections
            .values()
            .map(|m| {
                let state = m.connection.state();
                DeviceStateEvent {
                    device_id: m.device.device_id.clone(),
                    state: state_label(&state).into(),
                    path_kind: None,
                    detail: match &state {
                        ConnectionState::Failed { message, .. } => Some(message.clone()),
                        _ => None,
                    },
                }
            })
            .collect()
    }

    /// Disconnect and remove a device from the pool.
    pub async fn remove(&mut self, device_id: &str) {
        if let Some(mut entry) = self.connections.remove(device_id) {
            if let Some(handle) = entry.keepalive.take() {
                handle.abort();
            }
            entry.connection.disconnect().await;
        }
    }

    /// Disconnect all devices (for shutdown).
    pub async fn disconnect_all(&mut self) {
        for (_, mut entry) in self.connections.drain() {
            if let Some(handle) = entry.keepalive.take() {
                handle.abort();
            }
            entry.connection.disconnect().await;
        }
    }
}

fn state_label(state: &ConnectionState) -> &'static str {
    match state {
        ConnectionState::Idle => "idle",
        ConnectionState::Connecting => "connecting",
        ConnectionState::Connected => "connected",
        ConnectionState::Disconnected => "disconnected",
        ConnectionState::Failed { .. } => "failed",
    }
}

/// Background loop: connect → periodic ping → reconnect on failure.
async fn keepalive_loop(device_id: String, conn: Arc<BridgeConnection>, app: AppHandle) {
    // Initial connect.
    emit_state(&app, &device_id, "connecting", None);
    let state = conn.connect().await;
    let detail = fail_detail(&state);
    match &state {
        ConnectionState::Connected => {
            log::info!("Controller: connected {device_id}");
        }
        ConnectionState::Failed { code, message } => {
            log::warn!("Controller: initial connect failed for {device_id} ({code}): {message}");
        }
        other => {
            log::info!(
                "Controller: initial connect for {device_id} ended in {}",
                state_label(other)
            );
        }
    }
    emit_state(&app, &device_id, state_label(&state), detail);

    loop {
        match conn.state() {
            ConnectionState::Connected => {
                // Keep the 30-second healthy Ping cadence, but observe transport
                // closure promptly rather than leaving devices green until then.
                wait_for_healthcheck(&conn, std::time::Duration::from_secs(30)).await;
                if conn.state() != ConnectionState::Connected || conn.ping().await.is_err() {
                    emit_state(&app, &device_id, "disconnected", None);
                    reconnect(&device_id, &conn, &app).await;
                } else {
                    // Update path kind after a successful ping.
                    let path_kind = conn.path_kind().await;
                    let _ = app.emit(
                        "controller-device-state",
                        DeviceStateEvent {
                            device_id: device_id.clone(),
                            state: "connected".into(),
                            path_kind: Some(path_kind),
                            detail: None,
                        },
                    );
                }
            }
            ConnectionState::Disconnected | ConnectionState::Failed { .. } => {
                reconnect(&device_id, &conn, &app).await;
            }
            _ => {
                // Idle or Connecting — wait and check again.
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            }
        }
    }
}

/// Wake for the regular probe or when QUIC closes. Polling the cheap native
/// state avoids a new exported UniFFI API while bounding stale-online events.
async fn wait_for_healthcheck(conn: &BridgeConnection, interval: std::time::Duration) {
    let deadline = tokio::time::Instant::now() + interval;
    while conn.state() == ConnectionState::Connected {
        let now = tokio::time::Instant::now();
        if now >= deadline { return; }
        tokio::time::sleep((deadline - now).min(std::time::Duration::from_secs(1))).await;
    }
}

/// Exponential-backoff reconnect: 2s → 5s → 10s → 30s (capped).
async fn reconnect(device_id: &str, conn: &Arc<BridgeConnection>, app: &AppHandle) {
    const DELAYS: &[u64] = &[2, 5, 10, 30, 30, 30];
    for (attempt, &delay) in DELAYS.iter().cycle().enumerate() {
        if attempt > 0 {
            tokio::time::sleep(std::time::Duration::from_secs(delay)).await;
        }
        emit_state(app, device_id, "connecting", None);
        let state = conn.reconnect().await;
        let label = state_label(&state);
        let detail = fail_detail(&state);
        emit_state(app, device_id, label, detail.clone());
        if matches!(state, ConnectionState::Connected) {
            log::info!("Controller: reconnected {device_id}");
            return;
        }
        // Log early attempts and periodic retries at WARN so diagnostics capture
        // persistent failures without flooding the rotated log file.
        if attempt < 3 || (attempt < 36 && attempt % 6 == 0) {
            match detail {
                Some(reason) => {
                    log::warn!(
                        "Controller: reconnect {device_id} attempt {attempt} → {label} ({reason})"
                    );
                }
                None => {
                    log::warn!("Controller: reconnect {device_id} attempt {attempt} → {label}");
                }
            }
        }
    }
}

fn emit_state(app: &AppHandle, device_id: &str, state: &str, detail: Option<String>) {
    let _ = app.emit(
        "controller-device-state",
        DeviceStateEvent {
            device_id: device_id.to_string(),
            state: state.to_string(),
            path_kind: None,
            detail,
        },
    );
}

fn fail_detail(state: &ConnectionState) -> Option<String> {
    match state {
        ConnectionState::Failed { message, .. } => Some(message.clone()),
        _ => None,
    }
}
