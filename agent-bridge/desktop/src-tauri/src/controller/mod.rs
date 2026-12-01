//! Controller: connect to and operate agents on remote Macs.
//!
//! This is the client-side counterpart to the agentd daemon which runs as the
//! server. The controller reuses `agent-bridge-client::BridgeConnection` —
//! the same library the iOS app uses — to pair with, connect to and send
//! commands to remote Macs.

pub mod commands;
pub mod connections;
pub mod io_relay;
pub mod registry;

use connections::ConnectionPool;
use registry::DeviceRegistry;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};
use tokio::sync::Mutex;

/// Tauri managed state for the controller subsystem.
pub struct ControllerState {
    pub registry: Mutex<DeviceRegistry>,
    pub pool: Mutex<ConnectionPool>,
    /// The iroh secret-key file path used by all outgoing connections.
    pub key_path: PathBuf,
}

impl ControllerState {
    pub fn new(data_dir: PathBuf) -> Self {
        let registry_path = data_dir.join("controller").join("devices.json");
        let key_path = data_dir.join("controller").join("iroh-key");
        Self {
            registry: Mutex::new(DeviceRegistry::new(registry_path)),
            pool: Mutex::new(ConnectionPool::new()),
            key_path,
        }
    }
}

/// Initialize the controller: load saved devices and start connecting.
///
/// Called from `runtime::initialize` after the daemon is up. Failures are
/// logged but do not block the app — the agentd server side works
/// independently.
pub async fn initialize(app: AppHandle) {
    let state = app.state::<ControllerState>();
    let key_dir = state.key_path.parent().unwrap().to_owned();
    if let Err(e) = std::fs::create_dir_all(&key_dir) {
        log::warn!("Controller: cannot create data dir: {e}");
        return;
    }
    let devices = {
        let mut reg = state.registry.lock().await;
        if let Err(e) = reg.load() {
            log::warn!("Controller: cannot load device registry: {e}");
        }
        reg.list().to_vec()
    };
    if devices.is_empty() {
        log::info!("Controller: no saved devices");
        return;
    }
    log::info!("Controller: connecting to {} saved device(s)", devices.len());
    let key_path = state.key_path.to_string_lossy().to_string();
    for device in &devices {
        let credential = match registry::load_credential(&device.credential_ref) {
            Ok(Some(key)) => Some(key),
            Ok(None) => {
                log::warn!(
                    "Controller: no credential for {} ({})",
                    device.name,
                    device.device_id
                );
                None
            }
            Err(e) => {
                log::warn!(
                    "Controller: credential error for {} ({}): {e}",
                    device.name,
                    device.device_id
                );
                None
            }
        };
        let mut pool = state.pool.lock().await;
        pool.add(
            device.clone(),
            &key_path,
            credential.as_deref(),
            app.clone(),
        );
    }
}

/// Shut down all controller connections gracefully.
pub async fn shutdown(app: &AppHandle) {
    let state = app.state::<ControllerState>();
    let mut pool = state.pool.lock().await;
    pool.disconnect_all().await;
    log::info!("Controller: all connections closed");
}
