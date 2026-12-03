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
    /// Shared relay lease copied from this desktop's local private relay settings.
    pub local_relay_lease: Mutex<Option<agent_bridge_client::SharedRelayLease>>,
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
            local_relay_lease: Mutex::new(None),
            key_path,
        }
    }
}

/// Compare two optional relay URLs after canonicalization.
pub fn canonical_relay_matches(a: Option<&str>, b: Option<&str>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => match (
            bridge_network::canonical_relay_url(a),
            bridge_network::canonical_relay_url(b),
        ) {
            (Ok(ca), Ok(cb)) => ca == cb,
            _ => false,
        },
        _ => false,
    }
}

/// Load this desktop's enabled private relay configuration (if any).
pub async fn load_local_relay(app: &AppHandle) -> Option<bridge_network::PeerNetwork> {
    let credential_app = app.clone();
    let settings =
        tokio::task::spawn_blocking(move || crate::network_settings::load(&credential_app))
            .await
            .ok()?
            .ok()?;
    if !settings.enabled {
        return None;
    }
    let network = settings.network().ok()?;
    network.hints.relay_url.as_ref()?;
    Some(network)
}

/// Resolve the relay access key for a saved device:
/// 1. Prefer the device's own Keychain credential when present.
/// 2. If absent, reuse this desktop's enabled private relay credential when
///    the device targets the same canonical relay origin.
pub async fn resolve_device_credential(
    device: &registry::RemoteDevice,
    local_relay: Option<&bridge_network::PeerNetwork>,
) -> Result<Option<String>, String> {
    let cred_ref = device.credential_ref.clone();
    let stored = tokio::task::spawn_blocking(move || registry::load_credential(&cred_ref))
        .await
        .map_err(|_| "凭证读取失败。".to_string())??;
    if stored.is_some() {
        return Ok(stored);
    }
    if let Some(local) = local_relay {
        if canonical_relay_matches(
            device.relay_url.as_deref(),
            local.hints.relay_url.as_deref(),
        ) && local.relay_access_key.is_some()
        {
            log::info!(
                "Controller: reusing local private relay credential for {} ({})",
                device.name,
                device.device_id
            );
            return Ok(local.relay_access_key.clone());
        }
    }
    Ok(None)
}

/// Register (or clear) this desktop's local private relay on the shared controller
/// endpoint so peers discovered on that relay via iroh DNS can authenticate automatically.
pub async fn sync_local_relay(
    app: &AppHandle,
    local_relay: Option<&bridge_network::PeerNetwork>,
) {
    let state = app.state::<ControllerState>();
    let key_path = state.key_path.to_string_lossy().to_string();
    let mut lease_guard = state.local_relay_lease.lock().await;
    if let Some(previous) = lease_guard.take() {
        previous.release().await;
    }
    let Some(network) = local_relay else {
        return;
    };
    let Some(relay_url) = network.hints.relay_url.clone() else {
        return;
    };
    let config = agent_bridge_client::PeerNetworkConfig {
        relay_url: Some(relay_url.clone()),
        relay_access_key: network.relay_access_key.clone(),
        direct_addresses: vec![],
    };
    match agent_bridge_client::register_shared_relay(&key_path, config).await {
        Ok(Some(lease)) => {
            log::info!("Controller: registered shared local relay {}", lease.url());
            *lease_guard = Some(lease);
        }
        Ok(None) => {}
        Err(error) => {
            log::warn!(
                "Controller: could not register shared local relay {} ({}): {}",
                relay_url,
                error.code(),
                error
            );
        }
    }
}

/// React to changes in this desktop's local relay settings:
/// refresh the shared relay lease and reconnect offline or local-relay-backed devices.
pub async fn on_local_network_updated(app: &AppHandle, network: &bridge_network::PeerNetwork) {
    let state = app.state::<ControllerState>();
    let key_path = state.key_path.to_string_lossy().to_string();
    let previous_local_url = state
        .local_relay_lease
        .lock()
        .await
        .as_ref()
        .map(|lease| lease.url().to_string());
    let local_relay = network.hints.relay_url.as_ref().map(|_| network);

    let devices = state.registry.lock().await.list().to_vec();
    let mut to_reconnect = Vec::new();
    {
        let mut pool = state.pool.lock().await;
        for device in devices {
            let connected = pool.is_connected(&device.device_id);
            let matches_local = canonical_relay_matches(
                device.relay_url.as_deref(),
                previous_local_url.as_deref(),
            ) || canonical_relay_matches(
                device.relay_url.as_deref(),
                network.hints.relay_url.as_deref(),
            );
            let has_dedicated_cred = if matches_local {
                let cred_ref = device.credential_ref.clone();
                tokio::task::spawn_blocking(move || registry::load_credential(&cred_ref))
                    .await
                    .ok()
                    .and_then(Result::ok)
                    .flatten()
                    .is_some()
            } else {
                false
            };
            if !connected || (matches_local && !has_dedicated_cred) {
                pool.remove(&device.device_id).await;
                to_reconnect.push(device);
            }
        }
    }

    sync_local_relay(app, local_relay).await;

    for device in to_reconnect {
        let credential = match resolve_device_credential(&device, local_relay).await {
            Ok(key) => key,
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
        if let Err(error) = pool.add(
            device.clone(),
            &key_path,
            credential.as_deref(),
            app.clone(),
        ) {
            log::warn!(
                "Controller: cannot reconnect {} after relay update: {error}",
                device.name
            );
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
    let local_relay = load_local_relay(&app).await;
    sync_local_relay(&app, local_relay.as_ref()).await;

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
        let credential = match resolve_device_credential(device, local_relay.as_ref()).await {
            Ok(Some(key)) => Some(key),
            Ok(None) => {
                log::info!(
                    "Controller: no dedicated relay credential for {} ({}); using public/shared relay",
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
        if let Err(error) = pool.add(
            device.clone(),
            &key_path,
            credential.as_deref(),
            app.clone(),
        ) {
            log::warn!("Controller: cannot create saved connection: {error}");
        }
    }
}

/// Shut down all controller connections gracefully.
pub async fn shutdown(app: &AppHandle) {
    let state = app.state::<ControllerState>();
    {
        let mut pool = state.pool.lock().await;
        pool.disconnect_all().await;
    }
    if let Some(lease) = state.local_relay_lease.lock().await.take() {
        lease.release().await;
    }
    log::info!("Controller: all connections closed");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_relay_matches_normalizes_trailing_slash() {
        assert!(canonical_relay_matches(
            Some("https://47.121.193.181"),
            Some("https://47.121.193.181/")
        ));
        assert!(!canonical_relay_matches(
            Some("https://usw1-1.relay.n0.iroh.link./"),
            Some("https://47.121.193.181/")
        ));
        assert!(!canonical_relay_matches(None, Some("https://47.121.193.181/")));
    }
}
