mod agent;
mod bridge;
mod opened;
mod pictures;
mod saving;

use bridge::Bridge;
use serde_json::Value;
use std::sync::Arc;
use tauri::{Emitter, Manager, RunEvent, State};

/// The window says it is there. Answers whether the live bridge is running, so it knows
/// whether to listen for requests.
#[tauri::command]
fn tcad_hello(bridge: State<'_, Arc<Bridge>>) -> bool {
  bridge.hello()
}

/// The window's answer to a bridge request.
#[tauri::command]
fn tcad_respond(bridge: State<'_, Arc<Bridge>>, id: String, envelope: Value) -> bool {
  bridge.respond(&id, envelope)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  // Created up front so the commands always have state; the listener starts in setup, if enabled.
  let state = Arc::new(Bridge::new(bridge::new_token().unwrap_or_else(|e| {
    eprintln!("live bridge: cannot create a token ({e}); it stays off");
    String::new()
  })));
  let info_file = Arc::new(std::sync::Mutex::new(None::<std::path::PathBuf>));
  let info_for_exit = info_file.clone();

  let builder = tauri::Builder::default();
  // One window per user: starting the app again brings that window forward and hands it the file.
  // Two windows would share one recovery copy. Must be the first plugin. Not in `tauri dev`, which
  // would otherwise only bring the installed app forward.
  #[cfg(all(windows, not(debug_assertions)))]
  let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
    if let Some(w) = app.get_webview_window("main") {
      let _ = w.unminimize();
      let _ = w.set_focus();
    }
    opened::add(app, args.into_iter().skip(1).map(Into::into), cwd.as_ref());
  }));

  let app = builder
    // Native Open/Save dialogs; files the user picks there become readable/writable.
    .plugin(tauri_plugin_dialog::init())
    // File access, scoped in capabilities/default.json to the app's own data folder
    // (recovery copies), Documents/TemariCAD (see saving.rs) and whatever the user picks in a dialog.
    .plugin(tauri_plugin_fs::init())
    // Says when the agent is done or needs an answer.
    .plugin(tauri_plugin_notification::init())
    .manage(state.clone())
    // The Agent panel: run the user's own agent program (see agent.rs).
    .manage(agent::AgentState::default())
    .manage(opened::OpenedFiles::default())
    .invoke_handler(tauri::generate_handler![tcad_hello, tcad_respond, agent::agent_problem, agent::agent_start, agent::agent_stop, opened::take_opened_files, pictures::read_picture, pictures::read_pdf, saving::new_file])
    .setup(move |app| {
      opened::add(app.handle(), std::env::args_os().skip(1), &std::env::current_dir().unwrap_or_default());
      if cfg!(debug_assertions) {
        // `tauri dev` loads the Vite dev server, which has its own bridge.
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      } else if let Ok(dir) = app.path().app_local_data_dir() {
        // Installed build: the live bridge is opt-in (TCAD_BRIDGE=1, or a `bridge-enabled` file).
        if bridge::enabled(&dir) && !state.token().is_empty() && !state.is_on() {
          let handle = app.handle().clone();
          let send: Arc<dyn Fn(Value) -> Result<(), String> + Send + Sync> =
            Arc::new(move |req| handle.emit("tcad:request", req).map_err(|e| e.to_string()));
          match bridge::listen(state.clone(), send) {
            Ok(port) => match bridge::write_info(&dir, port, state.token()) {
              Ok(path) => *info_file.lock().unwrap_or_else(|e| e.into_inner()) = Some(path),
              Err(e) => eprintln!("live bridge: cannot write its info file: {e}"),
            },
            Err(e) => eprintln!("live bridge: cannot listen: {e}"),
          }
        }
      }
      Ok(())
    })
    .build(tauri::generate_context!())
    .expect("error while building tauri application");

  app.run(move |app_handle, event| {
    if let RunEvent::Exit = event {
      agent::shutdown(app_handle);
      if let Some(path) = info_for_exit.lock().unwrap_or_else(|e| e.into_inner()).take() {
        bridge::remove_info_if_ours(&path);
      }
    }
  });
}
