//! Window-owned PTY sessions for locally registered projects.
use agentd::{BridgeError, Result};
use serde::Serialize;
use std::{
    collections::{HashMap, VecDeque},
    path::PathBuf,
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tauri::{AppHandle, Manager, State, Webview};
use tokio::sync::Notify;

const MAX_SESSIONS_PER_WINDOW: usize = 8;
const MAX_SESSIONS: usize = 32;
const MAX_RETAINED_OUTPUT: usize = 256 * 1024;
const MAX_READ_BYTES: usize = 16 * 1024;
const MAX_INPUT_BYTES: usize = 16 * 1024;
const READ_WAIT: Duration = Duration::from_secs(12);

fn error(code: &str, message: &str) -> BridgeError {
    BridgeError::new(code, message)
}

fn closed() -> BridgeError {
    error("terminal_closed", "终端会话已关闭，可重新打开。")
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|err| err.into_inner())
}

fn workspace_owner(webview: &Webview) -> Result<String> {
    let window = webview.window();
    let label = window.label();
    let workspace = label == "workspace"
        || label.strip_prefix("workspace-").is_some_and(|suffix| {
            !suffix.is_empty() && suffix.bytes().all(|byte| byte.is_ascii_digit())
        });
    if !workspace || label != webview.label() {
        return Err(error("forbidden", "请在 ArcLink 工作台中操作本机终端。"));
    }
    Ok(label.to_owned())
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct TerminalSize {
    cols: u16,
    rows: u16,
}

fn checked_size(cols: u16, rows: u16) -> Result<TerminalSize> {
    if !(2..=512).contains(&cols) || !(2..=256).contains(&rows) {
        return Err(error("invalid_params", "终端尺寸超出可用范围。"));
    }
    Ok(TerminalSize { cols, rows })
}

#[derive(Default)]
struct Output {
    first_byte: u64,
    bytes: VecDeque<u8>,
    exit: Option<TerminalExit>,
}

impl Output {
    fn push(&mut self, bytes: &[u8]) {
        self.bytes.extend(bytes);
        let dropped = self.bytes.len().saturating_sub(MAX_RETAINED_OUTPUT);
        self.bytes.drain(..dropped);
        self.first_byte += dropped as u64;
    }

    fn read(&self, after: u64) -> Result<TerminalRead> {
        let end = self.first_byte + self.bytes.len() as u64;
        if after > end {
            return Err(error("invalid_params", "终端输出位置无效。"));
        }
        let truncated = after < self.first_byte;
        let start = after.max(self.first_byte);
        let offset = (start - self.first_byte) as usize;
        let bytes: Vec<u8> = self
            .bytes
            .iter()
            .skip(offset)
            .take(MAX_READ_BYTES)
            .copied()
            .collect();
        let next = start + bytes.len() as u64;
        Ok(TerminalRead {
            cursor: next.to_string(),
            bytes,
            truncated,
            exit: if next == end { self.exit.clone() } else { None },
        })
    }
}

#[derive(Clone, Serialize)]
pub struct TerminalExit {
    code: Option<u32>,
    signal: Option<String>,
    error: Option<String>,
}

#[derive(Serialize)]
pub struct TerminalRead {
    cursor: String,
    bytes: Vec<u8>,
    truncated: bool,
    exit: Option<TerminalExit>,
}

#[derive(Serialize)]
pub struct TerminalOpen {
    id: String,
    cwd: PathBuf,
}

#[derive(Default)]
struct TerminalState {
    output: Mutex<Output>,
    changed: Notify,
    closing: AtomicBool,
}

impl TerminalState {
    fn finish(&self, exit: TerminalExit) {
        lock(&self.output).exit = Some(exit);
        self.changed.notify_waiters();
    }

    async fn read(&self, after: u64) -> Result<TerminalRead> {
        let changed = self.changed.notified();
        tokio::pin!(changed);
        changed.as_mut().enable();
        let current = lock(&self.output).read(after)?;
        if !current.bytes.is_empty() || current.exit.is_some() || current.truncated {
            return Ok(current);
        }
        if self.closing.load(Ordering::Acquire) {
            return Err(closed());
        }
        let _ = tokio::time::timeout(READ_WAIT, changed).await;
        if self.closing.load(Ordering::Acquire) {
            return Err(closed());
        }
        lock(&self.output).read(after)
    }
}

struct Session {
    owner: String,
    state: Arc<TerminalState>,
    #[cfg(unix)]
    worker: unix::Worker,
}

impl Session {
    fn stop(&self) {
        self.state.closing.store(true, Ordering::Release);
        self.state.changed.notify_waiters();
        #[cfg(unix)]
        self.worker.wake();
    }

    fn active(&self) -> Result<()> {
        if self.state.closing.load(Ordering::Acquire) || lock(&self.state.output).exit.is_some() {
            return Err(closed());
        }
        Ok(())
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.stop();
    }
}

#[derive(Default)]
struct Registry {
    sessions: HashMap<String, Arc<Session>>,
    window_scopes: HashMap<String, Arc<()>>,
}

#[derive(Default)]
pub struct WorkspaceTerminals(Mutex<Registry>);

impl WorkspaceTerminals {
    fn get(&self, owner: &str, id: &str) -> Result<Arc<Session>> {
        lock(&self.0)
            .sessions
            .get(id)
            .filter(|session| session.owner == owner)
            .cloned()
            .ok_or_else(closed)
    }

    fn close_matching(&self, owner: Option<&str>) {
        let mut registry = lock(&self.0);
        let mut removed = Vec::new();
        if let Some(owner) = owner {
            registry.window_scopes.remove(owner);
        } else {
            registry.window_scopes.clear();
        }
        registry.sessions.retain(|_, session| {
            if owner.is_none_or(|owner| session.owner == owner) {
                session.stop();
                removed.push(session.clone());
                false
            } else {
                true
            }
        });
        drop(registry);
        #[cfg(unix)]
        unix::wait_until_stopped(&removed);
    }

    pub fn close_window(&self, label: &str) {
        self.close_matching(Some(label));
    }

    pub fn close_all(&self) {
        self.close_matching(None);
    }
}

#[tauri::command]
pub async fn workspace_terminal_open(
    app: AppHandle,
    webview: Webview,
    terminals: State<'_, WorkspaceTerminals>,
    project_id: String,
    cols: u16,
    rows: u16,
    script: Option<String>,
) -> Result<TerminalOpen> {
    let owner = workspace_owner(&webview)?;
    let size = checked_size(cols, rows)?;
    if script.as_ref().is_some_and(|script| {
        script.trim().is_empty() || script.len() > MAX_INPUT_BYTES || script.contains('\0')
    }) {
        return Err(error("invalid_params", "项目脚本为空或超出长度限制。"));
    }
    let scope = lock(&terminals.0)
        .window_scopes
        .entry(owner.clone())
        .or_default()
        .clone();
    let daemon = crate::runtime::service(&app).await?;
    let app_for_open = app.clone();
    tokio::task::spawn_blocking(move || {
        let project = daemon
            .local_managed_projects()?
            .into_iter()
            .find(|project| project.id == project_id)
            .ok_or_else(|| error("forbidden", "只有已登记的本机项目可打开终端。"))?;
        let home = app_for_open
            .path()
            .home_dir()
            .and_then(|path| path.canonicalize().map_err(tauri::Error::Io))
            .map_err(|_| error("terminal_open", "无法读取本机个人目录。"))?;
        let cwd = PathBuf::from(project.canonical_root);
        if !cwd
            .canonicalize()
            .is_ok_and(|path| path == cwd && path.starts_with(&home) && path.is_dir())
        {
            return Err(error("forbidden", "项目目录已移动或不在本机个人目录内。"));
        }
        let terminals = app_for_open.state::<WorkspaceTerminals>();
        let mut registry = lock(&terminals.0);
        if !registry
            .window_scopes
            .get(&owner)
            .is_some_and(|current| Arc::ptr_eq(current, &scope))
            || app_for_open.get_webview_window(&owner).is_none()
            || app_for_open
                .state::<crate::runtime::AppState>()
                .stopping
                .load(Ordering::Acquire)
        {
            return Err(closed());
        }
        if registry.sessions.len() >= MAX_SESSIONS
            || registry
                .sessions
                .values()
                .filter(|session| session.owner == owner)
                .count()
                >= MAX_SESSIONS_PER_WINDOW
        {
            return Err(error(
                "terminal_limit",
                "终端标签已达上限，请关闭一个终端。",
            ));
        }
        #[cfg(unix)]
        {
            let state = Arc::new(TerminalState::default());
            let worker = unix::Worker::spawn(&cwd, size, script, state.clone())?;
            let id = uuid::Uuid::new_v4().to_string();
            registry.sessions.insert(
                id.clone(),
                Arc::new(Session {
                    owner,
                    state,
                    worker,
                }),
            );
            Ok(TerminalOpen { id, cwd })
        }
        #[cfg(not(unix))]
        Err(error("unavailable", "此系统不支持 ArcLink 交互式终端。"))
    })
    .await
    .map_err(|_| error("terminal_open", "无法启动终端。"))?
}

#[tauri::command]
pub async fn workspace_terminal_read(
    webview: Webview,
    terminals: State<'_, WorkspaceTerminals>,
    id: String,
    cursor: String,
) -> Result<TerminalRead> {
    let owner = workspace_owner(&webview)?;
    let after = cursor
        .parse::<u64>()
        .map_err(|_| error("invalid_params", "终端输出位置无效。"))?;
    terminals.get(&owner, &id)?.state.read(after).await
}

#[tauri::command]
pub fn workspace_terminal_write(
    webview: Webview,
    terminals: State<'_, WorkspaceTerminals>,
    id: String,
    data: String,
) -> Result<()> {
    let owner = workspace_owner(&webview)?;
    if data.len() > MAX_INPUT_BYTES {
        return Err(error("invalid_params", "终端输入过长。"));
    }
    let session = terminals.get(&owner, &id)?;
    session.active()?;
    #[cfg(unix)]
    session.worker.write(data.into_bytes())?;
    Ok(())
}

#[tauri::command]
pub fn workspace_terminal_resize(
    webview: Webview,
    terminals: State<'_, WorkspaceTerminals>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<()> {
    let owner = workspace_owner(&webview)?;
    let size = checked_size(cols, rows)?;
    let session = terminals.get(&owner, &id)?;
    session.active()?;
    #[cfg(unix)]
    session.worker.resize(size);
    Ok(())
}

#[tauri::command]
pub async fn workspace_terminal_close(
    webview: Webview,
    terminals: State<'_, WorkspaceTerminals>,
    id: String,
) -> Result<()> {
    let owner = workspace_owner(&webview)?;
    let removed = {
        let mut registry = lock(&terminals.0);
        if let Some(session) = registry.sessions.get(&id) {
            if session.owner != owner {
                return Err(closed());
            }
        }
        registry.sessions.remove(&id)
    };
    if let Some(session) = removed {
        session.stop();
        #[cfg(unix)]
        tokio::task::spawn_blocking(move || unix::wait_until_stopped(&[session]))
            .await
            .map_err(|_| error("terminal_close", "无法完成终端关闭。"))?;
    }
    Ok(())
}

#[cfg(unix)]
mod unix;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn buffered_output_bounds_and_chunks_preserve_byte_cursor() {
        let mut output = Output::default();
        output.push(&vec![b'a'; MAX_RETAINED_OUTPUT]);
        output.push("中文".as_bytes());
        assert_eq!(output.bytes.len(), MAX_RETAINED_OUTPUT);
        let current = output.read(0).unwrap();
        assert!(current.truncated);
        assert_eq!(current.bytes.len(), MAX_READ_BYTES);
        assert_eq!(current.cursor, (MAX_READ_BYTES + 6).to_string());
        let final_bytes = output.read(MAX_RETAINED_OUTPUT as u64).unwrap();
        assert_eq!(final_bytes.bytes, "中文".as_bytes());
        assert!(output.read((MAX_RETAINED_OUTPUT + 7) as u64).is_err());
    }
}
