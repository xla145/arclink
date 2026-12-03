use crate::runtime::{self, native_error, service, AppState};
use agentd::{
    types::{AppSettings, PairSession, Snapshot},
    Result,
};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_autostart::ManagerExt;

#[tauri::command]
pub async fn get_snapshot(app: AppHandle) -> Result<Snapshot> {
    service(&app).await?.snapshot().await
}
/// Trusted desktop entrypoint. Remote callers cannot select the local principal.
#[tauri::command]
pub async fn managed_call(
    app: AppHandle,
    window: WebviewWindow,
    operation: String,
    request: Value,
) -> Result<Value> {
    let label = window.label();
    if !(label == "main" || label == "workspace" || label.starts_with("workspace-")) {
        return Err(native_error("请在主面板或工作台中操作本机对话。"));
    }
    if operation == "directories.list" {
        let path = request
            .get("path")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let home = app
            .path()
            .home_dir()
            .map_err(|_| native_error("无法定位本机个人目录。"))?;
        let listing = tokio::task::spawn_blocking(move || {
            agentd::directories::list_directory(path.as_deref(), &home)
        })
        .await
        .map_err(|_| native_error("读取本机目录失败。"))?
        .map_err(|err| match err {
            agentd::directories::DirectoryError::Forbidden => agentd::BridgeError::new(
                "forbidden",
                "仅支持浏览本机个人目录（~）内的文件夹。",
            ),
            agentd::directories::DirectoryError::Unavailable => {
                agentd::BridgeError::new("not_found", "该目录不存在或没有访问权限。")
            }
        })?;
        return serde_json::to_value(listing)
            .map_err(|_| native_error("序列化目录列表失败。"));
    }
    if operation == "directories.create" {
        let parent = request
            .get("parent")
            .and_then(Value::as_str)
            .ok_or_else(|| native_error("缺少父目录路径。"))?
            .to_owned();
        let name = request
            .get("name")
            .and_then(Value::as_str)
            .ok_or_else(|| native_error("缺少文件夹名称。"))?
            .to_owned();
        let home = app
            .path()
            .home_dir()
            .map_err(|_| native_error("无法定位本机个人目录。"))?;
        let listing = tokio::task::spawn_blocking(move || {
            agentd::directories::create_directory(&parent, &name, &home)
        })
        .await
        .map_err(|_| native_error("创建本机目录失败。"))?
        .map_err(|err| match err {
            agentd::directories::DirectoryError::Forbidden => {
                agentd::BridgeError::new("forbidden", "文件夹名称或位置不允许。")
            }
            agentd::directories::DirectoryError::Unavailable => agentd::BridgeError::new(
                "directory_unavailable",
                "无法创建文件夹：名称可能已存在，或没有写入权限。",
            ),
        })?;
        return serde_json::to_value(listing)
            .map_err(|_| native_error("序列化目录列表失败。"));
    }
    if operation == "git.branches" {
        let path = request
            .get("path")
            .and_then(Value::as_str)
            .ok_or_else(|| native_error("缺少仓库路径。"))?
            .to_owned();
        let home = app
            .path()
            .home_dir()
            .map_err(|_| native_error("无法定位本机个人目录。"))?;
        let info = tokio::task::spawn_blocking(move || {
            agentd::git_workspace::list_git_branches(&path, &home)
        })
        .await
        .map_err(|_| native_error("读取 Git 分支失败。"))?
        .map_err(|err| match err {
            agentd::git_workspace::GitWorkspaceError::Forbidden => {
                agentd::BridgeError::new("forbidden", "仅支持检查本机个人目录（~）内的仓库。")
            }
            agentd::git_workspace::GitWorkspaceError::Unavailable(msg) => {
                agentd::BridgeError::new("not_found", &msg)
            }
            agentd::git_workspace::GitWorkspaceError::GitFailed(msg) => {
                agentd::BridgeError::new("git_error", &msg)
            }
        })?;
        return serde_json::to_value(info).map_err(|_| native_error("序列化 Git 信息失败。"));
    }
    if operation == "git.status" {
        let path = request
            .get("path")
            .and_then(Value::as_str)
            .ok_or_else(|| native_error("缺少仓库路径。"))?
            .to_owned();
        let home = app
            .path()
            .home_dir()
            .map_err(|_| native_error("无法定位本机个人目录。"))?;
        let info = tokio::task::spawn_blocking(move || {
            agentd::git_workspace::git_status(&path, &home)
        })
        .await
        .map_err(|_| native_error("读取 Git 状态失败。"))?
        .map_err(map_git_error)?;
        return serde_json::to_value(info).map_err(|_| native_error("序列化 Git 状态失败。"));
    }
    if operation == "git.diff" {
        let path = request
            .get("path")
            .and_then(Value::as_str)
            .ok_or_else(|| native_error("缺少仓库路径。"))?
            .to_owned();
        let file = request
            .get("file")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let home = app
            .path()
            .home_dir()
            .map_err(|_| native_error("无法定位本机个人目录。"))?;
        let out = tokio::task::spawn_blocking(move || {
            agentd::git_workspace::git_diff(&path, file.as_deref(), &home)
        })
        .await
        .map_err(|_| native_error("读取 Git Diff 失败。"))?
        .map_err(map_git_error)?;
        return serde_json::to_value(out).map_err(|_| native_error("序列化 Git Diff 失败。"));
    }
    if operation == "git.checkout" {
        let path = request
            .get("path")
            .and_then(Value::as_str)
            .ok_or_else(|| native_error("缺少仓库路径。"))?
            .to_owned();
        let branch = request
            .get("branch")
            .and_then(Value::as_str)
            .ok_or_else(|| native_error("缺少分支名称。"))?
            .to_owned();
        let home = app
            .path()
            .home_dir()
            .map_err(|_| native_error("无法定位本机个人目录。"))?;
        let info = tokio::task::spawn_blocking(move || {
            agentd::git_workspace::git_checkout(&path, &branch, &home)
        })
        .await
        .map_err(|_| native_error("切换 Git 分支失败。"))?
        .map_err(map_git_error)?;
        return serde_json::to_value(info).map_err(|_| native_error("序列化 Git 信息失败。"));
    }
    if operation == "git.commit" {
        let path = request
            .get("path")
            .and_then(Value::as_str)
            .ok_or_else(|| native_error("缺少仓库路径。"))?
            .to_owned();
        let message = request
            .get("message")
            .and_then(Value::as_str)
            .ok_or_else(|| native_error("缺少提交说明。"))?
            .to_owned();
        let push = request
            .get("push")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let home = app
            .path()
            .home_dir()
            .map_err(|_| native_error("无法定位本机个人目录。"))?;
        let res = tokio::task::spawn_blocking(move || {
            agentd::git_workspace::git_commit(&path, &message, push, &home)
        })
        .await
        .map_err(|_| native_error("执行 Git 提交失败。"))?
        .map_err(map_git_error)?;
        return serde_json::to_value(res).map_err(|_| native_error("序列化提交结果失败。"));
    }
    if operation == "git.discard" {
        let path = request
            .get("path")
            .and_then(Value::as_str)
            .ok_or_else(|| native_error("缺少仓库路径。"))?
            .to_owned();
        let file = request
            .get("file")
            .and_then(Value::as_str)
            .ok_or_else(|| native_error("缺少文件路径。"))?
            .to_owned();
        let home = app
            .path()
            .home_dir()
            .map_err(|_| native_error("无法定位本机个人目录。"))?;
        tokio::task::spawn_blocking(move || {
            agentd::git_workspace::git_discard_file(&path, &file, &home)
        })
        .await
        .map_err(|_| native_error("还原文件失败。"))?
        .map_err(map_git_error)?;
        return Ok(Value::Null);
    }
    if operation == "git.worktree" {
        let path = request
            .get("path")
            .and_then(Value::as_str)
            .ok_or_else(|| native_error("缺少仓库路径。"))?
            .to_owned();
        let branch = request
            .get("branch")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let home = app
            .path()
            .home_dir()
            .map_err(|_| native_error("无法定位本机个人目录。"))?;
        let prepared = tokio::task::spawn_blocking(move || {
            agentd::git_workspace::prepare_git_workspace(&path, "worktree", branch.as_deref(), &home)
        })
        .await
        .map_err(|_| native_error("创建 Worktree 失败。"))?
        .map_err(map_git_error)?;
        return serde_json::to_value(prepared)
            .map_err(|_| native_error("序列化 Worktree 信息失败。"));
    }
    if operation == "shell.open_url" {
        let url = request
            .get("url")
            .and_then(Value::as_str)
            .ok_or_else(|| native_error("缺少链接地址。"))?
            .trim()
            .to_owned();
        if !(url.starts_with("http://") || url.starts_with("https://")) {
            return Err(native_error("仅支持打开 http:// 或 https:// 链接。"));
        }
        tokio::task::spawn_blocking(move || {
            let status = std::process::Command::new("open")
                .arg(&url)
                .status()
                .map_err(|e| native_error(&format!("无法打开浏览器：{e}")))?;
            if !status.success() {
                return Err(native_error("系统未能打开链接。"));
            }
            Ok::<_, agentd::BridgeError>(())
        })
        .await
        .map_err(|_| native_error("打开外部链接失败。"))??;
        return Ok(Value::Null);
    }
    if operation == "files.list" {
        let path = request
            .get("path")
            .and_then(Value::as_str)
            .ok_or_else(|| native_error("缺少项目路径。"))?
            .to_owned();
        let query = request
            .get("query")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let limit = request
            .get("limit")
            .and_then(Value::as_u64)
            .unwrap_or(200) as usize;
        let home = app
            .path()
            .home_dir()
            .map_err(|_| native_error("无法定位本机个人目录。"))?;
        let files = tokio::task::spawn_blocking(move || {
            agentd::git_workspace::list_workspace_files(&path, query.as_deref(), limit, &home)
        })
        .await
        .map_err(|_| native_error("读取文件列表失败。"))?
        .map_err(map_git_error)?;
        return serde_json::to_value(files).map_err(|_| native_error("序列化文件列表失败。"));
    }
    if operation == "files.read" {
        let path = request
            .get("path")
            .and_then(Value::as_str)
            .ok_or_else(|| native_error("缺少项目路径。"))?
            .to_owned();
        let rel_path = request
            .get("file")
            .and_then(Value::as_str)
            .ok_or_else(|| native_error("缺少文件路径。"))?
            .to_owned();
        let home = app
            .path()
            .home_dir()
            .map_err(|_| native_error("无法定位本机个人目录。"))?;
        let content = tokio::task::spawn_blocking(move || {
            agentd::git_workspace::read_workspace_file(&path, &rel_path, &home)
        })
        .await
        .map_err(|_| native_error("读取文件内容失败。"))?
        .map_err(map_git_error)?;
        return serde_json::to_value(content).map_err(|_| native_error("序列化文件内容失败。"));
    }
    if operation == "shell.open_in_editor" {
        let path = request
            .get("path")
            .and_then(Value::as_str)
            .ok_or_else(|| native_error("缺少目录路径。"))?
            .to_owned();
        let editor = request
            .get("editor")
            .and_then(Value::as_str)
            .unwrap_or("cursor")
            .to_owned();
        let home = app
            .path()
            .home_dir()
            .map_err(|_| native_error("无法定位本机个人目录。"))?;
        tokio::task::spawn_blocking(move || open_path_in_editor(&path, &editor, &home))
            .await
            .map_err(|_| native_error("打开外部应用失败。"))??;
        return Ok(Value::Null);
    }
    let daemon = service(&app).await?;
    if operation == "agents.models" {
        let agent_id = request
            .get("agent_id")
            .and_then(Value::as_str)
            .ok_or_else(|| native_error("缺少 Agent ID。"))?;
        let models = daemon.list_agent_models(agent_id).await;
        return serde_json::to_value(models).map_err(|_| native_error("序列化模型列表失败。"));
    }
    if operation == "projects.share" {
        let project = request
            .get("project_id")
            .and_then(Value::as_str)
            .ok_or_else(|| native_error("缺少项目。"))?;
        let device = request
            .get("device_id")
            .and_then(Value::as_str)
            .ok_or_else(|| native_error("缺少设备。"))?;
        daemon.grant_managed_project(project, device).await?;
        return Ok(Value::Null);
    }
    daemon.local_thread_command(&operation, request).await
}
#[tauri::command]
pub async fn refresh_agents(app: AppHandle) -> Result<()> {
    service(&app).await?.list_agents(true).await?;
    Ok(())
}

#[tauri::command]
pub async fn start_pairing(app: AppHandle, window: WebviewWindow) -> Result<PairSession> {
    if window.label() != "main" {
        return Err(native_error("请在主面板中生成配对邀请。"));
    }
    let state = app.state::<AppState>();
    let _lifecycle = state.lifecycle.lock().await;
    let mut invitation = state.invitation.lock().await;
    let daemon = service(&app).await?;
    // Retry/StrictMode calls share an active invitation without creating a second session.
    let pairing = daemon.pairing_state().await;
    if let Some(session) = invitation.as_ref() {
        if pairing.session_id.as_deref() == Some(session.session_id.as_str())
            && matches!(pairing.state.as_str(), "waiting" | "pending")
        {
            return Ok(session.clone());
        }
    }
    *invitation = None;
    let mut session = daemon.start_pairing().await?;
    if let Ok(urls) = daemon.open_pair_http().await {
        if let Ok(mut payload) = serde_json::from_str::<serde_json::Value>(&session.qr_payload) {
            payload["pair_urls"] = serde_json::json!(urls);
            if let Ok(text) = serde_json::to_string(&payload) {
                session.qr_payload = text;
            }
        }
    }
    let credential_app = app.clone();
    let settings =
        tokio::task::spawn_blocking(move || crate::network_settings::load(&credential_app))
            .await
            .map_err(|_| native_error("无法读取中继配置。"))??;
    let mut network = settings.network()?;
    if let Some(server) = state.network.lock().await.as_ref() {
        network = settings.invitation_network(
            server
                .endpoint()
                .addr()
                .relay_urls()
                .next()
                .map(ToString::to_string),
        )?;
        network.hints.direct_addresses = server
            .endpoint()
            .addr()
            .ip_addrs()
            .take(8)
            .map(ToString::to_string)
            .collect();
    }
    let mut payload: Value = serde_json::from_str(&session.qr_payload)
        .map_err(|_| native_error("无法生成配对邀请。"))?;
    payload["network"] = network
        .validate()
        .map_err(|_| native_error("网络地址不可用。"))?
        .invitation_value();
    session.qr_payload =
        serde_json::to_string(&payload).map_err(|_| native_error("无法生成配对邀请。"))?;
    *invitation = Some(session.clone());
    Ok(session)
}
#[tauri::command]
pub async fn cancel_pairing(app: AppHandle, session_id: Option<String>) -> Result<()> {
    let state = app.state::<AppState>();
    let mut invitation = state.invitation.lock().await;
    let target = session_id.or_else(|| {
        invitation
            .as_ref()
            .map(|session| session.session_id.clone())
    });
    if let Some(target) = target {
        // Keep the transient cache intact on failure so explicit cancellation can be retried.
        service(&app).await?.cancel_pairing(&target).await?;
        if invitation
            .as_ref()
            .is_some_and(|session| session.session_id == target)
        {
            *invitation = None;
        }
    }
    Ok(())
}
#[tauri::command]
pub async fn approve_pairing(
    app: AppHandle,
    request_id: String,
    permissions: Vec<String>,
) -> Result<()> {
    service(&app)
        .await?
        .approve_pairing(&request_id, permissions)
        .await?;
    Ok(())
}
#[tauri::command]
pub async fn reject_pairing(app: AppHandle, request_id: String) -> Result<()> {
    service(&app).await?.reject_pairing(&request_id).await
}
#[tauri::command]
pub async fn revoke_device(app: AppHandle, device_id: String) -> Result<()> {
    service(&app).await?.revoke_device(&device_id).await
}
#[tauri::command]
pub async fn update_settings(app: AppHandle, settings: AppSettings) -> Result<()> {
    service(&app).await?.update_settings(settings)
}

#[derive(Serialize)]
pub struct AutostartStatus {
    enabled: bool,
}
#[tauri::command]
pub fn get_autostart(app: AppHandle) -> Result<AutostartStatus> {
    app.autolaunch()
        .is_enabled()
        .map(|enabled| AutostartStatus { enabled })
        .map_err(|_| native_error("无法读取系统登录启动状态。"))
}
#[tauri::command]
pub fn set_autostart(app: AppHandle, enabled: bool) -> Result<AutostartStatus> {
    let manager = app.autolaunch();
    if enabled {
        manager.enable()
    } else {
        manager.disable()
    }
    .map_err(|_| native_error("无法修改登录启动，请检查系统设置或查看日志。"))?;
    get_autostart(app)
}
#[tauri::command]
pub async fn open_logs(app: AppHandle) -> Result<()> {
    let path = app
        .path()
        .app_log_dir()
        .map_err(|_| native_error("无法定位日志目录。"))?;
    tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(&path).map_err(|_| native_error("无法创建日志目录。"))?;
        #[cfg(target_os = "macos")]
        let result = std::process::Command::new("/usr/bin/open")
            .arg(&path)
            .status();
        #[cfg(target_os = "windows")]
        let result = std::process::Command::new("explorer.exe")
            .arg(&path)
            .status();
        #[cfg(target_os = "linux")]
        let result = std::process::Command::new("xdg-open").arg(&path).status();
        result
            .map_err(|_| native_error("无法打开日志目录。"))?
            .success()
            .then_some(())
            .ok_or_else(|| native_error("系统未能打开日志目录。"))
    })
    .await
    .map_err(|_| native_error("打开日志目录失败。"))?
}
#[tauri::command]
pub async fn retry_daemon(app: AppHandle) -> Result<()> {
    runtime::initialize(app).await;
    Ok(())
}
#[tauri::command]
pub fn hide_panel(app: AppHandle) -> Result<()> {
    if let Some(window) = app.get_webview_window("main") {
        window.hide().map_err(|_| native_error("无法隐藏面板。"))?;
        let _ = app.run_on_main_thread(|| crate::voice_input::close_window("main"));
    }
    Ok(())
}
#[tauri::command]
pub fn open_workspace(
    app: AppHandle,
    device_id: Option<String>,
    project_id: Option<String>,
    thread_id: Option<String>,
) -> Result<()> {
    crate::tray::open_workspace_window(&app, device_id, project_id, thread_id)
        .map_err(|_| native_error("无法打开工作台主窗口。"))
}
#[tauri::command]
pub fn open_new_workspace(
    app: AppHandle,
    device_id: Option<String>,
    project_id: Option<String>,
    thread_id: Option<String>,
) -> Result<()> {
    crate::tray::open_new_workspace_window(&app, device_id, project_id, thread_id)
        .map_err(|_| native_error("无法创建新的工作台窗口。"))
}
#[tauri::command]
pub async fn request_exit(app: AppHandle, confirmed: bool) -> Result<()> {
    runtime::request_shutdown(app, confirmed).await
}

#[tauri::command]
pub async fn get_network_settings(
    app: AppHandle,
) -> Result<crate::network_settings::NetworkSettings> {
    tokio::task::spawn_blocking(move || {
        crate::network_settings::load(&app).map(|settings| settings.descriptor())
    })
    .await
    .map_err(|_| native_error("无法读取中继配置。"))?
}
#[tauri::command]
pub async fn update_network_settings(
    app: AppHandle,
    settings: crate::network_settings::NetworkUpdate,
) -> Result<crate::network_settings::NetworkSettings> {
    let state = app.state::<AppState>();
    let _lifecycle = state.lifecycle.lock().await;
    service(&app).await?;
    let mut server = state.network.lock().await;
    let server_ref = server
        .as_mut()
        .ok_or_else(|| native_error("网络服务尚未就绪，请重试。"))?;
    let credential_app = app.clone();
    let next = tokio::task::spawn_blocking(move || {
        let previous = crate::network_settings::load(&credential_app)?;
        let next = previous.updated(settings)?;
        crate::network_settings::save(&credential_app, &next)?;
        Ok::<_, agentd::BridgeError>(next)
    })
    .await
    .map_err(|_| native_error("无法保存中继配置。"))??;
    // iroh relay registration is infallible, with no endpoint/Agent restart.
    let applied_network = next.network()?;
    server_ref.apply_network(&applied_network).await;
    drop(server);
    crate::controller::on_local_network_updated(&app, &applied_network).await;
    *state.invitation.lock().await = None;
    let _ = app.emit("bridge-changed", ());
    Ok(next.descriptor())
}

// ---------------------------------------------------------------------------
// Short-code pairing: publish the current invitation to the pair relay
// ---------------------------------------------------------------------------

const PAIR_RELAY_URL: &str = "https://arclink.classktv.com/pair-relay";

#[derive(Serialize)]
pub struct PairCode {
    pub code: String,
    pub expires_in: u64,
}

/// Upload the current pairing invitation to the relay and return a short code.
/// The invitation must already be active (call `start_pairing` first).
#[tauri::command]
pub async fn publish_pair_code(app: AppHandle) -> Result<PairCode> {
    let state = app.state::<AppState>();
    let payload = {
        let invitation = state.invitation.lock().await;
        invitation
            .as_ref()
            .ok_or_else(|| native_error("请先点击「配对新设备」生成邀请。"))?
            .qr_payload
            .clone()
    };
    // Cancellation must not wait for the network request while holding the invitation lock.
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|_| native_error("无法创建配对中转连接。"))?;
    let response = client
        .post(format!("{PAIR_RELAY_URL}/codes"))
        .header("Content-Type", "application/json")
        .body(payload.clone())
        .send()
        .await
        .map_err(|e| native_error(&format!("无法连接配对中转服务：{e}")))?;

    if !response.status().is_success() {
        return Err(native_error(&format!(
            "配对中转服务返回错误：{}",
            response.status()
        )));
    }

    let body: serde_json::Value = response
        .json()
        .await
        .map_err(|e| native_error(&format!("无法解析中转服务响应：{e}")))?;

    let code = body["code"]
        .as_str()
        .ok_or_else(|| native_error("中转服务未返回配对码。"))?
        .to_string();
    let expires_in = body["expires_in"].as_u64().unwrap_or(120);

    Ok(PairCode { code, expires_in })
}

fn map_git_error(err: agentd::git_workspace::GitWorkspaceError) -> agentd::BridgeError {
    match err {
        agentd::git_workspace::GitWorkspaceError::Forbidden => {
            agentd::BridgeError::new("forbidden", "仅支持访问本机个人目录（~）内的项目。")
        }
        agentd::git_workspace::GitWorkspaceError::Unavailable(msg) => {
            agentd::BridgeError::new("not_found", &msg)
        }
        agentd::git_workspace::GitWorkspaceError::GitFailed(msg) => {
            agentd::BridgeError::new("git_error", &msg)
        }
    }
}

fn resolve_home_dir(raw: &str, home: &std::path::Path) -> Result<std::path::PathBuf> {
    let canonical_home = home
        .canonicalize()
        .map_err(|_| native_error("无法定位本机个人目录。"))?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(native_error("路径不能为空。"));
    }
    let candidate = if trimmed == "~" {
        canonical_home.clone()
    } else if let Some(rest) = trimmed.strip_prefix("~/") {
        canonical_home.join(rest)
    } else {
        std::path::PathBuf::from(trimmed)
    };
    let dir = candidate
        .canonicalize()
        .map_err(|_| native_error("目录不存在或无权限访问。"))?;
    if !dir.starts_with(&canonical_home) || !dir.is_dir() {
        return Err(agentd::BridgeError::new(
            "forbidden",
            "仅支持操作本机个人目录（~）内的文件夹。",
        ));
    }
    Ok(dir)
}

fn open_path_in_editor(path: &str, editor: &str, home: &std::path::Path) -> Result<()> {
    let dir = resolve_home_dir(path, home)?;
    let mut cmd = std::process::Command::new("open");
    match editor {
        "finder" => {
            cmd.arg(&dir);
        }
        "cursor" => {
            cmd.args(["-a", "Cursor"]).arg(&dir);
        }
        "vscode" => {
            cmd.args(["-a", "Visual Studio Code"]).arg(&dir);
        }
        "terminal" => {
            cmd.args(["-a", "Terminal"]).arg(&dir);
        }
        "iterm" => {
            cmd.args(["-a", "iTerm"]).arg(&dir);
        }
        other => {
            return Err(native_error(&format!("不支持的外部应用：{other}")));
        }
    }
    let status = cmd
        .status()
        .map_err(|e| native_error(&format!("启动外部应用失败：{e}")))?;
    if !status.success() {
        return Err(native_error("未能打开指定应用，请确认已安装。"));
    }
    Ok(())
}
