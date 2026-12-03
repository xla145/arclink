use serde::{Deserialize, Serialize};
use tauri::Webview;

#[derive(Deserialize, Serialize)]
pub struct VoiceStatus {
    phase: String,
    text: Option<String>,
    error: Option<String>,
}

#[cfg(target_os = "macos")]
mod native {
    use super::VoiceStatus;
    use std::ffi::{CStr, CString, c_char};
    use tauri::{Manager, Webview};

    unsafe extern "C" {
        fn arc_voice_start(window: *const c_char, token: *const c_char) -> *mut c_char;
        fn arc_voice_status(window: *const c_char, token: *const c_char) -> *mut c_char;
        fn arc_voice_stop(window: *const c_char, token: *const c_char);
        fn arc_voice_cancel(window: *const c_char, token: *const c_char);
        fn arc_voice_close_window(window: *const c_char);
        fn arc_voice_close_all();
    }

    #[derive(Clone, Copy)]
    pub enum Request {
        Start,
        Status,
        Stop,
        Cancel,
    }

    pub async fn request(
        webview: Webview,
        token: String,
        operation: Request,
    ) -> Result<VoiceStatus, String> {
        let window = webview.window();
        let label = window.label();
        let app_window = label == "main"
            || label == "workspace"
            || label.strip_prefix("workspace-").is_some_and(|suffix| {
                !suffix.is_empty() && suffix.bytes().all(|byte| byte.is_ascii_digit())
            });
        if webview.label() != label || !app_window {
            return Err("此窗口无法访问语音输入。".into());
        }
        let label = CString::new(label).map_err(|_| "窗口标识无效。")?;
        let token = uuid::Uuid::parse_str(&token).map_err(|_| "录音标识无效。")?;
        let token = CString::new(token.to_string()).expect("UUID contains no null bytes");
        let (send, receive) = tokio::sync::oneshot::channel();
        let owner = window.clone();
        window
            .run_on_main_thread(move || {
                if matches!(operation, Request::Start) {
                    // The window may have closed or shutdown may have started
                    // while the request was waiting for the AppKit queue.
                    if owner
                        .state::<crate::AppState>()
                        .stopping
                        .load(std::sync::atomic::Ordering::SeqCst)
                    {
                        let _ = send.send(Err("应用正在退出或安装更新。".into()));
                        return;
                    }
                    if !owner.is_visible().unwrap_or(false) || owner.is_minimized().unwrap_or(true)
                    {
                        let _ = send.send(Err("打开对话窗口后再使用语音输入。".into()));
                        return;
                    }
                }
                // All C functions below run on AppKit's main thread. The status
                // functions return owned malloc strings, freed after decoding.
                let output = unsafe {
                    match operation {
                        Request::Start => arc_voice_start(label.as_ptr(), token.as_ptr()),
                        Request::Status => arc_voice_status(label.as_ptr(), token.as_ptr()),
                        Request::Stop => {
                            arc_voice_stop(label.as_ptr(), token.as_ptr());
                            arc_voice_status(label.as_ptr(), token.as_ptr())
                        }
                        Request::Cancel => {
                            arc_voice_cancel(label.as_ptr(), token.as_ptr());
                            arc_voice_status(label.as_ptr(), token.as_ptr())
                        }
                    }
                };
                let result = if output.is_null() {
                    Err("读取语音状态失败。".into())
                } else {
                    let parsed =
                        unsafe { serde_json::from_slice(CStr::from_ptr(output).to_bytes()) };
                    unsafe { libc::free(output.cast()) };
                    parsed.map_err(|_| "读取语音状态失败。".to_string())
                };
                let _ = send.send(result);
            })
            .map_err(|_| "无法访问语音输入。")?;
        receive.await.map_err(|_| "无法访问语音输入。")?
    }

    pub fn close_window(label: &str) {
        if let Ok(label) = CString::new(label) {
            // Called by the native window-event handler on the main thread.
            unsafe { arc_voice_close_window(label.as_ptr()) };
        }
    }

    pub fn close_all() {
        // Called from the native event loop.
        unsafe { arc_voice_close_all() };
    }
}

#[cfg(target_os = "macos")]
pub use native::{close_all, close_window};

#[cfg(not(target_os = "macos"))]
pub fn close_window(_: &str) {}

#[cfg(not(target_os = "macos"))]
pub fn close_all() {}

#[tauri::command]
pub async fn voice_input(
    webview: Webview,
    token: String,
    action: String,
) -> Result<VoiceStatus, String> {
    #[cfg(target_os = "macos")]
    {
        let operation = match action.as_str() {
            "start" => native::Request::Start,
            "status" => native::Request::Status,
            "stop" => native::Request::Stop,
            "cancel" => native::Request::Cancel,
            _ => return Err("未知的语音输入操作。".into()),
        };
        native::request(webview, token, operation).await
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = (webview, token, action);
        Err("当前系统不支持本机语音输入。".into())
    }
}
