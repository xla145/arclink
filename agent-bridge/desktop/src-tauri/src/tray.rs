use serde::Serialize;
use std::path::PathBuf;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder,
};

#[derive(Clone, Debug, Serialize)]
pub struct WorkspaceFocusPayload {
    pub device_id: Option<String>,
    pub project_id: Option<String>,
    pub thread_id: Option<String>,
}

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "打开面板", true, None::<&str>)?;
    let workspace = MenuItem::with_id(app, "workspace", "打开工作台", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "设置", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出 ArcLink", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&open, &workspace, &settings, &separator, &quit])?;
    TrayIconBuilder::with_id("agent-bridge-tray")
        .icon(tauri::image::Image::from_bytes(include_bytes!(
            "../icons/tray.png"
        ))?)
        .icon_as_template(true)
        .tooltip("ArcLink")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_panel(app, None),
            "workspace" => {
                if let Err(err) = open_workspace_window(app, None, None, None) {
                    log::warn!("Open workspace failed: {err}");
                }
            }
            "settings" => {
                show_panel(app, None);
                let _ = app.emit("show-settings", ());
            }
            "quit" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = crate::runtime::request_shutdown(app, false).await {
                        log::warn!("Exit failed ({})", error.code);
                    }
                });
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                position,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(window) = app.get_webview_window("main") {
                    if window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false)
                    {
                        crate::voice_input::close_window("main");
                        let _ = window.hide();
                    } else {
                        show_panel(app, Some(position));
                    }
                }
            }
        })
        .build(app)?;
    Ok(())
}

pub fn show_panel(app: &AppHandle, anchor: Option<PhysicalPosition<f64>>) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    let monitor = anchor
        .and_then(|position| {
            window
                .monitor_from_point(position.x, position.y)
                .ok()
                .flatten()
        })
        .or_else(|| window.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten());
    if let Some(monitor) = monitor {
        let scale = monitor.scale_factor();
        let work = monitor.work_area();
        let width = (320.0 * scale).round().min(work.size.width as f64);
        let height = (480.0 * scale).round().min(work.size.height as f64);
        let point = anchor.unwrap_or(PhysicalPosition::new(
            work.position.x as f64 + work.size.width as f64 - width / 2.0,
            work.position.y as f64,
        ));
        let (x, y) = clamp_position(
            point.x - width / 2.0,
            point.y + 12.0 * scale,
            width,
            height,
            work.position.x as f64,
            work.position.y as f64,
            work.size.width as f64,
            work.size.height as f64,
        );
        let _ = window.set_size(PhysicalSize::new(width as u32, height as u32));
        let _ = window.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
    }
    let _ = window.show();
    let _ = window.set_focus();
}

fn encode_query_value(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

pub fn open_workspace_window(
    app: &AppHandle,
    device_id: Option<String>,
    project_id: Option<String>,
    thread_id: Option<String>,
) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);

    // Hide the always-on-top menubar popover so it never floats over the main window.
    if let Some(popover) = app.get_webview_window("main") {
        let _ = app.run_on_main_thread(|| crate::voice_input::close_window("main"));
        let _ = popover.hide();
    }

    let payload = WorkspaceFocusPayload {
        device_id: device_id.clone(),
        project_id: project_id.clone(),
        thread_id: thread_id.clone(),
    };

    if let Some(window) = app.get_webview_window("workspace") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let _ = window.emit("workspace-focus", payload);
        return Ok(());
    }

    let mut query = vec!["window=workspace".to_string()];
    if let Some(id) = device_id.as_deref().filter(|s| !s.is_empty()) {
        query.push(format!("deviceId={}", encode_query_value(id)));
    }
    if let Some(id) = project_id.as_deref().filter(|s| !s.is_empty()) {
        query.push(format!("projectId={}", encode_query_value(id)));
    }
    if let Some(id) = thread_id.as_deref().filter(|s| !s.is_empty()) {
        query.push(format!("threadId={}", encode_query_value(id)));
    }
    let url = WebviewUrl::App(PathBuf::from(format!("index.html?{}", query.join("&"))));

    let mut builder = WebviewWindowBuilder::new(app, "workspace", url)
        .title("ArcLink")
        .inner_size(1120.0, 720.0)
        .min_inner_size(840.0, 560.0)
        .disable_drag_drop_handler()
        .resizable(true)
        .decorations(true)
        .center();

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
    }

    let window = builder.build()?;
    let _ = window.show();
    let _ = window.set_focus();
    Ok(())
}

/// Spawn an additional independent standalone workspace window (multi-window support).
pub fn open_new_workspace_window(
    app: &AppHandle,
    device_id: Option<String>,
    project_id: Option<String>,
    thread_id: Option<String>,
) -> tauri::Result<()> {
    let mut query = vec!["window=workspace".to_string()];
    if let Some(id) = device_id.as_deref().filter(|s| !s.is_empty()) {
        query.push(format!("deviceId={}", encode_query_value(id)));
    }
    if let Some(id) = project_id.as_deref().filter(|s| !s.is_empty()) {
        query.push(format!("projectId={}", encode_query_value(id)));
    }
    if let Some(id) = thread_id.as_deref().filter(|s| !s.is_empty()) {
        query.push(format!("threadId={}", encode_query_value(id)));
    }
    let url = WebviewUrl::App(PathBuf::from(format!("index.html?{}", query.join("&"))));
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let label = format!("workspace-{stamp}");

    let mut builder = WebviewWindowBuilder::new(app, label, url)
        .title("ArcLink")
        .inner_size(1200.0, 760.0)
        .min_inner_size(840.0, 560.0)
        .disable_drag_drop_handler()
        .resizable(true)
        .decorations(true)
        .center();

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
    }

    let window = builder.build()?;
    let _ = window.show();
    let _ = window.set_focus();
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn clamp_position(
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    left: f64,
    top: f64,
    screen_width: f64,
    screen_height: f64,
) -> (f64, f64) {
    (
        x.clamp(left, (left + screen_width - width).max(left)),
        y.clamp(top, (top + screen_height - height).max(top)),
    )
}

#[cfg(test)]
mod tests {
    use super::clamp_position;
    #[test]
    fn panel_stays_on_negative_origin_and_scaled_displays() {
        assert_eq!(
            clamp_position(-2300., 2100., 640., 960., -1920., 40., 1920., 1080.),
            (-1920., 160.)
        );
        assert_eq!(
            clamp_position(1900., -20., 320., 480., 0., 24., 1920., 1080.),
            (1600., 24.)
        );
    }
}
