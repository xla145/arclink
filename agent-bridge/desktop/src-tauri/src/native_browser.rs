//! Separate native web content. This WKWebView is never registered with Tauri
//! or given a script message handler, application protocol, or app data store.

use serde::{Deserialize, Serialize};
use tauri::{Url, WebviewWindow};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BrowserBounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum BrowserHistory {
    Back,
    Forward,
    Reload,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BrowserStatus {
    url: Option<String>,
    title: Option<String>,
    loading: bool,
    can_go_back: bool,
    can_go_forward: bool,
    error: Option<String>,
}

fn validate_caller(window: &WebviewWindow) -> Result<(), String> {
    let label = window.label();
    if label == "workspace"
        || label
            .strip_prefix("workspace-")
            .is_some_and(|suffix| !suffix.is_empty() && suffix.bytes().all(|c| c.is_ascii_digit()))
    {
        Ok(())
    } else {
        Err("仅工作区可以打开内置浏览器。".into())
    }
}

fn validate_tab(tab_id: &str) -> Result<(), String> {
    uuid::Uuid::parse_str(tab_id)
        .map(|_| ())
        .map_err(|_| "无效的浏览器标签。".into())
}

fn parse_url(value: &str) -> Result<Url, String> {
    let url = Url::parse(value).map_err(|_| "请输入有效的 HTTP 或 HTTPS 地址。".to_string())?;
    let host = url.host_str().unwrap_or_default().trim_end_matches('.');
    if !matches!(url.scheme(), "http" | "https")
        || host.is_empty()
        || matches!(
            host,
            "tauri.localhost" | "ipc.localhost" | "asset.localhost"
        )
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("浏览器只允许不含登录凭据的 HTTP 或 HTTPS 网页。".into());
    }
    Ok(url)
}

impl BrowserBounds {
    fn validate(self) -> Result<Self, String> {
        if [self.x, self.y, self.width, self.height]
            .into_iter()
            .all(|value| value.is_finite() && (0.0..=32768.0).contains(&value))
            && self.width > 0.0
            && self.height > 0.0
        {
            Ok(self)
        } else {
            Err("浏览器显示区域无效。".into())
        }
    }
}

#[tauri::command]
pub(crate) async fn browser_navigate(
    window: WebviewWindow,
    tab_id: String,
    url: String,
) -> Result<(), String> {
    validate_caller(&window)?;
    validate_tab(&tab_id)?;
    let url = parse_url(&url)?;
    platform::run(window, move |window| {
        platform::navigate(window, &tab_id, url)
    })
    .await
}

#[tauri::command]
pub(crate) async fn browser_history(
    window: WebviewWindow,
    tab_id: String,
    action: BrowserHistory,
) -> Result<(), String> {
    validate_caller(&window)?;
    validate_tab(&tab_id)?;
    platform::run(window, move |window| {
        platform::history(window, &tab_id, action)
    })
    .await
}

#[tauri::command]
pub(crate) async fn browser_set_viewport(
    window: WebviewWindow,
    tab_id: Option<String>,
    bounds: Option<BrowserBounds>,
    zoom: f64,
) -> Result<(), String> {
    validate_caller(&window)?;
    if let Some(tab_id) = &tab_id {
        validate_tab(tab_id)?;
    }
    let bounds = bounds.map(BrowserBounds::validate).transpose()?;
    if !zoom.is_finite() || !(0.1..=2.0).contains(&zoom) {
        return Err("浏览器缩放比例无效。".into());
    }
    platform::run(window, move |window| {
        platform::set_viewport(window, tab_id.as_deref(), bounds, zoom)
    })
    .await
}

#[tauri::command]
pub(crate) async fn browser_close_tab(window: WebviewWindow, tab_id: String) -> Result<(), String> {
    validate_caller(&window)?;
    validate_tab(&tab_id)?;
    platform::run(window, move |window| platform::close_tab(window, &tab_id)).await
}

#[tauri::command]
pub(crate) async fn browser_status(
    window: WebviewWindow,
    tab_id: String,
) -> Result<BrowserStatus, String> {
    validate_caller(&window)?;
    validate_tab(&tab_id)?;
    platform::run(window, move |window| platform::status(window, &tab_id)).await
}

pub(crate) fn close_workspace_browser(label: &str) {
    platform::close_workspace(label);
}

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use objc2::{
        DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
        rc::Retained,
        runtime::{NSObject, NSObjectProtocol, ProtocolObject},
    };
    use objc2_app_kit::NSView;
    use objc2_foundation::{
        NSError, NSHTTPURLResponse, NSPoint, NSRect, NSSize, NSString, NSURL, NSURLRequest,
    };
    use objc2_web_kit::{
        WKFrameInfo, WKMediaCaptureType, WKNavigation, WKNavigationAction,
        WKNavigationActionPolicy, WKNavigationDelegate, WKNavigationResponse,
        WKNavigationResponsePolicy, WKPermissionDecision, WKSecurityOrigin, WKUIDelegate,
        WKWebView, WKWebViewConfiguration, WKWebsiteDataStore,
    };
    use std::{cell::RefCell, collections::HashMap};

    const MAX_TABS: usize = 20;

    thread_local! {
        static WORKSPACES: RefCell<HashMap<String, WorkspaceBrowser>> = RefCell::default();
    }

    #[derive(Default)]
    struct NavigationState {
        requested_url: Option<String>,
        error: Option<String>,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[ivars = RefCell<NavigationState>]
        struct BrowserNavigationDelegate;

        unsafe impl NSObjectProtocol for BrowserNavigationDelegate {}

        unsafe impl WKUIDelegate for BrowserNavigationDelegate {
            #[unsafe(method(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:))]
            fn deny_capture(
                &self,
                _view: &WKWebView,
                _origin: &WKSecurityOrigin,
                _frame: &WKFrameInfo,
                _capture_type: WKMediaCaptureType,
                handler: &block2::Block<dyn Fn(WKPermissionDecision)>,
            ) {
                handler.call((WKPermissionDecision::Deny,));
            }
        }

        unsafe impl WKNavigationDelegate for BrowserNavigationDelegate {
            #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
            fn decide_action(
                &self,
                _view: &WKWebView,
                action: &WKNavigationAction,
                handler: &block2::Block<dyn Fn(WKNavigationActionPolicy)>,
            ) {
                let Some(frame) = (unsafe { action.targetFrame() }) else {
                    handler.call((WKNavigationActionPolicy::Cancel,));
                    return;
                };
                let main = unsafe { frame.isMainFrame() };
                let url = url_string(unsafe { action.request() }.URL().as_deref());
                let download = unsafe { action.shouldPerformDownload() };
                let valid = !download && url.as_deref().is_some_and(|url| {
                    parse_url(url).is_ok()
                        || (!main && matches!(url, "about:blank" | "about:srcdoc"))
                });
                if main {
                    let mut state = self.ivars().borrow_mut();
                    if valid {
                        state.requested_url = url;
                        state.error = None;
                    } else if download {
                        state.error = Some("请在外部浏览器中下载文件。".into());
                    } else {
                        state.error = Some("此链接使用内置浏览器不支持的协议。".into());
                    }
                }
                handler.call((if valid {
                    WKNavigationActionPolicy::Allow
                } else {
                    WKNavigationActionPolicy::Cancel
                },));
            }

            #[unsafe(method(webView:decidePolicyForNavigationResponse:decisionHandler:))]
            fn decide_response(
                &self,
                _view: &WKWebView,
                response: &WKNavigationResponse,
                handler: &block2::Block<dyn Fn(WKNavigationResponsePolicy)>,
            ) {
                let attachment = unsafe { response.response() }
                    .downcast::<NSHTTPURLResponse>()
                    .ok()
                    .and_then(|response| {
                        response.valueForHTTPHeaderField(&NSString::from_str("Content-Disposition"))
                    })
                    .is_some_and(|header| {
                        header
                            .to_string()
                            .split(';')
                            .next()
                            .is_some_and(|value| value.trim().eq_ignore_ascii_case("attachment"))
                    });
                let allow = !attachment && unsafe { response.canShowMIMEType() };
                if !allow && unsafe { response.isForMainFrame() } {
                    self.ivars().borrow_mut().error =
                        Some("此内容需要在外部浏览器中打开。".into());
                }
                handler.call((if allow {
                    WKNavigationResponsePolicy::Allow
                } else {
                    WKNavigationResponsePolicy::Cancel
                },));
            }

            #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
            fn provisional_failed(
                &self,
                _view: &WKWebView,
                _navigation: Option<&WKNavigation>,
                error: &NSError,
            ) {
                self.failed(error);
            }

            #[unsafe(method(webView:didFailNavigation:withError:))]
            fn navigation_failed(
                &self,
                _view: &WKWebView,
                _navigation: Option<&WKNavigation>,
                error: &NSError,
            ) {
                self.failed(error);
            }

            #[unsafe(method(webViewWebContentProcessDidTerminate:))]
            fn process_terminated(&self, _view: &WKWebView) {
                self.ivars().borrow_mut().error = Some("网页进程已退出，请刷新页面。".into());
            }
        }
    );

    impl BrowserNavigationDelegate {
        fn new(mtm: MainThreadMarker) -> Retained<Self> {
            let this = Self::alloc(mtm).set_ivars(RefCell::default());
            unsafe { msg_send![super(this), init] }
        }

        fn failed(&self, error: &NSError) {
            // WebKit cancels a provisional load when the next navigation replaces it.
            if error.code() != -999 {
                self.ivars().borrow_mut().error = Some(error.localizedDescription().to_string());
            }
        }
    }

    struct BrowserTab {
        view: Retained<WKWebView>,
        navigation: Retained<BrowserNavigationDelegate>,
    }

    impl Drop for BrowserTab {
        fn drop(&mut self) {
            unsafe {
                self.view.stopLoading();
                self.view.setNavigationDelegate(None);
                self.view.setUIDelegate(None);
            }
            self.view.removeFromSuperview();
        }
    }

    struct WorkspaceBrowser {
        store: Retained<WKWebsiteDataStore>,
        tabs: HashMap<String, BrowserTab>,
    }

    pub(super) async fn run<T: Send + 'static>(
        window: WebviewWindow,
        work: impl FnOnce(&WebviewWindow) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let (send, receive) = tokio::sync::oneshot::channel();
        let caller = window.clone();
        window
            .run_on_main_thread(move || {
                let _ = send.send(work(&caller));
            })
            .map_err(|error| error.to_string())?;
        receive.await.map_err(|error| error.to_string())?
    }

    fn with_parent<T>(
        window: &WebviewWindow,
        work: impl FnOnce(&NSView, MainThreadMarker) -> Result<T, String>,
    ) -> Result<T, String> {
        let mtm = MainThreadMarker::new().ok_or("浏览器必须在系统主线程运行。")?;
        let raw = window.ns_view().map_err(|error| error.to_string())?;
        // Tauri owns the native content view for the duration of this main-thread call.
        let parent = unsafe { raw.cast::<NSView>().as_ref() }.ok_or("工作区窗口已关闭。")?;
        work(parent, mtm)
    }

    fn with_tab<T>(
        window: &WebviewWindow,
        tab_id: &str,
        work: impl FnOnce(&BrowserTab) -> T,
    ) -> Result<T, String> {
        WORKSPACES.with(|workspaces| {
            let workspaces = workspaces.borrow();
            let tab = workspaces
                .get(window.label())
                .and_then(|workspace| workspace.tabs.get(tab_id))
                .ok_or("浏览器标签已关闭。")?;
            Ok(work(tab))
        })
    }

    pub(super) fn navigate(window: &WebviewWindow, tab_id: &str, url: Url) -> Result<(), String> {
        let native = NSURL::URLWithString(&NSString::from_str(url.as_str()))
            .ok_or("浏览器无法识别此地址。")?;
        let request = NSURLRequest::requestWithURL(&native);
        with_parent(window, |parent, mtm| {
            WORKSPACES.with(|workspaces| {
                let mut workspaces = workspaces.borrow_mut();
                let workspace =
                    workspaces
                        .entry(window.label().into())
                        .or_insert_with(|| WorkspaceBrowser {
                            store: unsafe { WKWebsiteDataStore::nonPersistentDataStore(mtm) },
                            tabs: HashMap::new(),
                        });
                if !workspace.tabs.contains_key(tab_id) {
                    if workspace.tabs.len() >= MAX_TABS {
                        return Err("已达到浏览器标签数量上限。".into());
                    }
                    let config = unsafe { WKWebViewConfiguration::new(mtm) };
                    let view = unsafe {
                        config.setWebsiteDataStore(&workspace.store);
                        let preferences = config.preferences();
                        preferences.setJavaScriptCanOpenWindowsAutomatically(false);
                        preferences.setElementFullscreenEnabled(false);
                        WKWebView::initWithFrame_configuration(
                            WKWebView::alloc(mtm),
                            NSRect::ZERO,
                            &config,
                        )
                    };
                    let navigation = BrowserNavigationDelegate::new(mtm);
                    unsafe {
                        view.setNavigationDelegate(Some(ProtocolObject::from_ref(&*navigation)));
                        view.setUIDelegate(Some(ProtocolObject::from_ref(&*navigation)));
                    }
                    view.setHidden(true);
                    parent.addSubview(&view);
                    workspace
                        .tabs
                        .insert(tab_id.into(), BrowserTab { view, navigation });
                }
                let tab = &workspace.tabs[tab_id];
                {
                    let mut state = tab.navigation.ivars().borrow_mut();
                    state.requested_url = Some(url.into());
                    state.error = None;
                }
                unsafe { tab.view.loadRequest(&request) }.ok_or("无法开始加载网页。")?;
                Ok(())
            })
        })
    }

    pub(super) fn history(
        window: &WebviewWindow,
        tab_id: &str,
        action: BrowserHistory,
    ) -> Result<(), String> {
        let retry = with_tab(window, tab_id, |tab| {
            let mut state = tab.navigation.ivars().borrow_mut();
            if matches!(action, BrowserHistory::Reload) && state.error.take().is_some() {
                return state.requested_url.clone();
            }
            state.error = None;
            drop(state);
            unsafe {
                match action {
                    BrowserHistory::Back if tab.view.canGoBack() => {
                        tab.view.goBack();
                    }
                    BrowserHistory::Forward if tab.view.canGoForward() => {
                        tab.view.goForward();
                    }
                    BrowserHistory::Reload => {
                        tab.view.reload();
                    }
                    _ => {}
                }
            }
            None
        })?;
        if let Some(url) = retry {
            navigate(window, tab_id, parse_url(&url)?)?;
        }
        Ok(())
    }

    pub(super) fn status(window: &WebviewWindow, tab_id: &str) -> Result<BrowserStatus, String> {
        with_tab(window, tab_id, |tab| {
            let state = tab.navigation.ivars().borrow();
            let error = state.error.clone();
            let loading = error.is_none() && unsafe { tab.view.isLoading() };
            let current_url = url_string(unsafe { tab.view.URL() }.as_deref())
                .filter(|url| parse_url(url).is_ok());
            BrowserStatus {
                url: if error.is_some() || loading {
                    state.requested_url.clone().or(current_url)
                } else {
                    current_url.or_else(|| state.requested_url.clone())
                },
                title: if error.is_some() || loading {
                    None
                } else {
                    unsafe { tab.view.title() }
                        .map(|title| title.to_string().chars().take(200).collect())
                },
                loading,
                can_go_back: unsafe { tab.view.canGoBack() },
                can_go_forward: unsafe { tab.view.canGoForward() },
                error,
            }
        })
    }

    fn url_string(url: Option<&NSURL>) -> Option<String> {
        url?.absoluteString().map(|value| value.to_string())
    }

    pub(super) fn set_viewport(
        window: &WebviewWindow,
        selected: Option<&str>,
        bounds: Option<BrowserBounds>,
        zoom: f64,
    ) -> Result<(), String> {
        with_parent(window, |parent, _| {
            WORKSPACES.with(|workspaces| {
                let workspaces = workspaces.borrow();
                let Some(workspace) = workspaces.get(window.label()) else {
                    return Ok(());
                };
                let parent_bounds = parent.bounds();
                for (id, tab) in &workspace.tabs {
                    let Some(bounds) = bounds.filter(|_| selected == Some(id.as_str())) else {
                        tab.view.setHidden(true);
                        continue;
                    };
                    let width = bounds.width.min(parent_bounds.size.width - bounds.x);
                    let height = bounds.height.min(parent_bounds.size.height - bounds.y);
                    if width < 1.0 || height < 1.0 {
                        tab.view.setHidden(true);
                        continue;
                    }
                    let y = if parent.isFlipped() {
                        bounds.y
                    } else {
                        parent_bounds.size.height - bounds.y - height
                    };
                    tab.view.setFrame(NSRect::new(
                        NSPoint::new(
                            parent_bounds.origin.x + bounds.x,
                            parent_bounds.origin.y + y,
                        ),
                        NSSize::new(width, height),
                    ));
                    unsafe {
                        tab.view.setPageZoom(zoom);
                    }
                    tab.view.setHidden(false);
                }
                Ok(())
            })
        })
    }

    pub(super) fn close_tab(window: &WebviewWindow, tab_id: &str) -> Result<(), String> {
        let closed = WORKSPACES.with(|workspaces| {
            workspaces
                .borrow_mut()
                .get_mut(window.label())?
                .tabs
                .remove(tab_id)
        });
        drop(closed);
        Ok(())
    }

    pub(super) fn close_workspace(label: &str) {
        let closed = WORKSPACES.with(|workspaces| workspaces.borrow_mut().remove(label));
        drop(closed);
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::*;

    const UNSUPPORTED: &str = "内置浏览器目前仅支持 macOS。";

    pub(super) async fn run<T>(
        _window: WebviewWindow,
        _work: impl FnOnce(&WebviewWindow) -> Result<T, String>,
    ) -> Result<T, String> {
        Err(UNSUPPORTED.into())
    }

    pub(super) fn navigate(_: &WebviewWindow, _: &str, _: Url) -> Result<(), String> {
        Err(UNSUPPORTED.into())
    }

    pub(super) fn history(_: &WebviewWindow, _: &str, _: BrowserHistory) -> Result<(), String> {
        Err(UNSUPPORTED.into())
    }

    pub(super) fn status(_: &WebviewWindow, _: &str) -> Result<BrowserStatus, String> {
        Err(UNSUPPORTED.into())
    }

    pub(super) fn set_viewport(
        _: &WebviewWindow,
        _: Option<&str>,
        _: Option<BrowserBounds>,
        _: f64,
    ) -> Result<(), String> {
        Err(UNSUPPORTED.into())
    }

    pub(super) fn close_tab(_: &WebviewWindow, _: &str) -> Result<(), String> {
        Err(UNSUPPORTED.into())
    }

    pub(super) fn close_workspace(_: &str) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browser_navigation_accepts_web_urls_only() {
        for url in [
            "http://localhost:5173/",
            "http://[::1]:5173/",
            "https://example.com/page",
        ] {
            assert!(parse_url(url).is_ok(), "{url}");
        }
        for url in [
            "file:///tmp/private",
            "data:text/plain,test",
            "https://user:password@example.com/",
            "https://tauri.localhost/",
            "http://ipc.localhost./",
            "tauri://localhost/",
        ] {
            assert!(parse_url(url).is_err(), "{url}");
        }
    }

    #[test]
    fn browser_viewport_rejects_non_finite_or_negative_values() {
        let valid = BrowserBounds {
            x: 24.0,
            y: 36.0,
            width: 960.0,
            height: 500.0,
        };
        assert!(valid.validate().is_ok());
        assert!(
            BrowserBounds {
                width: f64::NAN,
                ..valid
            }
            .validate()
            .is_err()
        );
        assert!(BrowserBounds { y: -1.0, ..valid }.validate().is_err());
    }
}
