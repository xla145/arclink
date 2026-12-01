//! Relay terminal IO from a remote agent process to the Tauri frontend.
//!
//! `attach_io` returns a long-lived stream. We bridge it to Tauri events so
//! the React side can subscribe with `listen("controller-io-*", ...)`.

use agent_bridge_client::{AgentIoCallback, IoHandle};
use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize)]
pub struct IoDataEvent {
    pub lease_id: String,
    pub data: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct IoExitEvent {
    pub lease_id: String,
    pub code: Option<i32>,
}

/// Store for active IO handles so we can write stdin / detach.
#[derive(Default)]
pub struct IoHandles {
    handles: Mutex<HashMap<String, Arc<IoHandle>>>,
}

impl IoHandles {
    pub fn insert(&self, lease_id: String, handle: Arc<IoHandle>) {
        self.handles.lock().unwrap().insert(lease_id, handle);
    }

    pub fn get(&self, lease_id: &str) -> Option<Arc<IoHandle>> {
        self.handles.lock().unwrap().get(lease_id).cloned()
    }

    pub fn remove(&self, lease_id: &str) -> Option<Arc<IoHandle>> {
        self.handles.lock().unwrap().remove(lease_id)
    }
}

/// Callback that forwards IO frames to Tauri events.
pub struct IoRelay {
    app: AppHandle,
    lease_id: String,
}

impl IoRelay {
    pub fn new(app: AppHandle, lease_id: String) -> Self {
        Self { app, lease_id }
    }
}

impl AgentIoCallback for IoRelay {
    fn on_stdout(&self, data: Vec<u8>, _cursor: u64, _offset: u64) {
        let _ = self.app.emit(
            "controller-io-stdout",
            IoDataEvent {
                lease_id: self.lease_id.clone(),
                data: String::from_utf8_lossy(&data).into_owned(),
            },
        );
    }

    fn on_stderr(&self, data: Vec<u8>, _cursor: u64, _offset: u64) {
        let _ = self.app.emit(
            "controller-io-stderr",
            IoDataEvent {
                lease_id: self.lease_id.clone(),
                data: String::from_utf8_lossy(&data).into_owned(),
            },
        );
    }

    fn on_gap(&self, _affected_channel: i32, _offset: u64, _lost_bytes: u64) {
        // Gap in the stream — nothing actionable on the frontend.
    }

    fn on_exit(&self, code: Option<i32>) {
        let _ = self.app.emit(
            "controller-io-exit",
            IoExitEvent {
                lease_id: self.lease_id.clone(),
                code,
            },
        );
    }

    fn on_error(&self, code: String, message: String) {
        let _ = self.app.emit(
            "controller-io-stderr",
            IoDataEvent {
                lease_id: self.lease_id.clone(),
                data: format!("[error:{code}] {message}"),
            },
        );
    }
}
