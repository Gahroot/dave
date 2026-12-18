//! Supervises the bundled Node server: port selection, spawn in its own
//! process group, health polling, crash detection and graceful shutdown.
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::paths;

pub const PREFERRED_PORT: u16 = 4317;
const HEALTH_TIMEOUT: Duration = Duration::from_secs(30);
const STOP_GRACE: Duration = Duration::from_secs(8);
const LOG_CAP: u64 = 5 * 1024 * 1024;
const PASSTHROUGH_ENV: [&str; 3] = ["PCC_HOME", "PCC_MOBILE_PORT", "DAVE_AGENT_COMMAND"];
/// Port probed for an already-running DAVE (the login service, `docs/service.md`).
/// Tests never probe the real 4317; they call `attach` with an ephemeral port.
const ATTACH_PORT: Option<u16> = if cfg!(test) { None } else { Some(PREFERRED_PORT) };
const ATTACH_POLL: Duration = Duration::from_millis(if cfg!(test) { 50 } else { 2000 });
const ATTACH_MISSES: u32 = 5;

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "phase", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Status {
    Starting { port: u16 },
    Running { port: u16, url: String },
    Failed { message: String, log_tail: String, log_path: String, crashed: bool },
}

struct Inner {
    child: Option<Child>,
    generation: u64,
    port: u16,
    status: Status,
    log_offset: u64,
}

/// Cheaply clonable handle to the supervisor state.
#[derive(Clone)]
pub struct Supervisor {
    inner: Arc<Mutex<Inner>>,
    resource_dir: PathBuf,
    node: Option<PathBuf>,
    log_path: PathBuf,
    shell_path: Arc<OnceLock<String>>,
}

/// Events for the UI layer (navigation), delivered from background threads.
pub enum Event {
    Healthy(u16),
    Failed,
}

impl Supervisor {
    pub fn new(resource_dir: PathBuf) -> Self {
        Self::with_runtime(resource_dir, None, Self::default_log_path())
    }

    /// `node` overrides the bundled runtime (tests); `log_path` is the server log.
    pub fn with_runtime(resource_dir: PathBuf, node: Option<PathBuf>, log_path: PathBuf) -> Self {
        Self {
            inner: Arc::new(Mutex::new(Inner {
                child: None,
                generation: 0,
                port: 0,
                status: Status::Starting { port: 0 },
                log_offset: 0,
            })),
            resource_dir,
            node,
            log_path,
            shell_path: Arc::new(OnceLock::new()),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn status(&self) -> Status {
        self.lock().status.clone()
    }

    pub fn port(&self) -> u16 {
        self.lock().port
    }

    pub fn default_log_path() -> PathBuf {
        paths::log_dir().join("server.log")
    }

    /// (Re)start the server; `notify` runs on a background thread when the
    /// server becomes healthy or fails (early exit, timeout, later crash).
    pub fn start(&self, notify: impl Fn(Event) + Send + 'static) {
        self.stop();
        if let Some(port) = ATTACH_PORT.filter(|&p| serves_app_home(p, &app_home())) {
            self.attach(port, notify);
            return;
        }
        let port = pick_port();
        let generation = {
            let mut g = self.lock();
            g.generation += 1;
            g.port = port;
            g.status = Status::Starting { port };
            g.generation
        };
        match self.spawn(port) {
            Ok((child, offset)) => {
                let mut g = self.lock();
                g.child = Some(child);
                g.log_offset = offset;
            }
            Err(message) => {
                self.fail(generation, message, false);
                notify(Event::Failed);
                return;
            }
        }
        let this = self.clone();
        std::thread::spawn(move || this.watch(generation, port, notify));
    }

    fn spawn(&self, port: u16) -> Result<(Child, u64), String> {
        let (mut log, offset) = open_log(&self.log_path)?;
        self.lock().log_offset = offset;
        // Pre-spawn failures go in the log too, so the error page always has a tail.
        let precheck = self.precheck().inspect_err(|m| {
            let _ = writeln!(log, "{m}");
        });
        let (node, server_dir, entry) = precheck?;
        let err = log.try_clone().map_err(|e| format!("log clone: {e}"))?;
        let mut cmd = Command::new(node);
        cmd.arg("--experimental-strip-types")
            .arg(&entry)
            .current_dir(&server_dir)
            .env("PORT", port.to_string())
            .env("NODE_ENV", "production")
            .env("PATH", self.shell_path.get_or_init(paths::cached_login_shell_path))
            .stdin(Stdio::null())
            .stdout(log)
            .stderr(err)
            .process_group(0);
        // The rest of the environment (HOME, PCC_HOME, PCC_MOBILE_PORT,
        // DAVE_AGENT_COMMAND, ...) is inherited unchanged; make that explicit.
        for key in PASSTHROUGH_ENV {
            if let Some(v) = std::env::var_os(key) {
                cmd.env(key, v);
            }
        }
        let child = cmd.spawn().map_err(|e| format!("failed to spawn node: {e}"))?;
        Ok((child, offset))
    }

    fn precheck(&self) -> Result<(PathBuf, PathBuf, PathBuf), String> {
        let node = match &self.node {
            Some(n) => n.clone(),
            None => paths::bundled_node()?,
        };
        let server_dir = self.resource_dir.join("server");
        let entry = server_dir.join("src/server/index.ts");
        if !entry.is_file() {
            return Err(format!("server entry not found at {}", entry.display()));
        }
        // A copy that lost node_modules (e.g. a Finder/iCloud copy of the .app) can never start.
        let modules = server_dir.join("node_modules");
        if !modules.is_dir() {
            return Err(format!(
                "the app bundle is incomplete: {} is missing. Delete this copy of DAVE.app and reinstall it (copy with `ditto`, not Finder).",
                modules.display()
            ));
        }
        Ok((node, server_dir, entry))
    }

    fn watch(&self, generation: u64, port: u16, notify: impl Fn(Event)) {
        let deadline = Instant::now() + HEALTH_TIMEOUT;
        let mut healthy = false;
        loop {
            std::thread::sleep(Duration::from_millis(50));
            let exited = {
                let mut g = self.lock();
                if g.generation != generation {
                    return;
                }
                match g.child.as_mut().map(|c| c.try_wait()) {
                    Some(Ok(None)) => None,
                    Some(Ok(Some(st))) => Some(format!("server exited ({st})")),
                    Some(Err(e)) => Some(format!("server wait failed: {e}")),
                    None => Some("server is not running".into()),
                }
            };
            if let Some(message) = exited {
                let msg = if healthy { format!("The DAVE server stopped unexpectedly: {message}") } else { message };
                self.fail(generation, msg, healthy);
                notify(Event::Failed);
                return;
            }
            if healthy {
                continue;
            }
            if health_ok(port) {
                healthy = true;
                {
                    let mut g = self.lock();
                    if g.generation != generation {
                        return;
                    }
                    g.status = Status::Running { port, url: server_url(port) };
                }
                notify(Event::Healthy(port));
            } else if Instant::now() > deadline {
                self.stop();
                self.fail(generation, format!("server did not become healthy within {}s", HEALTH_TIMEOUT.as_secs()), false);
                notify(Event::Failed);
                return;
            }
        }
    }

    fn fail(&self, generation: u64, message: String, crashed: bool) {
        let mut g = self.lock();
        if g.generation != generation {
            return;
        }
        g.child = None;
        let log_path = self.log_path.clone();
        g.status = Status::Failed {
            message,
            log_tail: log_tail(&log_path, g.log_offset, 40),
            log_path: log_path.display().to_string(),
            crashed,
        };
    }

    /// SIGTERM the child's process group, wait up to 8 s, then SIGKILL.
    pub fn stop(&self) {
        let child = {
            let mut g = self.lock();
            g.generation += 1; // invalidate watchers
            g.child.take()
        };
        let Some(mut child) = child else { return };
        let pgid = child.id() as libc::pid_t;
        signal_group(pgid, libc::SIGTERM);
        let deadline = Instant::now() + STOP_GRACE;
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
                _ => {
                    signal_group(pgid, libc::SIGKILL);
                    let _ = child.wait();
                    break;
                }
            }
        }
        // Reap any stragglers still in the group (e.g. grandchildren).
        signal_group(pgid, libc::SIGKILL);
    }
}

fn signal_group(pgid: libc::pid_t, sig: libc::c_int) {
    if pgid > 1 {
        // SAFETY: kill(2) with a negative pid signals our own child's process group.
        unsafe {
            libc::kill(-pgid, sig);
        }
    }
}

pub fn server_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}/")
}

/// 4317 if free, otherwise an OS-assigned free loopback port.
pub fn pick_port() -> u16 {
    if TcpListener::bind((Ipv4Addr::LOCALHOST, PREFERRED_PORT)).is_ok() {
        return PREFERRED_PORT;
    }
    TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .and_then(|l| l.local_addr())
        .map(|a| a.port())
        .unwrap_or(PREFERRED_PORT)
}

fn health_ok(port: u16) -> bool {
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_millis(500)) else { return false };
    let _ = s.set_read_timeout(Some(Duration::from_secs(2)));
    let _ = s.set_write_timeout(Some(Duration::from_secs(2)));
    let req = format!("GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    if s.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut buf = [0u8; 64];
    let n = s.read(&mut buf).unwrap_or(0);
    let head = String::from_utf8_lossy(&buf[..n]);
    head.starts_with("HTTP/1.1 200") || head.starts_with("HTTP/1.0 200")
}

/// Opens server.log for appending, truncating it first when over the cap.
/// Returns the file and the offset where this run's output begins.
fn open_log(path: &Path) -> Result<(File, u64), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    }
    if std::fs::metadata(path).map(|m| m.len() > LOG_CAP).unwrap_or(false) {
        let _ = std::fs::rename(path, path.with_extension("log.1"));
    }
    let mut f = OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| format!("open {}: {e}", path.display()))?;
    let _ = writeln!(f, "\n--- DAVE desktop: starting server ---");
    let offset = f.seek(SeekFrom::End(0)).unwrap_or(0);
    Ok((f, offset))
}

fn log_tail(path: &Path, from: u64, lines: usize) -> String {
    let Ok(mut f) = File::open(path) else { return String::new() };
    let _ = f.seek(SeekFrom::Start(from));
    let mut s = String::new();
    let _ = f.take(LOG_CAP).read_to_string(&mut s);
    let all: Vec<&str> = s.lines().collect();
    all[all.len().saturating_sub(lines)..].join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::mpsc;

    fn fixture(name: &str, with_modules: bool, node_script: &str) -> (Supervisor, PathBuf) {
        let root = std::env::temp_dir().join(format!("dave-sup-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let server = root.join("res/server");
        std::fs::create_dir_all(server.join("src/server")).unwrap();
        std::fs::write(server.join("src/server/index.ts"), "").unwrap();
        if with_modules {
            std::fs::create_dir_all(server.join("node_modules")).unwrap();
        }
        let node = root.join("fake-node");
        std::fs::write(&node, node_script).unwrap();
        std::fs::set_permissions(&node, std::fs::Permissions::from_mode(0o755)).unwrap();
        let log = root.join("logs/server.log");
        (Supervisor::with_runtime(root.join("res"), Some(node), log.clone()), log)
    }

    fn wait_failed(sup: &Supervisor, rx: &mpsc::Receiver<bool>) -> Status {
        assert_eq!(rx.recv_timeout(Duration::from_secs(10)), Ok(false), "expected a Failed event");
        sup.status()
    }

    fn start(sup: &Supervisor) -> mpsc::Receiver<bool> {
        let (tx, rx) = mpsc::channel();
        sup.start(move |e| {
            let _ = tx.send(matches!(e, Event::Healthy(_)));
        });
        rx
    }

    #[test]
    fn server_exiting_before_healthy_reports_failed_with_log_tail() {
        let (sup, log) = fixture("exit", true, "#!/bin/sh\necho \"Cannot find package 'fastify'\" >&2\nexit 1\n");
        let rx = start(&sup);
        let status = wait_failed(&sup, &rx);
        let Status::Failed { message, log_tail, log_path, crashed } = &status else { panic!("not failed: {status:?}") };
        assert!(message.contains("exited"), "{message}");
        assert!(log_tail.contains("Cannot find package 'fastify'"), "{log_tail}");
        assert_eq!(log_path, &log.display().to_string());
        assert!(!crashed);
        // The loading page reads camelCase keys.
        let json = serde_json::to_value(&status).unwrap();
        assert_eq!(json["phase"], "failed");
        assert!(json.get("logTail").is_some() && json.get("logPath").is_some(), "{json}");
    }

    #[test]
    fn missing_node_modules_fails_fast_without_spawning() {
        let (sup, _) = fixture("nomods", false, "#!/bin/sh\nsleep 30\n");
        let started = Instant::now();
        let rx = start(&sup);
        let status = wait_failed(&sup, &rx);
        assert!(started.elapsed() < Duration::from_secs(5));
        let Status::Failed { message, .. } = status else { panic!("not failed") };
        assert!(message.contains("node_modules"), "{message}");
        let Status::Failed { log_tail, .. } = sup.status() else { panic!() };
        assert!(log_tail.contains("node_modules"), "{log_tail}");
    }
}

impl Supervisor {
    /// Uses a healthy DAVE server that someone else runs (the login service)
    /// instead of spawning a second one. Nothing is owned, so `stop` (quit)
    /// never signals it. If it stops answering, the window shows the error
    /// page; Retry attaches again or starts the app's own server.
    pub fn attach(&self, port: u16, notify: impl Fn(Event) + Send + 'static) {
        let generation = {
            let mut g = self.lock();
            g.generation += 1;
            g.child = None;
            g.port = port;
            g.status = Status::Running { port, url: server_url(port) };
            g.generation
        };
        notify(Event::Healthy(port));
        let this = self.clone();
        std::thread::spawn(move || {
            let mut misses = 0;
            loop {
                std::thread::sleep(ATTACH_POLL);
                if this.lock().generation != generation {
                    return;
                }
                misses = if health_ok(port) { 0 } else { misses + 1 };
                if misses < ATTACH_MISSES {
                    continue;
                }
                {
                    let mut g = this.lock();
                    if g.generation != generation {
                        return;
                    }
                    let log = service_log_path();
                    g.status = Status::Failed {
                        message: format!("The DAVE service on port {port} stopped answering."),
                        log_tail: log_tail(&log, std::fs::metadata(&log).map(|m| m.len().saturating_sub(64 * 1024)).unwrap_or(0), 40),
                        log_path: log.display().to_string(),
                        crashed: true,
                    };
                }
                notify(Event::Failed);
                return;
            }
        });
    }
}

/// The server's app home, resolved like `sourcePaths()` (src/shared/paths.ts).
fn app_home() -> PathBuf {
    match std::env::var_os("PCC_HOME") {
        Some(home) => PathBuf::from(home),
        None => std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default().join(".portfolio-command-center"),
    }
}

/// Where the login service writes its output (`scripts/service.ts`).
fn service_log_path() -> PathBuf {
    app_home().join("logs/server.log")
}

/// True when a DAVE server answers `GET /api/health` on this loopback port
/// with `ok: true` and the same app home, i.e. it is safe to share.
fn serves_app_home(port: u16, home: &Path) -> bool {
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_millis(500)) else { return false };
    let _ = s.set_read_timeout(Some(Duration::from_secs(2)));
    let _ = s.set_write_timeout(Some(Duration::from_secs(2)));
    let req = format!("GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    if s.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut raw = Vec::new();
    let _ = s.take(16 * 1024).read_to_end(&mut raw);
    let text = String::from_utf8_lossy(&raw);
    let Some((head, body)) = text.split_once("\r\n\r\n") else { return false };
    if !(head.starts_with("HTTP/1.1 200") || head.starts_with("HTTP/1.0 200")) {
        return false;
    }
    let Ok(json) = serde_json::from_str::<serde_json::Value>(body.trim()) else { return false };
    json["ok"] == serde_json::Value::Bool(true) && json["appHome"].as_str().is_some_and(|h| Path::new(h) == home)
}

#[cfg(test)]
mod attach_tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc;

    /// A fake `/api/health` on an ephemeral loopback port (never 4317).
    fn fake_health(status: &'static str, body: String) -> (u16, Arc<AtomicBool>) {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();
        let down = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&down);
        std::thread::spawn(move || loop {
            if flag.load(Ordering::SeqCst) {
                return; // dropping the listener refuses further connections
            }
            match listener.accept() {
                Ok((mut s, _)) => {
                    let _ = s.set_nonblocking(false);
                    let mut buf = [0u8; 1024];
                    let _ = s.read(&mut buf);
                    let resp = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = s.write_all(resp.as_bytes());
                }
                Err(_) => std::thread::sleep(Duration::from_millis(5)),
            }
        });
        (port, down)
    }

    fn health_body(home: &str) -> String {
        serde_json::json!({ "ok": true, "appHome": home }).to_string()
    }

    #[test]
    fn shares_only_a_healthy_server_with_the_same_app_home() {
        let (port, _down) = fake_health("200 OK", health_body("/Users/me/.portfolio-command-center"));
        assert!(serves_app_home(port, Path::new("/Users/me/.portfolio-command-center")));
        assert!(serves_app_home(port, Path::new("/Users/me/.portfolio-command-center/")));
        assert!(!serves_app_home(port, Path::new("/Users/other/.portfolio-command-center")));
        let (bad, _d2) = fake_health("500 Internal Server Error", health_body("/Users/me/.portfolio-command-center"));
        assert!(!serves_app_home(bad, Path::new("/Users/me/.portfolio-command-center")));
        let (not_ok, _d3) = fake_health("200 OK", r#"{"ok":false,"appHome":"/h"}"#.into());
        assert!(!serves_app_home(not_ok, Path::new("/h")));
        let closed = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
        assert!(!serves_app_home(closed, Path::new("/h")));
        assert_eq!(ATTACH_PORT, None, "tests must never probe the real port");
    }

    #[test]
    fn attaching_never_stops_the_shared_server_and_reports_when_it_goes_away() {
        let (port, down) = fake_health("200 OK", health_body("/h"));
        let sup = Supervisor::new(std::env::temp_dir().join("dave-attach-none"));
        let (tx, rx) = mpsc::channel();
        sup.attach(port, move |e| {
            let _ = tx.send(match e {
                Event::Healthy(p) => Some(p),
                Event::Failed => None,
            });
        });
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)), Ok(Some(port)));
        assert!(matches!(sup.status(), Status::Running { port: p, .. } if p == port));
        assert_eq!(sup.port(), port);
        // Quit while attached: nothing is signalled, the shared server keeps answering.
        sup.stop();
        assert!(serves_app_home(port, Path::new("/h")));
        // Re-attach, then the shared server disappears: the window is told.
        let (tx, rx) = mpsc::channel();
        sup.attach(port, move |e| {
            let _ = tx.send(matches!(e, Event::Healthy(_)));
        });
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)), Ok(true));
        down.store(true, Ordering::SeqCst);
        assert_eq!(rx.recv_timeout(Duration::from_secs(10)), Ok(false));
        let Status::Failed { message, crashed, .. } = sup.status() else { panic!("not failed") };
        assert!(message.contains("stopped answering"), "{message}");
        assert!(crashed);
    }
}
