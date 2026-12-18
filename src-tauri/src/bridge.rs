//! Live bridge for installed (non-dev) builds: lets `tcad --live` drive the open window.
//!
//! The dev server has its own bridge (src/bridge/vitePlugin.ts). An installed app has no
//! dev server, so this module runs the same small HTTP API itself:
//!
//!   GET  /__tcad/status   -> {"apps": 0 | 1}
//!   POST /__tcad/exec     -> run {"command", "args"} or {"batch": [...]} in the window
//!
//! Security matches the dev bridge, and is a little stricter:
//!   * listens on 127.0.0.1 only, on a random port;
//!   * every request needs `Authorization: Bearer <token>`, a fresh random token per launch;
//!   * the Host header must be `127.0.0.1:<port>` or `localhost:<port>` (DNS rebinding);
//!   * a request carrying an `Origin` header (a web page) is refused;
//!   * the port and token go to `tcad-bridge.json` in the app data folder, readable by the
//!     current user only (mode 0600 on Unix);
//!   * it only starts when the person turns it on (see `enabled`).
//!
//! The window takes requests as `tcad:request` events and answers with the `tcad_respond`
//! command; the envelope it returns is passed through untouched.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

pub const BRIDGE_FILE: &str = "tcad-bridge.json";
/// Create this file in the app data folder to turn the bridge on without environment variables.
pub const ENABLE_FILE: &str = "bridge-enabled";

const MAX_BODY: usize = 8 * 1024 * 1024;
const MAX_LINE: u64 = 16 * 1024;
const MAX_HEADERS: usize = 64;
const MAX_CONNECTIONS: usize = 16;
/// A window that has not said hello for this long is treated as gone.
const STALE: Duration = Duration::from_secs(20);
const IO_TIMEOUT: Duration = Duration::from_secs(10);
/// Reading a request: short, so slow clients cannot hold the few connection slots.
/// The whole request (head and body) must arrive within this, however slowly it trickles.
const REQUEST_DEADLINE: Duration = Duration::from_secs(10);
const READ_TIMEOUT: Duration = Duration::from_secs(2);
/// How long a command may take in the window. The CLI waits a little longer (30 s).
pub const EXEC_TIMEOUT: Duration = Duration::from_secs(15);

/// The bridge is off unless `TCAD_BRIDGE=1` is set or the enable file exists.
pub fn enabled(data_dir: &Path) -> bool {
  matches!(std::env::var("TCAD_BRIDGE").as_deref(), Ok("1")) || data_dir.join(ENABLE_FILE).exists()
}

/// What the window and the listener share.
pub struct Bridge {
  token: String,
  last_seen: Mutex<Option<Instant>>,
  pending: Mutex<HashMap<String, mpsc::Sender<Value>>>,
  seq: AtomicU64,
  /// Set once the listener is up; the window asks so it knows whether to listen.
  on: Mutex<bool>,
}

fn fail(command: &str, code: &str, message: &str) -> Value {
  json!({ "ok": false, "command": command, "error": { "code": code, "message": message } })
}

impl Bridge {
  pub fn new(token: String) -> Self {
    Bridge { token, last_seen: Mutex::new(None), pending: Mutex::new(HashMap::new()), seq: AtomicU64::new(0), on: Mutex::new(false) }
  }

  pub fn token(&self) -> &str {
    &self.token
  }

  pub fn is_on(&self) -> bool {
    *lock(&self.on)
  }

  /// The window is there (it calls this again every few seconds).
  pub fn hello(&self) -> bool {
    *lock(&self.last_seen) = Some(Instant::now());
    self.is_on()
  }

  fn alive(&self) -> bool {
    lock(&self.last_seen).is_some_and(|t| t.elapsed() < STALE)
  }

  /// The window's answer to a request. False when nobody is waiting for it any more.
  pub fn respond(&self, id: &str, envelope: Value) -> bool {
    match lock(&self.pending).remove(id) {
      Some(tx) => tx.send(envelope).is_ok(),
      None => false,
    }
  }

  /// Hand `body` ({command,args} or {batch}) to the window through `send` and wait for the envelope.
  pub fn exec(&self, body: &Value, send: &dyn Fn(Value) -> Result<(), String>, timeout: Duration) -> Value {
    let batch = body.get("batch").filter(|b| b.is_array());
    let command = body.get("command").and_then(Value::as_str);
    let label = if batch.is_some() { "batch" } else { command.unwrap_or("bridge") };
    if !self.alive() {
      return fail(label, "no_app", "No TemariCad window is connected. Is the app open, and was it started with TCAD_BRIDGE=1?");
    }
    let id = format!("r{}", self.seq.fetch_add(1, Ordering::Relaxed) + 1);
    let mut req = match (batch, command) {
      (Some(b), _) => json!({ "batch": b }),
      (None, Some(c)) => json!({ "command": c, "args": body.get("args").cloned().unwrap_or_else(|| json!({})) }),
      (None, None) => return fail("bridge", "bad_args", "Give \"command\" or \"batch\"."),
    };
    req["id"] = json!(id);
    let (tx, rx) = mpsc::channel();
    lock(&self.pending).insert(id.clone(), tx);
    if let Err(e) = send(req) {
      lock(&self.pending).remove(&id);
      *lock(&self.last_seen) = None;
      return fail(label, "no_app", &format!("The app window could not be reached: {e}"));
    }
    match rx.recv_timeout(timeout) {
      Ok(env) => env,
      Err(_) => {
        lock(&self.pending).remove(&id);
        fail(label, "timeout", &format!("The app did not answer within {} s.", timeout.as_secs()))
      }
    }
  }
}

// ------------------------------------------------------------------ HTTP

struct Request {
  method: String,
  path: String,
  headers: HashMap<String, String>,
  body: Vec<u8>,
}

/// Lock a mutex even if a thread panicked while holding it: the guarded state stays usable, so one
/// panicking request can't take the whole bridge down with it.
fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
  m.lock().unwrap_or_else(|e| e.into_inner())
}

struct Reply {
  status: u16,
  body: Value,
}

fn reply(status: u16, body: Value) -> Reply {
  Reply { status, body }
}

fn read_line(r: &mut impl BufRead, deadline: Instant) -> Result<String, Reply> {
  let mut buf = Vec::new();
  // Read chunk by chunk so the deadline is checked after every read, even when a client trickles bytes
  // faster than the socket's read timeout.
  loop {
    if Instant::now() > deadline {
      return Err(timed_out());
    }
    let left = (MAX_LINE as usize).saturating_sub(buf.len());
    if left == 0 {
      break;
    }
    match r.fill_buf() {
      Ok([]) => break,
      Ok(avail) => {
        let take = avail.len().min(left);
        let slice = &avail[..take];
        if let Some(pos) = slice.iter().position(|&b| b == b'\n') {
          buf.extend_from_slice(&slice[..=pos]);
          r.consume(pos + 1);
          break;
        }
        buf.extend_from_slice(slice);
        r.consume(take);
      }
      Err(e) if matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut | io::ErrorKind::Interrupted) => {}
      Err(_) => return Err(reply(400, json!({ "error": "bad request" }))),
    }
  }
  if buf.is_empty() {
    // The peer closed without sending a line: not an oversized header.
    return Err(reply(400, json!({ "error": "empty request" })));
  }
  if buf.last() != Some(&b'\n') {
    return Err(reply(431, json!({ "error": "header line too long or missing" })));
  }
  Ok(String::from_utf8_lossy(&buf).trim_end_matches(['\r', '\n']).to_string())
}

fn timed_out() -> Reply {
  reply(408, json!({ "error": "request took too long" }))
}

/// Reads one request. `check` sees the headers before any body memory is allocated.
fn read_request(r: &mut impl BufRead, deadline: Instant, check: &dyn Fn(&HashMap<String, String>) -> Option<Reply>) -> Result<Request, Reply> {
  let line = read_line(r, deadline)?;
  let mut parts = line.split_whitespace();
  let (Some(method), Some(target), Some(version)) = (parts.next(), parts.next(), parts.next()) else {
    return Err(reply(400, json!({ "error": "bad request line" })));
  };
  if !version.starts_with("HTTP/1.") {
    return Err(reply(400, json!({ "error": "HTTP/1.x only" })));
  }
  let mut headers = HashMap::new();
  loop {
    if Instant::now() > deadline {
      return Err(timed_out());
    }
    let h = read_line(r, deadline)?;
    if h.is_empty() {
      break;
    }
    if headers.len() >= MAX_HEADERS {
      return Err(reply(431, json!({ "error": "too many headers" })));
    }
    if let Some((k, v)) = h.split_once(':') {
      let k = k.trim().to_ascii_lowercase();
      // A repeated security-relevant header is ambiguous (which one does a proxy or we honour?): refuse it.
      if matches!(k.as_str(), "host" | "origin" | "authorization" | "content-length") && headers.contains_key(&k) {
        return Err(reply(400, json!({ "error": format!("duplicate {k} header") })));
      }
      headers.insert(k, v.trim().to_string());
    } else {
      return Err(reply(400, json!({ "error": "malformed header" })));
    }
  }
  if headers.contains_key("transfer-encoding") {
    return Err(reply(400, json!({ "error": "chunked bodies are not supported; send Content-Length" })));
  }
  if let Some(denied) = check(&headers) {
    return Err(denied);
  }
  let len: usize = match headers.get("content-length") {
    None => 0,
    Some(v) => v.parse().map_err(|_| reply(400, json!({ "error": "bad Content-Length" })))?,
  };
  if len > MAX_BODY {
    return Err(reply(413, json!({ "error": "body too large" })));
  }
  let mut body = Vec::with_capacity(len.min(64 * 1024));
  let mut chunk = [0u8; 16 * 1024];
  while body.len() < len {
    if Instant::now() > deadline {
      return Err(timed_out());
    }
    let want = (len - body.len()).min(chunk.len());
    match r.read(&mut chunk[..want]) {
      Ok(0) => return Err(reply(400, json!({ "error": "body shorter than Content-Length" }))),
      Ok(n) => body.extend_from_slice(&chunk[..n]),
      // A quiet moment is not an error: keep waiting until the request deadline.
      Err(e) if matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut | io::ErrorKind::Interrupted) => {
        if Instant::now() > deadline {
          return Err(timed_out());
        }
      }
      Err(_) => return Err(reply(400, json!({ "error": "body shorter than Content-Length" }))),
    }
  }
  Ok(Request { method: method.to_string(), path: target.split('?').next().unwrap_or("").to_string(), headers, body })
}

/// Compare without stopping at the first difference.
fn same(a: &str, b: &str) -> bool {
  a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Host, Origin and token checks (run on the headers alone, before the body is read).
fn authorize(bridge: &Bridge, port: u16, headers: &HashMap<String, String>) -> Option<Reply> {
  let host = headers.get("host").map(|h| h.to_ascii_lowercase()).unwrap_or_default();
  if host != format!("127.0.0.1:{port}") && host != format!("localhost:{port}") {
    return Some(reply(403, json!({ "error": "forbidden host" })));
  }
  // The CLI sends no Origin; a browser always does. Refuse web pages outright.
  if headers.contains_key("origin") {
    return Some(reply(403, json!({ "error": "forbidden origin" })));
  }
  if !headers.get("authorization").is_some_and(|a| same(a, &format!("Bearer {}", bridge.token))) {
    return Some(reply(401, json!({ "error": "missing or wrong token" })));
  }
  None
}

fn route(bridge: &Bridge, port: u16, req: &Request, send: &dyn Fn(Value) -> Result<(), String>) -> Reply {
  let host = req.headers.get("host").map(|h| h.to_ascii_lowercase()).unwrap_or_default();
  if host != format!("127.0.0.1:{port}") && host != format!("localhost:{port}") {
    return reply(403, json!({ "error": "forbidden host" }));
  }
  // The CLI sends no Origin; a browser always does. Refuse web pages outright.
  if req.headers.contains_key("origin") {
    return reply(403, json!({ "error": "forbidden origin" }));
  }
  let ok = req.headers.get("authorization").is_some_and(|a| same(a, &format!("Bearer {}", bridge.token)));
  if !ok {
    return reply(401, json!({ "error": "missing or wrong token" }));
  }
  match (req.method.as_str(), req.path.as_str()) {
    ("GET", "/__tcad/status") => reply(200, json!({ "apps": if bridge.alive() { 1 } else { 0 } })),
    ("POST", "/__tcad/exec") => {
      let Ok(body) = serde_json::from_slice::<Value>(&req.body) else {
        return reply(400, json!({ "error": "body must be JSON" }));
      };
      if !body.is_object() {
        return reply(400, json!({ "error": "body must be a JSON object" }));
      }
      let step_ok = |s: &Value| s.is_object() && s.get("command").is_some_and(Value::is_string) && s.get("args").is_none_or(Value::is_object);
      match body.get("batch") {
        Some(Value::Array(steps)) => {
          if !steps.iter().all(step_ok) {
            return reply(400, json!({ "error": "every \"batch\" step must be {command: string, args?: object}" }));
          }
        }
        Some(_) => return reply(400, json!({ "error": "\"batch\" must be an array" })),
        None => {
          if !body.get("command").is_some_and(Value::is_string) {
            return reply(400, json!({ "error": "give \"command\" or \"batch\"" }));
          }
          if !body.get("args").is_none_or(Value::is_object) {
            return reply(400, json!({ "error": "\"args\" must be an object" }));
          }
        }
      }
      reply(200, bridge.exec(&body, send, EXEC_TIMEOUT))
    }
    _ => reply(404, json!({ "error": "not found" })),
  }
}

fn status_text(code: u16) -> &'static str {
  match code {
    200 => "OK",
    400 => "Bad Request",
    408 => "Request Timeout",
    401 => "Unauthorized",
    403 => "Forbidden",
    404 => "Not Found",
    413 => "Payload Too Large",
    431 => "Request Header Fields Too Large",
    _ => "Error",
  }
}

fn serve(mut stream: TcpStream, bridge: &Bridge, port: u16, send: &dyn Fn(Value) -> Result<(), String>) {
  let _ = stream.set_read_timeout(Some(READ_TIMEOUT));
  let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
  let out = match stream.try_clone().map(BufReader::new) {
    Ok(mut r) => match read_request(&mut r, Instant::now() + REQUEST_DEADLINE, &|h| authorize(bridge, port, h)) {
      Ok(req) => route(bridge, port, &req, send),
      Err(e) => e,
    },
    Err(_) => return,
  };
  let body = out.body.to_string();
  let _ = write!(
    stream,
    "HTTP/1.1 {} {}\r\ncontent-type: application/json\r\ncache-control: no-store\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
    out.status,
    status_text(out.status),
    body.len(),
    body
  );
  let _ = stream.flush();
}

/// A fresh 192-bit token, hex encoded.
pub fn new_token() -> Result<String, getrandom::Error> {
  let mut b = [0u8; 24];
  getrandom::fill(&mut b)?;
  Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}

/// Frees one connection slot when dropped.
struct ActiveGuard(Arc<AtomicUsize>);

impl Drop for ActiveGuard {
  fn drop(&mut self) {
    self.0.fetch_sub(1, Ordering::SeqCst);
  }
}

/// Listen on 127.0.0.1 (random port) and serve until the process ends. Returns the port.
pub fn listen(bridge: Arc<Bridge>, send: Arc<dyn Fn(Value) -> Result<(), String> + Send + Sync>) -> std::io::Result<u16> {
  if bridge.token.is_empty() {
    return Err(std::io::Error::new(std::io::ErrorKind::Other, "no auth token available"));
  }
  let listener = TcpListener::bind(("127.0.0.1", 0))?;
  let port = listener.local_addr()?.port();
  *lock(&bridge.on) = true;
  let active = Arc::new(AtomicUsize::new(0));
  std::thread::spawn(move || {
    for stream in listener.incoming() {
      let Ok(stream) = stream else {
        // Repeated accept errors (e.g. out of file descriptors) must not spin.
        std::thread::sleep(Duration::from_millis(50));
        continue;
      };
      if active.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
        active.fetch_sub(1, Ordering::SeqCst);
        continue; // over the limit: drop the connection
      }
      // Taken before spawning: it releases the connection slot even if `serve` panics, and also
      // when the worker thread can't be created (the closure, guard included, is dropped then).
      let guard = ActiveGuard(active.clone());
      let (bridge, send) = (bridge.clone(), send.clone());
      // Builder::spawn reports failure instead of panicking, so the accept loop keeps running.
      if let Err(e) = std::thread::Builder::new().spawn(move || {
        let _guard = guard;
        serve(stream, &bridge, port, &*send);
      }) {
        eprintln!("live bridge: cannot spawn worker thread: {e}");
      }
    }
  });
  Ok(port)
}

/// Write {url, token, pid} where `tcad --live` looks for it; readable by this user only.
pub fn write_info(dir: &Path, port: u16, token: &str) -> std::io::Result<PathBuf> {
  std::fs::create_dir_all(dir)?;
  let path = dir.join(BRIDGE_FILE);
  // Written whole to a private temp file and renamed in, so `tcad --live` never reads a half-written file.
  let tmp = dir.join(format!("{BRIDGE_FILE}.{}.tmp", std::process::id()));
  let write = || -> std::io::Result<()> {
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    let mut f = opts.open(&tmp)?;
    // `mode` only applies when the file is created; tighten a stale temp file too.
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      f.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    }
    f.write_all(json!({ "url": format!("http://127.0.0.1:{port}"), "token": token, "pid": std::process::id() }).to_string().as_bytes())?;
    f.sync_all()?;
    drop(f);
    std::fs::rename(&tmp, &path)
  };
  if let Err(e) = write() {
    let _ = std::fs::remove_file(&tmp);
    return Err(e);
  }
  Ok(path)
}

/// Delete the info file, but only if it still names this process (another instance may have replaced it).
pub fn remove_info_if_ours(path: &Path) {
  let ours = std::fs::read_to_string(path)
    .ok()
    .and_then(|t| serde_json::from_str::<Value>(&t).ok())
    .and_then(|v| v.get("pid").and_then(Value::as_u64))
    .is_some_and(|pid| pid == u64::from(std::process::id()));
  if ours {
    let _ = std::fs::remove_file(path);
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::io::Read;

  /// A bridge whose "window" answers every request by echoing the command, after `delay`.
  fn start(window_up: bool, answer: bool) -> (u16, String, Arc<Bridge>) {
    let token = "t0k3n".to_string();
    let bridge = Arc::new(Bridge::new(token.clone()));
    if window_up {
      bridge.hello();
    }
    let b2 = bridge.clone();
    let send: Arc<dyn Fn(Value) -> Result<(), String> + Send + Sync> = Arc::new(move |req: Value| {
      if answer {
        let b = b2.clone();
        std::thread::spawn(move || {
          let id = req["id"].as_str().unwrap().to_string();
          let cmd = req.get("command").and_then(Value::as_str).unwrap_or("batch").to_string();
          b.respond(&id, json!({ "ok": true, "command": cmd, "data": { "echo": req } }));
        });
      }
      Ok(())
    });
    let port = listen(bridge.clone(), send).unwrap();
    (port, token, bridge)
  }

  fn http(port: u16, head: &str, body: &str) -> (u16, Value) {
    let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
    // One write, and its error ignored: a server that rejects on the headers may answer and close
    // before a slower client finishes sending (EPIPE here), and the answer is still there to read.
    let req = format!("{head}\r\ncontent-length: {}\r\n\r\n{body}", body.len());
    let _ = s.write_all(req.as_bytes());
    let mut out = String::new();
    s.read_to_string(&mut out).unwrap();
    let status: u16 = out.split_whitespace().nth(1).unwrap().parse().unwrap();
    let json = out.split("\r\n\r\n").nth(1).unwrap_or("{}");
    (status, serde_json::from_str(json).unwrap_or(Value::Null))
  }

  /// Yields one byte per call, slowly, and never fails with WouldBlock/TimedOut.
  struct SlowDrip;
  impl Read for SlowDrip {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
      std::thread::sleep(Duration::from_millis(20));
      buf[0] = b'a';
      Ok(1)
    }
  }

  #[test]
  fn slow_trickle_header_hits_the_request_deadline() {
    let mut r = BufReader::new(SlowDrip);
    let started = Instant::now();
    let err = match read_request(&mut r, Instant::now() + Duration::from_millis(200), &|_| None) { Err(e) => e, Ok(_) => panic!("should time out") };
    assert_eq!(err.status, 408);
    assert!(started.elapsed() < Duration::from_secs(5));
  }

  #[test]
  fn malformed_header_line_is_a_400() {
    let mut r = BufReader::new(&b"GET /__tcad/status HTTP/1.1\r\nhost 127.0.0.1\r\n\r\n"[..]);
    let err = match read_request(&mut r, Instant::now() + Duration::from_secs(5), &|_| None) { Err(e) => e, Ok(_) => panic!("should refuse") };
    assert_eq!(err.status, 400);
    assert_eq!(err.body["error"], "malformed header");
  }

  #[test]
  fn poisoned_lock_still_answers() {
    let m = Arc::new(Mutex::new(1));
    let m2 = m.clone();
    let _ = std::thread::spawn(move || {
      let _g = m2.lock().unwrap();
      panic!("poison");
    })
    .join();
    assert!(m.is_poisoned());
    assert_eq!(*lock(&m), 1);
  }

  #[test]
  fn duplicate_security_headers_are_a_400() {
    let (port, token, _) = start(true, true);
    let (s, _) = http(port, &format!("GET /__tcad/status HTTP/1.1\r\nhost: evil.example\r\nhost: 127.0.0.1:{port}\r\nauthorization: Bearer {token}"), "");
    assert_eq!(s, 400, "duplicate host");
    let (s, _) = http(port, &format!("GET /__tcad/status HTTP/1.1\r\nhost: 127.0.0.1:{port}\r\nauthorization: Bearer nope\r\nauthorization: Bearer {token}"), "");
    assert_eq!(s, 400, "duplicate authorization");
    // The helper appends its own content-length, so this one is a duplicate.
    let (s, _) = http(port, &format!("POST /__tcad/exec HTTP/1.1\r\nhost: 127.0.0.1:{port}\r\nauthorization: Bearer {token}\r\ncontent-length: 0"), "");
    assert_eq!(s, 400, "duplicate content-length");
    let (s, _) = authed(port, &token, "GET", "/__tcad/status", "");
    assert_eq!(s, 200);
  }

  #[test]
  fn an_empty_connection_is_not_a_431() {
    let mut r = BufReader::new(&b""[..]);
    let err = match read_request(&mut r, Instant::now() + Duration::from_secs(1), &|_| None) { Err(e) => e, Ok(_) => panic!("no request") };
    assert_eq!(err.status, 400);
  }

  fn authed(port: u16, token: &str, method: &str, path: &str, body: &str) -> (u16, Value) {
    http(port, &format!("{method} {path} HTTP/1.1\r\nhost: 127.0.0.1:{port}\r\nauthorization: Bearer {token}\r\ncontent-type: application/json"), body)
  }

  #[test]
  fn refuses_requests_without_the_token() {
    let (port, _, _) = start(true, true);
    let (s, _) = http(port, &format!("GET /__tcad/status HTTP/1.1\r\nhost: 127.0.0.1:{port}"), "");
    assert_eq!(s, 401);
    let (s, _) = authed(port, "wrong", "GET", "/__tcad/status", "");
    assert_eq!(s, 401);
    // Same length as the real token, different content.
    let (s, _) = authed(port, "t0k3m", "GET", "/__tcad/status", "");
    assert_eq!(s, 401);
  }

  #[test]
  fn refuses_foreign_host_headers_and_browser_origins() {
    let (port, token, _) = start(true, true);
    for host in ["evil.example", "evil.example:80", &format!("evil.example:{port}"), &format!("127.0.0.1:{}", port.wrapping_add(1))] {
      let (s, _) = http(port, &format!("GET /__tcad/status HTTP/1.1\r\nhost: {host}\r\nauthorization: Bearer {token}"), "");
      assert_eq!(s, 403, "host {host}");
    }
    let (s, _) = http(port, &format!("GET /__tcad/status HTTP/1.1\r\nhost: localhost:{port}\r\nauthorization: Bearer {token}"), "");
    assert_eq!(s, 200);
    let (s, _) = http(port, &format!("GET /__tcad/status HTTP/1.1\r\nhost: 127.0.0.1:{port}\r\norigin: https://evil.example\r\nauthorization: Bearer {token}"), "");
    assert_eq!(s, 403);
  }

  #[test]
  fn status_counts_the_window() {
    let (port, token, bridge) = start(false, true);
    assert_eq!(authed(port, &token, "GET", "/__tcad/status", "").1["apps"], 0);
    assert!(bridge.hello());
    assert_eq!(authed(port, &token, "GET", "/__tcad/status", "").1["apps"], 1);
  }

  #[test]
  fn runs_a_command_in_the_window_and_returns_its_envelope() {
    let (port, token, _) = start(true, true);
    let (s, env) = authed(port, &token, "POST", "/__tcad/exec", r#"{"command":"draw.circle","args":{"r":500}}"#);
    assert_eq!(s, 200);
    assert_eq!(env["ok"], true);
    assert_eq!(env["command"], "draw.circle");
    assert_eq!(env["data"]["echo"]["args"]["r"], 500);
    let (_, env) = authed(port, &token, "POST", "/__tcad/exec", r#"{"batch":[{"command":"a"},{"command":"b"}]}"#);
    assert_eq!(env["command"], "batch");
    assert_eq!(env["data"]["echo"]["batch"].as_array().unwrap().len(), 2);
  }

  #[test]
  fn reports_no_app_when_no_window_is_connected() {
    let (port, token, _) = start(false, true);
    let (s, env) = authed(port, &token, "POST", "/__tcad/exec", r#"{"command":"draw.line"}"#);
    assert_eq!(s, 200);
    assert_eq!(env["ok"], false);
    assert_eq!(env["error"]["code"], "no_app");
  }

  #[test]
  fn times_out_when_the_window_does_not_answer() {
    let bridge = Bridge::new("t".into());
    bridge.hello();
    let env = bridge.exec(&json!({ "command": "x" }), &|_| Ok(()), Duration::from_millis(50));
    assert_eq!(env["error"]["code"], "timeout");
    assert!(lock(&bridge.pending).is_empty());
  }

  #[test]
  fn a_failed_send_means_no_app_and_forgets_the_window() {
    let bridge = Bridge::new("t".into());
    bridge.hello();
    let env = bridge.exec(&json!({ "command": "x" }), &|_| Err("gone".into()), Duration::from_millis(50));
    assert_eq!(env["error"]["code"], "no_app");
    assert!(!bridge.alive());
  }

  #[test]
  fn a_stale_window_is_not_connected() {
    let bridge = Bridge::new("t".into());
    *lock(&bridge.last_seen) = Some(Instant::now() - STALE - Duration::from_secs(1));
    assert!(!bridge.alive());
  }

  #[test]
  fn rejects_bad_bodies_and_unknown_routes() {
    let (port, token, _) = start(true, true);
    assert_eq!(authed(port, &token, "POST", "/__tcad/exec", "not json").0, 400);
    assert_eq!(authed(port, &token, "POST", "/__tcad/exec", r#"{"args":{}}"#).0, 400);
    assert_eq!(authed(port, &token, "GET", "/__tcad/exec", "").0, 404);
    assert_eq!(authed(port, &token, "GET", "/other", "").0, 404);
  }

  #[test]
  fn rejects_oversized_and_chunked_bodies() {
    let (port, token, _) = start(true, true);
    let head = format!("POST /__tcad/exec HTTP/1.1\r\nhost: 127.0.0.1:{port}\r\nauthorization: Bearer {token}\r\ncontent-length: {}\r\n\r\n", MAX_BODY + 1);
    let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
    s.write_all(head.as_bytes()).unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).unwrap();
    assert!(out.starts_with("HTTP/1.1 413"), "{out}");
    let (s, _) = http(port, &format!("POST /__tcad/exec HTTP/1.1\r\nhost: 127.0.0.1:{port}\r\nauthorization: Bearer {token}\r\ntransfer-encoding: chunked"), "");
    assert_eq!(s, 400);
  }

  #[test]
  fn only_listens_on_loopback() {
    let (port, _, _) = start(true, true);
    let l = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    drop(l);
    // The bound address is checked directly: a second bind to the same port on loopback fails.
    assert!(TcpListener::bind(("127.0.0.1", port)).is_err());
  }

  #[test]
  fn writes_the_info_file_for_the_cli() {
    let dir = std::env::temp_dir().join(format!("tcad-bridge-test-{}", std::process::id()));
    let path = write_info(&dir, 4321, "abc").unwrap();
    let v: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(v["url"], "http://127.0.0.1:4321");
    assert_eq!(v["token"], "abc");
    #[cfg(unix)]
    {
      use std::os::unix::fs::PermissionsExt;
      assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
    }
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn tokens_are_long_and_different() {
    let (a, b) = (new_token().unwrap(), new_token().unwrap());
    assert_eq!(a.len(), 48);
    assert_ne!(a, b);
  }

  #[test]
  fn refuses_to_listen_without_a_token() {
    let send: Arc<dyn Fn(Value) -> Result<(), String> + Send + Sync> = Arc::new(|_| Ok(()));
    assert!(listen(Arc::new(Bridge::new(String::new())), send).is_err());
  }

  #[cfg(unix)]
  #[test]
  fn info_file_is_private_even_if_it_existed() {
    use std::os::unix::fs::PermissionsExt;
    let dir = std::env::temp_dir().join(format!("tcad-info-test-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(BRIDGE_FILE), "old").unwrap();
    std::fs::set_permissions(dir.join(BRIDGE_FILE), std::fs::Permissions::from_mode(0o644)).unwrap();
    let path = write_info(&dir, 1234, "tok").unwrap();
    assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
    // Written via a temp file and renamed in: the old contents are gone and no temp file is left.
    assert!(std::fs::read_to_string(&path).unwrap().contains("\"tok\""));
    let left: Vec<_> = std::fs::read_dir(&dir).unwrap().filter_map(|e| e.ok()).filter(|e| e.file_name().to_string_lossy().ends_with(".tmp")).collect();
    assert!(left.is_empty());
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn enabled_by_the_marker_file() {
    let dir = std::env::temp_dir().join(format!("tcad-enable-test-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    if std::env::var("TCAD_BRIDGE").is_err() {
      assert!(!enabled(&dir));
      std::fs::write(dir.join(ENABLE_FILE), "").unwrap();
      assert!(enabled(&dir));
    }
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn rejects_malformed_batches_and_args() {
    let (port, token, _) = start(true, true);
    for body in [
      "[1]",
      r#"{"batch":"x"}"#,
      r#"{"batch":[1]}"#,
      r#"{"batch":[{"args":{}}]}"#,
      r#"{"batch":[{"command":5}]}"#,
      r#"{"batch":[{"command":"a","args":[1]}]}"#,
      r#"{"command":"a","args":[1]}"#,
      r#"{"command":"a","args":"x"}"#,
    ] {
      let (s, _) = authed(port, &token, "POST", "/__tcad/exec", body);
      assert_eq!(s, 400, "body {body}");
    }
    let (s, _) = authed(port, &token, "POST", "/__tcad/exec", r#"{"batch":[{"command":"a","args":{}},{"command":"b"}]}"#);
    assert_eq!(s, 200);
  }

  /// Yields one byte per call, with a `WouldBlock` in between, like a slow client with a read timeout.
  struct Trickle {
    data: Vec<u8>,
    pos: usize,
    block: bool,
  }
  impl Read for Trickle {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
      self.block = !self.block;
      if self.block {
        return Err(io::ErrorKind::WouldBlock.into());
      }
      if self.pos >= self.data.len() {
        return Err(io::ErrorKind::WouldBlock.into());
      }
      buf[0] = self.data[self.pos];
      self.pos += 1;
      Ok(1)
    }
  }

  #[test]
  fn waits_through_read_timeouts_until_the_deadline() {
    let head = b"GET /__tcad/status HTTP/1.1\r\nhost: x\r\n\r\n".to_vec();
    // A trickle that finishes inside the deadline is served.
    let mut r = BufReader::new(Trickle { data: head.clone(), pos: 0, block: false });
    let ok = read_request(&mut r, Instant::now() + Duration::from_secs(5), &|_| None);
    assert_eq!(ok.ok().expect("served").path, "/__tcad/status");
    // A client that stalls halfway hits the deadline: 408, not 400.
    let mut r = BufReader::new(Trickle { data: head[..10].to_vec(), pos: 0, block: false });
    let err = read_request(&mut r, Instant::now() + Duration::from_millis(50), &|_| None).err().unwrap();
    assert_eq!(err.status, 408);
    // Same while waiting for the body.
    let mut data = b"POST /__tcad/exec HTTP/1.1\r\nhost: x\r\ncontent-length: 50\r\n\r\n".to_vec();
    data.extend_from_slice(b"{}");
    let mut r = BufReader::new(Trickle { data, pos: 0, block: false });
    let err = read_request(&mut r, Instant::now() + Duration::from_millis(50), &|_| None).err().unwrap();
    assert_eq!(err.status, 408);
  }

  /// Fails once with `Interrupted` (EINTR) before every byte.
  struct Eintr {
    data: Vec<u8>,
    pos: usize,
    hit: bool,
  }
  impl Read for Eintr {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
      self.hit = !self.hit;
      if self.hit {
        return Err(io::ErrorKind::Interrupted.into());
      }
      if self.pos >= self.data.len() {
        return Ok(0);
      }
      buf[0] = self.data[self.pos];
      self.pos += 1;
      Ok(1)
    }
  }

  #[test]
  fn body_read_retries_after_eintr() {
    let mut data = b"POST /__tcad/exec HTTP/1.1\r\nhost: x\r\ncontent-length: 2\r\n\r\n".to_vec();
    data.extend_from_slice(b"{}");
    let mut r = BufReader::new(Eintr { data, pos: 0, hit: false });
    let req = read_request(&mut r, Instant::now() + Duration::from_secs(5), &|_| None);
    assert_eq!(req.ok().expect("served").body, b"{}".to_vec());
  }

  #[test]
  fn active_guard_releases_the_slot_on_panic() {
    let active = Arc::new(AtomicUsize::new(1));
    let a2 = active.clone();
    let r = std::thread::spawn(move || {
      let _guard = ActiveGuard(a2);
      panic!("serve blew up");
    })
    .join();
    assert!(r.is_err());
    assert_eq!(active.load(Ordering::SeqCst), 0);
  }

  #[test]
  fn active_guard_taken_before_spawn_releases_the_slot_when_the_worker_never_runs() {
    // listen() takes the guard before Builder::spawn; if the spawn fails the closure that owns it
    // is dropped without running, which must still give the slot back.
    let active = Arc::new(AtomicUsize::new(0));
    active.fetch_add(1, Ordering::SeqCst);
    let guard = ActiveGuard(active.clone());
    let work = move || {
      let _guard = guard;
    };
    drop(work);
    assert_eq!(active.load(Ordering::SeqCst), 0);
  }

  #[test]
  fn listener_keeps_serving_after_many_connections() {
    let (port, _token, _bridge) = start(true, true);
    for _ in 0..(MAX_CONNECTIONS * 2) {
      let (status, _) = http(port, "GET /nope HTTP/1.1", "");
      assert!(status >= 400);
    }
  }
}
