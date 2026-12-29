//! Starts and stops the local agent program for the Agent panel.
//!
//! The page can only run the one command in `~/.temaricad/agent.json`:
//!   {"command": "...", "args": ["..."], "env": {"NAME": "value"}}
//! It can't read or change that file (it is outside the page's file scope), and the request goes
//! in as a line of JSON on stdin, never as command-line arguments.
//! Closing stdin asks the program to stop, so it also stops when this app closes or crashes.

use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Deserialize;
use serde_json::json;
use tauri::{AppHandle, Manager, State, WebviewWindow, ipc::Channel};

const STOP_GRACE: Duration = Duration::from_secs(8);
/// Stays well inside the pipe buffer, so writing the request can never block the window.
const MAX_REQUEST: usize = 32_000;
const STDERR_LINES: usize = 15;

#[derive(Deserialize)]
struct AgentConfig {
  command: String,
  #[serde(default)]
  args: Vec<String>,
  #[serde(default)]
  env: HashMap<String, String>,
}

struct Running {
  pid: u32,
  /// Dropped to ask the program to stop.
  stdin: Option<ChildStdin>,
}

#[derive(Default)]
pub struct AgentState(Mutex<Option<Running>>);

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
  let home = app.path().home_dir().map_err(|e| e.to_string())?;
  Ok(home.join(".temaricad").join("agent.json"))
}

fn parse_config(text: &str) -> Result<AgentConfig, String> {
  // Windows editors may save a byte order mark.
  let c: AgentConfig = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|e| e.to_string())?;
  if c.command.trim().is_empty() {
    return Err("\"command\" is empty".into());
  }
  Ok(c)
}

fn load_config(app: &AppHandle) -> Result<AgentConfig, String> {
  let path = config_path(app)?;
  let text = std::fs::read_to_string(&path)
    .map_err(|_| format!("No agent is set up yet. Create {} (see the Guide, Agent Bridge).", path.display()))?;
  parse_config(&text).map_err(|e| format!("{} can't be used: {e}", path.display()))
}

/// The page's origin, so the bridge talks to this window and not to a copy open in a browser.
fn origin(url: &tauri::Url) -> String {
  let host = url.host_str().unwrap_or_default();
  match url.port() {
    Some(p) => format!("{}://{host}:{p}", url.scheme()),
    None => format!("{}://{host}", url.scheme()),
  }
}

#[cfg(windows)]
fn no_console(cmd: &mut Command) {
  use std::os::windows::process::CommandExt;
  const CREATE_NO_WINDOW: u32 = 0x0800_0000;
  cmd.creation_flags(CREATE_NO_WINDOW);
}
#[cfg(not(windows))]
fn no_console(_cmd: &mut Command) {}

/// Puts the program in its own process group, so `kill` also reaches what it started.
#[cfg(unix)]
fn own_group(cmd: &mut Command) {
  use std::os::unix::process::CommandExt;
  cmd.process_group(0);
}
#[cfg(not(unix))]
fn own_group(_cmd: &mut Command) {}

/// Last resort for a program that ignores the closed stdin: ends it and everything it started.
/// Anything left would hold its output open, and the panel would wait for it forever.
fn kill(pid: u32) {
  #[cfg(windows)]
  let mut cmd = {
    let mut c = Command::new("taskkill");
    c.args(["/T", "/F", "/PID", &pid.to_string()]);
    c
  };
  #[cfg(not(windows))]
  let mut cmd = {
    let mut c = Command::new("kill");
    c.args(["-KILL", "--", &format!("-{pid}")]);
    c
  };
  no_console(&mut cmd);
  let _ = cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
}

/// Null when an agent is set up, else what to do about it.
#[tauri::command]
pub fn agent_problem(app: AppHandle) -> Option<String> {
  load_config(&app).err()
}

/// Run one request. Every line the program prints is sent to `on_event`, then one `exit` event.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn agent_start(
  app: AppHandle,
  window: WebviewWindow,
  state: State<AgentState>,
  prompt: String,
  think: bool,
  resume: bool,
  mode: String,
  run: String,
  tool_groups: Option<String>,
  on_event: Channel<String>,
) -> Result<(), String> {
  let request = json!({ "prompt": prompt, "think": think, "resume": resume, "mode": mode }).to_string();
  if request.len() > MAX_REQUEST {
    return Err("That message is too long for the agent.".into());
  }
  let mut slot = state.0.lock().map_err(|e| e.to_string())?;
  if slot.is_some() {
    return Err("The agent is already working.".into());
  }
  let cfg = load_config(&app)?;
  let mut cmd = Command::new(&cfg.command);
  cmd
    .args(&cfg.args)
    .env("TEMARICAD_BRIDGE_ORIGINS", origin(&window.url().map_err(|e| e.to_string())?))
    .envs(&cfg.env)
    .env("TEMARICAD_RUN", run)
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
  if let Some(groups) = tool_groups.filter(|s| !s.trim().is_empty()) {
    if !cfg.env.contains_key("TEMARICAD_TOOL_GROUPS") {
      cmd.env("TEMARICAD_TOOL_GROUPS", groups);
    }
  }
  no_console(&mut cmd);
  own_group(&mut cmd);
  let mut child = cmd.spawn().map_err(|e| format!("Couldn't start {}: {e}", cfg.command))?;

  let mut stdin = child.stdin.take().ok_or("no stdin")?;
  let stdout = child.stdout.take().ok_or("no stdout")?;
  let stderr = child.stderr.take().ok_or("no stderr")?;
  if let Err(e) = writeln!(stdin, "{request}").and_then(|_| stdin.flush()) {
    let _ = child.kill();
    let _ = child.wait();
    return Err(format!("The agent closed right away: {e}"));
  }
  *slot = Some(Running { pid: child.id(), stdin: Some(stdin) });
  drop(slot);

  let tail = Arc::new(Mutex::new(VecDeque::<String>::new()));
  let tail_in = tail.clone();
  std::thread::spawn(move || {
    for line in BufReader::new(stderr).split(b'\n').map_while(Result::ok) {
      if let Ok(mut t) = tail_in.lock() {
        if t.len() == STDERR_LINES {
          t.pop_front();
        }
        t.push_back(String::from_utf8_lossy(&line).trim_end().to_string());
      }
    }
  });
  std::thread::spawn(move || {
    for line in BufReader::new(stdout).split(b'\n').map_while(Result::ok) {
      let _ = on_event.send(String::from_utf8_lossy(&line).trim_end().to_string());
    }
    let code = child.wait().ok().and_then(|s| s.code());
    // Free the slot first: the page may start the next request as soon as it sees `exit`.
    if let Ok(mut s) = app.state::<AgentState>().0.lock() {
      *s = None;
    }
    let log = tail.lock().map(|t| t.iter().cloned().collect::<Vec<_>>().join("\n")).unwrap_or_default();
    let _ = on_event.send(json!({ "type": "exit", "code": code, "log": log }).to_string());
  });
  Ok(())
}

/// Ask the running agent to stop; end it after a few seconds if it doesn't.
#[tauri::command]
pub fn agent_stop(app: AppHandle, state: State<AgentState>) {
  let Ok(mut slot) = state.0.lock() else { return };
  let Some(run) = slot.as_mut() else { return };
  if run.stdin.take().is_none() {
    return; // already stopping
  }
  let pid = run.pid;
  std::thread::spawn(move || {
    std::thread::sleep(STOP_GRACE);
    let same = app.state::<AgentState>().0.lock().is_ok_and(|s| s.as_ref().is_some_and(|r| r.pid == pid));
    if same {
      kill(pid);
    }
  });
}

/// Ends any running agent process tree when the app exits.
pub fn shutdown(app: &AppHandle) {
  let run = app.state::<AgentState>().0.lock().ok().and_then(|mut s| s.take());
  if let Some(mut run) = run {
    drop(run.stdin.take());
    kill(run.pid);
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn config_needs_a_command() {
    let c = parse_config("\u{feff}{\"command\": \"uv\", \"args\": [\"run\"]}").unwrap();
    assert_eq!((c.command.as_str(), c.args.len(), c.env.len()), ("uv", 1, 0));
    assert!(parse_config("{\"command\": \" \"}").is_err());
    assert!(parse_config("{}").is_err());
  }

  #[cfg(unix)]
  #[test]
  fn kill_ends_a_stubborn_program_and_what_it_started() {
    use std::io::Read;
    let mut cmd = Command::new("sh");
    cmd.args(["-c", "trap '' TERM; (trap '' TERM; sleep 60) & echo up; sleep 60"]).stdout(Stdio::piped());
    own_group(&mut cmd);
    let mut child = cmd.spawn().unwrap();
    let mut out = BufReader::new(child.stdout.take().unwrap());
    let mut line = String::new();
    out.read_line(&mut line).unwrap();
    let started = std::time::Instant::now();
    kill(child.id());
    // Ends only when every process holding the output is gone.
    out.read_to_string(&mut line).unwrap();
    child.wait().unwrap();
    assert!(started.elapsed() < Duration::from_secs(20));
  }

  #[test]
  fn origin_matches_what_the_browser_sends() {
    for (url, want) in [
      ("http://tauri.localhost/index.html", "http://tauri.localhost"),
      ("tauri://localhost", "tauri://localhost"),
      ("http://127.0.0.1:5183/", "http://127.0.0.1:5183"),
    ] {
      assert_eq!(origin(&url.parse().unwrap()), want);
    }
  }
}
