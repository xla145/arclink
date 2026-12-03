mod commands;
mod controller;
mod diagnostics;
mod keep_awake;
mod native_browser;
mod network_settings;
mod runtime;
mod tray;
mod updater;
mod voice_input;
mod workspace_terminal;

use runtime::{initialize, request_shutdown, AppState};
use tauri::{Manager, RunEvent};

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            tray::show_panel(app, None);
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--background"]),
        ))
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .filter(|metadata| metadata.target().starts_with("agent_bridge_desktop"))
                .max_file_size(1_000_000)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepOne)
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .manage(keep_awake::KeepAwake::default())
        .manage(updater::UpdateState::default())
        .manage(AppState::default())
        .manage(controller::io_relay::IoHandles::default())
        .manage(workspace_terminal::WorkspaceTerminals::default())
        .invoke_handler(tauri::generate_handler![
            updater::get_update_status,
            updater::check_for_update,
            updater::download_update,
            updater::install_update,
            commands::get_network_settings,
            commands::update_network_settings,
            commands::get_snapshot,
            commands::managed_call,
            commands::refresh_agents,
            commands::start_pairing,
            commands::cancel_pairing,
            commands::approve_pairing,
            commands::reject_pairing,
            commands::revoke_device,
            commands::update_settings,
            commands::get_autostart,
            commands::set_autostart,
            commands::open_logs,
            diagnostics::get_recent_logs,
            diagnostics::export_recent_logs,
            diagnostics::copy_recent_logs,
            keep_awake::get_keep_awake,
            keep_awake::set_keep_awake,
            commands::retry_daemon,
            commands::hide_panel,
            commands::open_workspace,
            commands::open_new_workspace,
            commands::request_exit,
            commands::publish_pair_code,
            voice_input::voice_input,
            native_browser::browser_navigate,
            native_browser::browser_history,
            native_browser::browser_set_viewport,
            native_browser::browser_close_tab,
            native_browser::browser_status,
            workspace_terminal::workspace_terminal_open,
            workspace_terminal::workspace_terminal_read,
            workspace_terminal::workspace_terminal_write,
            workspace_terminal::workspace_terminal_resize,
            workspace_terminal::workspace_terminal_close,
            // Controller commands (remote Mac control)
            controller::commands::controller_list_devices,
            controller::commands::controller_pair,
            controller::commands::controller_remove_device,
            controller::commands::controller_rename_device,
            controller::commands::controller_update_device_relay,
            controller::commands::controller_connect,
            controller::commands::controller_disconnect,
            controller::commands::controller_system_info,
            controller::commands::controller_list_agents,
            controller::commands::controller_list_agent_projects,
            controller::commands::controller_list_agent_models,
            controller::commands::controller_list_directory,
            controller::commands::controller_create_directory,
            controller::commands::controller_list_git_branches,
            controller::commands::controller_prepare_workspace,
            controller::commands::controller_describe_environment,
            controller::commands::controller_list_projects,
            controller::commands::controller_create_project,
            controller::commands::controller_list_threads,
            controller::commands::controller_create_thread,
            controller::commands::controller_thread_snapshot,
            controller::commands::controller_thread_wait,
            controller::commands::controller_thread_history,
            controller::commands::controller_thread_send,
            controller::commands::controller_thread_interrupt,
            controller::commands::controller_thread_approval,
            controller::commands::controller_thread_set_provider,
            controller::commands::controller_thread_set_model,
            controller::commands::controller_list_processes,
            controller::commands::controller_start_process,
            controller::commands::controller_stop_process,
            controller::commands::controller_attach_io,
            controller::commands::controller_write_stdin,
            controller::commands::controller_detach_io,
            controller::commands::controller_pair_by_code,
        ])
        .setup(|app| {
            runtime::protect_log_directory(app.handle())?;
            keep_awake::initialize(app.handle());
            // Initialize controller state (needs app data dir).
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("app data dir must be available");
            app.manage(controller::ControllerState::new(data_dir));
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            tray::install(app.handle())?;
            if !std::env::args().any(|arg| arg == "--background") {
                tray::show_panel(app.handle(), None);
            }
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                initialize(handle.clone()).await;
                // Start controller after daemon is up.
                controller::initialize(handle).await;
            });
            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                voice_input::close_window(window.label());
                window.state::<workspace_terminal::WorkspaceTerminals>().close_window(window.label());
                if window.label() == "main" || window.label() == "workspace" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            tauri::WindowEvent::Destroyed => {
                native_browser::close_workspace_browser(window.label());
                voice_input::close_window(window.label());
                window.state::<workspace_terminal::WorkspaceTerminals>().close_window(window.label());
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("Could not initialize the desktop shell");
    app.run(|app, event| {
        if matches!(event, RunEvent::Exit) {
            voice_input::close_all();
        }
        if let RunEvent::ExitRequested { api, .. } = event {
            let state = app.state::<AppState>();
            if !state.exit_allowed.load(std::sync::atomic::Ordering::SeqCst) {
                api.prevent_exit();
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = request_shutdown(app, false).await {
                        log::warn!("Exit request failed ({})", error.code);
                    }
                });
            }
        }
    });
}

#[cfg(test)]
mod contract_tests {
    #[test]
    fn frontend_fixture_round_trips_through_authoritative_daemon_dto() {
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../../src/test/snapshot-contract.json")).unwrap();
        let snapshot: agentd::types::Snapshot = serde_json::from_value(fixture.clone()).unwrap();
        assert_eq!(serde_json::to_value(&snapshot).unwrap(), fixture);
        assert_eq!(snapshot.revision, "9007199254740993");
        assert!(snapshot.devices[0].last_seen.is_none());
        assert!(fixture.get("token").is_none());
    }
}
