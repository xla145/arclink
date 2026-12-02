//! Persistent registry of paired remote Macs.
//!
//! Device metadata is stored in a JSON file; relay access keys live in the
//! macOS Keychain and are referenced by a stable key derived from the
//! device id.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// One paired remote Mac.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteDevice {
    /// Stable remote identity, equal to endpoint_id (not the local pairing identity).
    pub device_id: String,
    pub endpoint_id: String,
    pub name: String,
    pub relay_url: Option<String>,
    /// The Keychain account name that holds the relay access key.
    pub credential_ref: String,
    #[serde(default)]
    pub direct_addresses: Vec<String>,
    pub paired_at: String,
    pub last_seen: Option<String>,
}

/// In-memory registry backed by a JSON file.
pub struct DeviceRegistry {
    path: PathBuf,
    devices: Vec<RemoteDevice>,
    dirty: bool,
}

impl DeviceRegistry {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            devices: Vec::new(),
            dirty: false,
        }
    }

    /// Load devices from disk. Missing file is not an error (empty list).
    pub fn load(&mut self) -> Result<(), String> {
        if !self.path.exists() {
            self.devices.clear();
            return Ok(());
        }
        let data =
            std::fs::read_to_string(&self.path).map_err(|e| format!("read failed: {e}"))?;
        self.devices =
            serde_json::from_str(&data).map_err(|e| format!("parse failed: {e}"))?;
        // Older desktop builds used PairOutcome.device_id (the local client ID).
        // Migrate metadata only: keep the stored Keychain reference and endpoint
        // key/grants unchanged, so existing pairings do not need to be repeated.
        self.dirty = false;
        for device in &mut self.devices {
            if device.device_id != device.endpoint_id {
                device.device_id = device.endpoint_id.clone();
                self.dirty = true;
            }
        }
        self.save()
    }

    /// Persist the current list to disk.
    pub fn save(&mut self) -> Result<(), String> {
        if !self.dirty {
            return Ok(());
        }
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("cannot create directory: {e}"))?;
        }
        let json = serde_json::to_string_pretty(&self.devices)
            .map_err(|e| format!("serialize failed: {e}"))?;
        std::fs::write(&self.path, json).map_err(|e| format!("write failed: {e}"))?;
        self.dirty = false;
        Ok(())
    }

    pub fn list(&self) -> &[RemoteDevice] {
        &self.devices
    }

    pub fn get(&self, device_id: &str) -> Option<&RemoteDevice> {
        self.devices.iter().find(|d| d.device_id == device_id)
    }

    /// Add a newly paired device. Returns an error if the device id already exists.
    pub fn add(&mut self, device: RemoteDevice) -> Result<(), String> {
        if self.devices.iter().any(|d| d.device_id == device.device_id) {
            return Err(format!(
                "device {} already registered",
                device.device_id
            ));
        }
        self.devices.push(device);
        self.dirty = true;
        self.save()
    }

    /// Add a new device or refresh an existing device's connection metadata in place.
    /// Returns the previous record when updating an existing device.
    pub fn upsert(&mut self, mut device: RemoteDevice) -> Result<Option<RemoteDevice>, String> {
        if let Some(existing) = self
            .devices
            .iter_mut()
            .find(|d| d.device_id == device.device_id)
        {
            let previous = existing.clone();
            device.paired_at = previous.paired_at.clone();
            *existing = device;
            self.dirty = true;
            self.save()?;
            return Ok(Some(previous));
        }
        self.devices.push(device);
        self.dirty = true;
        self.save()?;
        Ok(None)
    }

    /// Update a saved device's relay URL and credential reference in place.
    /// Returns `(updated, previous)` so the caller can clean up superseded credentials.
    pub fn update_relay(
        &mut self,
        device_id: &str,
        relay_url: Option<String>,
        credential_ref: String,
    ) -> Result<(RemoteDevice, RemoteDevice), String> {
        let device = self
            .devices
            .iter_mut()
            .find(|d| d.device_id == device_id)
            .ok_or_else(|| format!("device {device_id} not found"))?;
        let previous = device.clone();
        device.relay_url = relay_url;
        device.credential_ref = credential_ref;
        let updated = device.clone();
        self.dirty = true;
        self.save()?;
        Ok((updated, previous))
    }

    /// Whether any saved device still references the given Keychain account name.
    pub fn credential_ref_in_use(&self, reference: &str) -> bool {
        self.devices.iter().any(|d| d.credential_ref == reference)
    }

    /// Remove a device by id. Returns the removed device or None.
    pub fn remove(&mut self, device_id: &str) -> Option<RemoteDevice> {
        let pos = self
            .devices
            .iter()
            .position(|d| d.device_id == device_id)?;
        let removed = self.devices.remove(pos);
        self.dirty = true;
        let _ = self.save();
        Some(removed)
    }

    /// Update the display name for a device.
    pub fn rename(&mut self, device_id: &str, name: String) -> Result<(), String> {
        let device = self
            .devices
            .iter_mut()
            .find(|d| d.device_id == device_id)
            .ok_or_else(|| format!("device {device_id} not found"))?;
        device.name = name;
        self.dirty = true;
        self.save()
    }

    /// Touch the last-seen timestamp.
    pub fn touch(&mut self, device_id: &str) {
        if let Some(device) = self
            .devices
            .iter_mut()
            .find(|d| d.device_id == device_id)
        {
            device.last_seen = Some(chrono::Utc::now().to_rfc3339());
            self.dirty = true;
            let _ = self.save();
        }
    }
}

// ---------------------------------------------------------------------------
// Keychain credential helpers
// ---------------------------------------------------------------------------

const KEYCHAIN_SERVICE: &str = "com.arclink.desktop.controller";

/// Derive the Keychain account name from a device id.
pub fn credential_ref(device_id: &str) -> String {
    format!("controller:{device_id}")
}

/// Store a relay access key in the Keychain.
pub fn store_credential(reference: &str, access_key: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use security_framework::passwords::set_generic_password;
        set_generic_password(KEYCHAIN_SERVICE, reference, access_key.as_bytes())
            .map_err(|e| format!("keychain write failed: {e}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (reference, access_key);
        Err("credential storage not supported on this platform".into())
    }
}

/// Load a relay access key from the Keychain.
pub fn load_credential(reference: &str) -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        use security_framework::passwords::get_generic_password;
        match get_generic_password(KEYCHAIN_SERVICE, reference) {
            Ok(data) => String::from_utf8(data.to_vec())
                .map(Some)
                .map_err(|e| format!("credential decode failed: {e}")),
            Err(e) if e.code() == -25300 /* errSecItemNotFound */ => Ok(None),
            Err(e) => Err(format!("keychain read failed: {e}")),
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = reference;
        Ok(None)
    }
}

/// Remove a relay access key from the Keychain.
pub fn remove_credential(reference: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use security_framework::passwords::delete_generic_password;
        match delete_generic_password(KEYCHAIN_SERVICE, reference) {
            Ok(()) => Ok(()),
            Err(e) if e.code() == -25300 /* errSecItemNotFound */ => Ok(()),
            Err(e) => Err(format!("keychain delete failed: {e}")),
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = reference;
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_crud() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("devices.json");
        let mut reg = DeviceRegistry::new(path.clone());

        // Empty on first load
        reg.load().unwrap();
        assert!(reg.list().is_empty());

        // Add
        let device = RemoteDevice {
            device_id: "d1".into(),
            endpoint_id: "d1".into(),
            name: "Mac-A".into(),
            relay_url: Some("https://relay.test/".into()),
            credential_ref: "controller:d1".into(),
            direct_addresses: vec![],
            paired_at: "2026-01-01T00:00:00Z".into(),
            last_seen: None,
        };
        reg.add(device).unwrap();
        assert_eq!(reg.list().len(), 1);

        // Duplicate fails
        let dup = RemoteDevice {
            device_id: "d1".into(),
            endpoint_id: "d1".into(),
            name: "Mac-A-dup".into(),
            relay_url: None,
            credential_ref: "controller:d1".into(),
            direct_addresses: vec![],
            paired_at: "2026-01-01T00:00:00Z".into(),
            last_seen: None,
        };
        assert!(reg.add(dup).is_err());

        // Rename
        reg.rename("d1", "Mac-Renamed".into()).unwrap();
        assert_eq!(reg.get("d1").unwrap().name, "Mac-Renamed");

        // Persist and reload
        let mut reg2 = DeviceRegistry::new(path);
        reg2.load().unwrap();
        assert_eq!(reg2.list().len(), 1);
        assert_eq!(reg2.get("d1").unwrap().name, "Mac-Renamed");

        // Remove
        let removed = reg2.remove("d1");
        assert!(removed.is_some());
        assert!(reg2.list().is_empty());

        // Remove non-existent is None
        assert!(reg2.remove("d1").is_none());
    }

    #[test]
    fn legacy_local_ids_migrate_without_changing_credentials_or_pairing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("devices.json");
        let legacy = RemoteDevice {
            device_id: "local-controller".into(),
            endpoint_id: "remote-a".into(),
            name: "Mac A".into(),
            relay_url: None,
            credential_ref: credential_ref("local-controller"),
            direct_addresses: vec!["127.0.0.1:1234".into()],
            paired_at: "2026-01-01T00:00:00Z".into(),
            last_seen: None,
        };
        std::fs::write(&path, serde_json::to_vec(&vec![legacy]).unwrap()).unwrap();
        let mut registry = DeviceRegistry::new(path.clone());
        registry.load().unwrap();
        assert!(registry.get("local-controller").is_none());
        let first = registry.get("remote-a").unwrap().clone();
        assert_eq!(first.credential_ref, credential_ref("local-controller"));
        assert_eq!(first.direct_addresses, ["127.0.0.1:1234"]);
        assert_eq!(first.paired_at, "2026-01-01T00:00:00Z");
        // A second Mac paired by the SAME controller must have an independent key.
        let mut second = first.clone();
        second.device_id = "remote-b".into();
        second.endpoint_id = "remote-b".into();
        second.credential_ref = credential_ref("remote-b");
        registry.add(second).unwrap();
        let mut reloaded = DeviceRegistry::new(path);
        reloaded.load().unwrap();
        assert_eq!(reloaded.list().len(), 2);
        assert_eq!(
            reloaded.get("remote-a").unwrap().credential_ref,
            first.credential_ref
        );
        reloaded.remove("remote-b").unwrap();
        assert!(reloaded.get("remote-a").is_some());
    }

    #[test]
    fn credential_ref_format() {
        assert_eq!(credential_ref("abc123"), "controller:abc123");
    }

    #[test]
    fn load_missing_file_is_ok() {
        let dir = tempfile::tempdir().unwrap();
        let mut reg = DeviceRegistry::new(dir.path().join("nonexistent.json"));
        reg.load().unwrap();
        assert!(reg.list().is_empty());
    }

    #[test]
    fn load_corrupt_file_is_err() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("devices.json");
        std::fs::write(&path, "not json").unwrap();
        let mut reg = DeviceRegistry::new(path);
        assert!(reg.load().is_err());
    }

    #[test]
    fn upsert_refreshes_existing_device_and_preserves_paired_at() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("devices.json");
        let mut reg = DeviceRegistry::new(path.clone());
        let initial = RemoteDevice {
            device_id: "remote-1".into(),
            endpoint_id: "remote-1".into(),
            name: "Mac A".into(),
            relay_url: Some("https://usw1-1.relay.n0.iroh.link./".into()),
            credential_ref: "controller:legacy-local".into(),
            direct_addresses: vec!["192.168.1.2:1234".into()],
            paired_at: "2026-01-01T00:00:00Z".into(),
            last_seen: None,
        };
        assert!(reg.upsert(initial).unwrap().is_none());

        let refreshed = RemoteDevice {
            device_id: "remote-1".into(),
            endpoint_id: "remote-1".into(),
            name: "Mac A".into(),
            relay_url: Some("https://47.121.193.181/".into()),
            credential_ref: credential_ref("remote-1"),
            direct_addresses: vec!["192.168.1.2:5678".into()],
            paired_at: "2026-12-02T00:00:00Z".into(),
            last_seen: Some("2026-12-02T00:00:00Z".into()),
        };
        let previous = reg.upsert(refreshed).unwrap().expect("should return previous");
        assert_eq!(previous.credential_ref, "controller:legacy-local");
        assert!(!reg.credential_ref_in_use(&previous.credential_ref));
        assert!(reg.credential_ref_in_use(&credential_ref("remote-1")));

        let mut reloaded = DeviceRegistry::new(path);
        reloaded.load().unwrap();
        assert_eq!(reloaded.list().len(), 1);
        let saved = reloaded.get("remote-1").unwrap();
        assert_eq!(saved.paired_at, "2026-01-01T00:00:00Z");
        assert_eq!(saved.relay_url.as_deref(), Some("https://47.121.193.181/"));
        assert_eq!(saved.direct_addresses, ["192.168.1.2:5678"]);
    }

    #[test]
    fn update_relay_persists_new_relay_and_returns_previous() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("devices.json");
        let mut reg = DeviceRegistry::new(path.clone());
        reg.add(RemoteDevice {
            device_id: "remote-1".into(),
            endpoint_id: "remote-1".into(),
            name: "Mac A".into(),
            relay_url: Some("https://usw1-1.relay.n0.iroh.link./".into()),
            credential_ref: "controller:old".into(),
            direct_addresses: vec![],
            paired_at: "2026-01-01T00:00:00Z".into(),
            last_seen: None,
        })
        .unwrap();

        let (updated, previous) = reg
            .update_relay(
                "remote-1",
                Some("https://47.121.193.181/".into()),
                credential_ref("remote-1"),
            )
            .unwrap();
        assert_eq!(
            previous.relay_url.as_deref(),
            Some("https://usw1-1.relay.n0.iroh.link./")
        );
        assert_eq!(updated.relay_url.as_deref(), Some("https://47.121.193.181/"));
        assert_eq!(updated.credential_ref, credential_ref("remote-1"));

        let mut reloaded = DeviceRegistry::new(path);
        reloaded.load().unwrap();
        assert_eq!(
            reloaded.get("remote-1").unwrap().relay_url.as_deref(),
            Some("https://47.121.193.181/")
        );
    }
}
