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
    if window.label() != "main" {
        return Err(native_error("请在主面板中操作共享对话。"));
    }
    let daemon = service(&app).await?;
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
        if network.hints.relay_url.is_none() {
            // Share the actual default home relay too. On a cellular network,
            // saved LAN addresses and endpoint discovery alone may be unusable.
            network.hints.relay_url = server
                .endpoint()
                .addr()
                .relay_urls()
                .next()
                .map(ToString::to_string);
        }
        // When the relay URL was back-filled from the running server but the
        // stored settings had `enabled: false`, the access key is None. Carry
        // it from the stored settings so the invitation is complete.
        if network.hints.relay_url.is_some() && network.relay_access_key.is_none() {
            network.relay_access_key = settings.access_key.clone();
        }
        // Safety: if we have a private relay URL but still no access key,
        // the invitation would be unusable. Fall back to omitting the relay
        // entirely so the peer attempts direct connectivity or public relays.
        if network.hints.relay_url.is_some()
            && network.relay_access_key.is_none()
            && network
                .hints
                .relay_url
                .as_deref()
                .is_some_and(|u| u != bridge_network::DEFAULT_PRIVATE_RELAY || {
                    // If this IS the configured private relay but has no key,
                    // it's not usable via the invitation.
                    true
                })
        {
            // Keep the URL but log a warning — it may still be a public relay.
            log::warn!(
                "Pairing invitation includes relay {} without an access key",
                network.hints.relay_url.as_deref().unwrap_or("?")
            );
        }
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
    let invitation = state.invitation.lock().await;
    let session = invitation
        .as_ref()
        .ok_or_else(|| native_error("请先点击「配对新设备」生成邀请。"))?;

    let payload = &session.qr_payload;

    let client = reqwest::Client::new();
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
