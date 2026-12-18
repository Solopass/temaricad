mod agent;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    // Native Open/Save dialogs; files the user picks there become readable/writable.
    .plugin(tauri_plugin_dialog::init())
    // File access, scoped in capabilities/default.json to the app's own data folder
    // (recovery copies) plus whatever the user picks in a dialog.
    .plugin(tauri_plugin_fs::init())
    // The Agent panel: run the user's own agent program (see agent.rs).
    .manage(agent::AgentState::default())
    .invoke_handler(tauri::generate_handler![agent::agent_problem, agent::agent_start, agent::agent_stop])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
