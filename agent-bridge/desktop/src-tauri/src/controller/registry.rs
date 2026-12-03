//! Persistent registry of paired remote Macs.
//!
//! Device metadata is stored in a JSON file; relay access keys live in the
//! macOS Keychain and are referenced by a stable key derived from the
//! device id.

use serde::{Deserialize, Serialize};
use std::{io::Write, path::PathBuf};

/// One paired remote Mac.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteDevice {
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
    load_failed: bool,
}

impl DeviceRegistry {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            devices: Vec::new(),
            load_failed: false,
        }
    }

    /// A corrupt registry stays read-only until it has been repaired/reloaded.
    pub fn load(&mut self) -> Result<(), String> {
        let result = (|| {
            let data = match std::fs::read_to_string(&self.path) {
                Ok(data) => data,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
                Err(e) => return Err(format!("read failed: {e}")),
            };
            serde_json::from_str(&data).map_err(|e| format!("parse failed: {e}"))
        })();
        match result {
            Ok(devices) => {
                self.load_failed = false;
                // Older clients stored their own ID here. Migrate only the UI/pool
                // ID, keeping the endpoint and Keychain references unchanged.
                let mut devices: Vec<RemoteDevice> = devices;
                if devices
                    .iter()
                    .any(|device| device.device_id != device.endpoint_id)
                {
                    for device in &mut devices {
                        device.device_id.clone_from(&device.endpoint_id);
                    }
                    if let Err(error) = self.replace(devices) {
                        self.load_failed = true;
                        return Err(error);
                    }
                } else {
                    self.devices = devices;
                }
                Ok(())
            }
            Err(error) => {
                self.load_failed = true;
                Err(error)
            }
        }
    }

    /// Commit to disk atomically before publishing the new in-memory state.
    fn replace(&mut self, devices: Vec<RemoteDevice>) -> Result<(), String> {
        if self.load_failed {
            return Err("设备记录无法读取，请修复文件后重试。".into());
        }
        let parent = self.path.parent().ok_or("missing registry directory")?;
        std::fs::create_dir_all(parent).map_err(|e| format!("cannot create directory: {e}"))?;
        let json =
            serde_json::to_vec_pretty(&devices).map_err(|e| format!("serialize failed: {e}"))?;
        let mut temporary = tempfile::NamedTempFile::new_in(parent)
            .map_err(|e| format!("temporary file failed: {e}"))?;
        temporary
            .write_all(&json)
            .map_err(|e| format!("write failed: {e}"))?;
        temporary
            .as_file()
            .sync_all()
            .map_err(|e| format!("sync failed: {e}"))?;
        temporary
            .persist(&self.path)
            .map_err(|e| format!("commit failed: {e}"))?;
        self.devices = devices;
        Ok(())
    }

    pub fn list(&self) -> &[RemoteDevice] {
        &self.devices
    }

    pub fn get(&self, device_id: &str) -> Option<&RemoteDevice> {
        self.devices.iter().find(|d| d.device_id == device_id)
    }

    pub fn contains_endpoint(&self, endpoint_id: &str) -> bool {
        self.devices.iter().any(|d| d.endpoint_id == endpoint_id)
    }

    pub fn add(&mut self, device: RemoteDevice) -> Result<(), String> {
        if self.get(&device.device_id).is_some() || self.contains_endpoint(&device.endpoint_id) {
            return Err("这台 Mac 已配对；请先移除原设备后再重新配对。".into());
        }
        let mut next = self.devices.clone();
        next.push(device);
        self.replace(next)
    }

    pub fn update_relay(
        &mut self,
        device_id: &str,
        expected: &RemoteDevice,
        relay_url: Option<String>,
        credential_ref: String,
    ) -> Result<RemoteDevice, String> {
        let mut next = self.devices.clone();
        let device = next
            .iter_mut()
            .find(|device| device.device_id == device_id)
            .ok_or_else(|| "设备未找到。".to_string())?;
        if device.relay_url != expected.relay_url
            || device.credential_ref != expected.credential_ref
        {
            return Err("中继设置已改变，请刷新后重试。".into());
        }
        device.relay_url = relay_url;
        device.credential_ref = credential_ref;
        let updated = device.clone();
        self.replace(next)?;
        Ok(updated)
    }

    pub fn credential_ref_in_use(&self, reference: &str) -> bool {
        self.devices
            .iter()
            .any(|device| device.credential_ref == reference)
    }

    pub fn remove(&mut self, device_id: &str) -> Result<Option<RemoteDevice>, String> {
        let Some(pos) = self.devices.iter().position(|d| d.device_id == device_id) else {
            return Ok(None);
        };
        let mut next = self.devices.clone();
        let removed = next.remove(pos);
        self.replace(next)?;
        Ok(Some(removed))
    }

    pub fn rename(&mut self, device_id: &str, name: String) -> Result<(), String> {
        let mut next = self.devices.clone();
        let device = next
            .iter_mut()
            .find(|d| d.device_id == device_id)
            .ok_or_else(|| format!("device {device_id} not found"))?;
        device.name = name;
        self.replace(next)
    }

    pub fn touch(&mut self, device_id: &str) {
        let mut next = self.devices.clone();
        if let Some(device) = next.iter_mut().find(|d| d.device_id == device_id) {
            device.last_seen = Some(chrono::Utc::now().to_rfc3339());
            let _ = self.replace(next);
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
            endpoint_id: "ep1".into(),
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
            endpoint_id: "ep1".into(),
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
        let migrated = reg2
            .get("ep1")
            .expect("legacy record uses remote endpoint as UI ID");
        assert_eq!(migrated.name, "Mac-Renamed");
        assert_eq!(migrated.credential_ref, "controller:d1");
        assert_eq!(migrated.paired_at, "2026-01-01T00:00:00Z");

        // Remove
        let removed = reg2.remove("ep1").unwrap();
        assert!(removed.is_some());
        assert!(reg2.list().is_empty());

        // Remove non-existent is None
        assert!(reg2.remove("ep1").unwrap().is_none());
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
    fn fixture(id: &str) -> RemoteDevice {
        RemoteDevice {
            device_id: id.into(),
            endpoint_id: id.into(),
            name: "Original".into(),
            relay_url: None,
            credential_ref: credential_ref(id),
            direct_addresses: vec![],
            paired_at: "2026-12-01T00:00:00Z".into(),
            last_seen: None,
        }
    }

    #[test]
    fn failed_mutations_preserve_memory_and_previous_disk_state() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("devices.json");
        let mut reg = DeviceRegistry::new(path.clone());
        reg.add(fixture("one")).unwrap();
        let saved = std::fs::read(&path).unwrap();
        // A directory at the destination deterministically prevents atomic replacement.
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert!(reg.add(fixture("two")).is_err());
        assert!(reg.rename("one", "Wrong".into()).is_err());
        assert!(reg.remove("one").is_err());
        assert_eq!(reg.list().len(), 1);
        assert_eq!(reg.get("one").unwrap().name, "Original");
        std::fs::remove_dir(&path).unwrap();
        std::fs::write(&path, saved).unwrap();
        reg.load().unwrap();
        assert_eq!(reg.list().len(), 1);
        assert_eq!(reg.get("one").unwrap().name, "Original");
    }

    #[test]
    fn corrupt_registry_cannot_be_overwritten_by_pairing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("devices.json");
        std::fs::write(&path, "invalid json").unwrap();
        let mut reg = DeviceRegistry::new(path.clone());
        assert!(reg.load().is_err());
        assert!(reg.add(fixture("one")).is_err());
        assert_eq!(std::fs::read_to_string(path).unwrap(), "invalid json");
        assert!(reg.list().is_empty());
    }

    #[test]
    fn duplicate_endpoint_is_rejected_without_replacing_saved_device() {
        let dir = tempfile::tempdir().unwrap();
        let mut reg = DeviceRegistry::new(dir.path().join("devices.json"));
        reg.add(fixture("one")).unwrap();
        let mut duplicate = fixture("two");
        duplicate.endpoint_id = "one".into();
        assert!(reg.add(duplicate).is_err());
        assert_eq!(reg.list().len(), 1);
        assert_eq!(reg.get("one").unwrap().credential_ref, "controller:one");
    }
}
