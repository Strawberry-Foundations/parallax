use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::Context;
use futures_util::{AsyncReadExt, AsyncWriteExt};
use parallax_core::{
    read_pty_frame, write_json_frame, write_pty_output_frame, PtyFrame, PtyOutputFrame, PtyResize,
    StreamOpenAck, MAX_CONTROL_FRAME_BYTES,
};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use tokio::sync::{broadcast, mpsc, watch};
use tracing::{debug, info, warn};
use uuid::Uuid;

use crate::policy::{TerminalMode, TerminalPolicy};

/// Cap in-memory replay buffer per detached PTY session at 128 KiB.
const MAX_SCROLLBACK_BYTES: usize = 128 * 1024;

/// Holds live PTY sessions that can survive transient WebSocket/yamux drops
/// so operators can seamlessly re-attach after a brief disconnect or page reload.
#[derive(Default)]
pub struct PtySessionRegistry {
    sessions: Mutex<HashMap<Uuid, Arc<ManagedPty>>>,
}

impl PtySessionRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    fn get(&self, id: Uuid) -> Option<Arc<ManagedPty>> {
        let map = self.sessions.lock().ok()?;
        map.get(&id).cloned()
    }

    fn insert(&self, id: Uuid, session: Arc<ManagedPty>) {
        if let Ok(mut map) = self.sessions.lock() {
            map.insert(id, session);
        }
    }

    fn remove(&self, id: Uuid) {
        if let Ok(mut map) = self.sessions.lock() {
            map.remove(&id);
        }
    }
}

struct ManagedPty {
    session_id: Uuid,
    in_tx: mpsc::Sender<PtyFrame>,
    out_tx: broadcast::Sender<PtyOutputFrame>,
    scrollback: Arc<Mutex<VecDeque<u8>>>,
    child_exited: Arc<AtomicBool>,
    attached_count: Arc<AtomicUsize>,
    terminate_tx: watch::Sender<bool>,
}

impl ManagedPty {
    fn snapshot_scrollback(&self) -> Vec<u8> {
        self.scrollback
            .lock()
            .map(|buf| buf.iter().copied().collect())
            .unwrap_or_default()
    }

    fn terminate(&self) {
        let _ = self.terminate_tx.send(true);
    }
}

fn default_shell() -> String {
    #[cfg(windows)]
    {
        std::env::var("COMSPEC").unwrap_or_else(|_| "powershell.exe".to_string())
    }
    #[cfg(not(windows))]
    {
        std::env::var("SHELL").unwrap_or_else(|_| {
            if std::path::Path::new("/bin/bash").exists() {
                "/bin/bash".to_string()
            } else {
                "/bin/sh".to_string()
            }
        })
    }
}

/// Checks via `termios` on Unix whether local echo is disabled on the PTY
/// (e.g. during `login`, `sudo`, `passwd`, `ssh`, or `mysql -p` password prompts).
#[cfg(unix)]
fn is_pty_echo_off(fd: Option<std::os::unix::io::RawFd>) -> bool {
    let Some(raw_fd) = fd else {
        return false;
    };
    let mut termios: libc::termios = unsafe { std::mem::zeroed() };
    let rc = unsafe { libc::tcgetattr(raw_fd, &mut termios) };
    if rc != 0 {
        return false;
    }
    (termios.c_lflag & libc::ECHO) == 0
}

#[cfg(not(unix))]
fn is_pty_echo_off(_fd: Option<i32>) -> bool {
    false
}

/// Sends SIGHUP to the child's process group on Unix so interactive programs like
/// `top`, `vim`, or subshells terminate cleanly without leaving orphan processes.
#[cfg(unix)]
fn terminate_process_group(pid: Option<u32>) {
    if let Some(p) = pid {
        let pgid = -(p as libc::pid_t);
        unsafe {
            libc::kill(pgid, libc::SIGHUP);
        }
    }
}

#[cfg(not(unix))]
fn terminate_process_group(_pid: Option<u32>) {}

fn is_valid_unix_username(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        && !name.starts_with('-')
}

fn build_pty_command(policy: &TerminalPolicy) -> anyhow::Result<CommandBuilder> {
    #[cfg(unix)]
    {
        let is_root = unsafe { libc::geteuid() == 0 };
        let default_path = std::env::var("PATH").unwrap_or_else(|_| {
            "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin".to_string()
        });

        if policy.mode == TerminalMode::Login {
            if is_root {
                let login_bin = if std::path::Path::new("/bin/login").exists() {
                    "/bin/login"
                } else if std::path::Path::new("/usr/bin/login").exists() {
                    "/usr/bin/login"
                } else {
                    anyhow::bail!(
                        "terminal.mode = 'login' requires /bin/login or /usr/bin/login on this host"
                    );
                };
                // Spawn `/bin/login` DIRECTLY (never wrapped in `/bin/sh -c`).
                // `portable-pty` calls `setsid()` + `TIOCSCTTY`, so `/bin/login` becomes
                // the true session leader of the PTY and `vhangup()` + PAM work reliably.
                let mut cmd = CommandBuilder::new(login_bin);
                cmd.env("TERM", "xterm-256color");
                cmd.env("PATH", &default_path);
                info!(mode = "login", bin = login_bin, "spawning interactive OS login prompt");
                return Ok(cmd);
            } else {
                let shell = policy.shell.clone().unwrap_or_else(default_shell);
                let mut cmd = CommandBuilder::new(&shell);
                cmd.env("TERM", "xterm-256color");
                cmd.env("PATH", &default_path);
                info!(
                    mode = "login-unprivileged-fallback",
                    shell = %shell,
                    "agent is non-root; spawning unprivileged user shell"
                );
                return Ok(cmd);
            }
        }

        if policy.mode == TerminalMode::User {
            let username = policy.user.as_deref().map(str::trim).unwrap_or("");
            if !is_valid_unix_username(username) {
                anyhow::bail!(
                    "terminal.mode is 'user' in local policy but no valid terminal.user is configured"
                );
            }
            if is_root {
                let runuser_bin = if std::path::Path::new("/sbin/runuser").exists() {
                    Some("/sbin/runuser")
                } else if std::path::Path::new("/usr/sbin/runuser").exists() {
                    Some("/usr/sbin/runuser")
                } else {
                    None
                };
                let mut cmd = if let Some(bin) = runuser_bin {
                    let mut c = CommandBuilder::new(bin);
                    c.arg("-l");
                    c.arg(username);
                    if let Some(sh) = policy.shell.as_deref().filter(|s| !s.trim().is_empty()) {
                        c.arg("-s");
                        c.arg(sh);
                    }
                    c
                } else {
                    let mut c = CommandBuilder::new("su");
                    c.arg("-");
                    c.arg(username);
                    if let Some(sh) = policy.shell.as_deref().filter(|s| !s.trim().is_empty()) {
                        c.arg("-s");
                        c.arg(sh);
                    }
                    c
                };
                cmd.env("TERM", "xterm-256color");
                cmd.env("PATH", &default_path);
                info!(mode = "user", user = %username, "spawning login shell as non-root user");
                return Ok(cmd);
            } else {
                let current_user = std::env::var("USER").unwrap_or_default();
                if current_user == username {
                    let shell = policy.shell.clone().unwrap_or_else(default_shell);
                    let mut cmd = CommandBuilder::new(&shell);
                    cmd.env("TERM", "xterm-256color");
                    cmd.env("PATH", &default_path);
                    return Ok(cmd);
                }
                let mut cmd = CommandBuilder::new("su");
                cmd.arg("-");
                cmd.arg(username);
                cmd.env("TERM", "xterm-256color");
                cmd.env("PATH", &default_path);
                info!(mode = "user", user = %username, "spawning su prompt for target user");
                return Ok(cmd);
            }
        }
    }

    let shell = policy.shell.clone().unwrap_or_else(default_shell);
    let mut cmd = CommandBuilder::new(&shell);
    cmd.env("TERM", "xterm-256color");
    info!(mode = %policy.mode.as_str(), shell = %shell, "spawning direct PTY shell");
    Ok(cmd)
}

#[cfg(unix)]
fn is_transient_pty_eio(err: &std::io::Error) -> bool {
    err.raw_os_error() == Some(libc::EIO)
}

#[cfg(not(unix))]
fn is_transient_pty_eio(_err: &std::io::Error) -> bool {
    false
}

fn spawn_managed_pty(
    session_id: Uuid,
    cols: u16,
    rows: u16,
    policy: &TerminalPolicy,
    registry: Arc<PtySessionRegistry>,
) -> anyhow::Result<Arc<ManagedPty>> {
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .context("failed to open native PTY")?;

    let cmd = build_pty_command(policy)?;
    let mut child = pair
        .slave
        .spawn_command(cmd)
        .context("failed to spawn PTY command")?;
    drop(pair.slave);

    #[cfg(unix)]
    let master_fd = pair.master.as_raw_fd();
    #[cfg(not(unix))]
    let master_fd: Option<i32> = None;

    let child_pid = child.process_id();
    let mut child_killer = child.clone_killer();
    let mut pty_reader = pair
        .master
        .try_clone_reader()
        .context("failed to clone PTY reader")?;
    let mut pty_writer = pair
        .master
        .take_writer()
        .context("failed to take PTY writer")?;
    let master = pair.master;

    let (in_tx, mut in_rx) = mpsc::channel::<PtyFrame>(128);
    let (out_tx, _) = broadcast::channel::<PtyOutputFrame>(256);
    let (terminate_tx, mut terminate_rx) = watch::channel(false);

    let scrollback = Arc::new(Mutex::new(VecDeque::with_capacity(16 * 1024)));
    let child_exited = Arc::new(AtomicBool::new(false));
    let attached_count = Arc::new(AtomicUsize::new(0));

    let managed = Arc::new(ManagedPty {
        session_id,
        in_tx,
        out_tx: out_tx.clone(),
        scrollback: scrollback.clone(),
        child_exited: child_exited.clone(),
        attached_count,
        terminate_tx: terminate_tx.clone(),
    });

    info!(
        session_id = %session_id,
        mode = %policy.mode.as_str(),
        cols,
        rows,
        pid = ?child_pid,
        "PTY session started"
    );

    let child_exited_wait = child_exited.clone();
    let terminate_tx_wait = terminate_tx.clone();
    let wait_task = tokio::task::spawn_blocking(move || {
        let _ = child.wait();
        child_exited_wait.store(true, Ordering::Release);
        let _ = terminate_tx_wait.send(true);
    });

    // Blocking task 1: read PTY stdout -> ring buffer (non-sensitive only) + broadcast
    let child_exited_reader = child_exited.clone();
    let scrollback_reader = scrollback.clone();
    let out_tx_reader = out_tx.clone();
    let reader_task = tokio::task::spawn_blocking(move || {
        let mut buf = [0u8; 4096];
        let mut consecutive_eio: u32 = 0;
        loop {
            match pty_reader.read(&mut buf) {
                Ok(0) => {
                    if !child_exited_reader.load(Ordering::Acquire) && consecutive_eio < 40 {
                        consecutive_eio += 1;
                        std::thread::sleep(Duration::from_millis(25));
                        continue;
                    }
                    break;
                }
                Ok(n) => {
                    consecutive_eio = 0;
                    let data = buf[..n].to_vec();
                    let sensitive = is_pty_echo_off(master_fd);
                    if !sensitive {
                        if let Ok(mut sb) = scrollback_reader.lock() {
                            for &b in &data {
                                if sb.len() >= MAX_SCROLLBACK_BYTES {
                                    sb.pop_front();
                                }
                                sb.push_back(b);
                            }
                        }
                    }
                    let frame = if sensitive {
                        PtyOutputFrame::SensitiveOutput(data)
                    } else {
                        PtyOutputFrame::Output(data)
                    };
                    let _ = out_tx_reader.send(frame);
                }
                Err(err) if is_transient_pty_eio(&err) => {
                    if !child_exited_reader.load(Ordering::Acquire) && consecutive_eio < 40 {
                        consecutive_eio += 1;
                        std::thread::sleep(Duration::from_millis(25));
                        continue;
                    }
                    break;
                }
                Err(_) => break,
            }
        }
    });

    // Blocking task 2: forward stdin/resize to PTY master
    let writer_task = tokio::task::spawn_blocking(move || {
        while let Some(frame) = in_rx.blocking_recv() {
            match frame {
                PtyFrame::Data(bytes) => {
                    if pty_writer.write_all(&bytes).is_err() {
                        break;
                    }
                    let _ = pty_writer.flush();
                }
                PtyFrame::Resize(resize) => {
                    let _ = master.resize(PtySize {
                        rows: resize.rows.max(5),
                        cols: resize.cols.max(20),
                        pixel_width: 0,
                        pixel_height: 0,
                    });
                }
                PtyFrame::Terminate => break,
            }
        }
    });

    // Supervisor task: waits for termination signal or child exit, then reaps cleanly.
    tokio::spawn(async move {
        let _ = terminate_rx.wait_for(|&v| v).await;
        registry.remove(session_id);
        terminate_process_group(child_pid);
        let _ = child_killer.kill();
        let _ = wait_task.await;
        let _ = reader_task.await;
        let _ = writer_task.await;
        debug!(session_id = %session_id, pid = ?child_pid, "PTY session and child process group cleaned up");
    });

    Ok(managed)
}

pub async fn handle_pty_stream(
    mut stream: yamux::Stream,
    cols: u16,
    rows: u16,
    session_id_opt: Option<Uuid>,
    policy: &TerminalPolicy,
    registry: Arc<PtySessionRegistry>,
) {
    if !policy.enabled {
        warn!("rejected PTY session: disabled by local agent policy");
        let _ = write_json_frame(
            &mut stream,
            &StreamOpenAck::Error {
                message: "Remote terminal is disabled by this client's local policy (/etc/parallax/policy.toml)."
                    .to_string(),
            },
            MAX_CONTROL_FRAME_BYTES,
        )
        .await;
        return;
    }

    let cols = cols.max(20);
    let rows = rows.max(5);
    let session_id = session_id_opt.unwrap_or_else(Uuid::new_v4);

    let (managed, resumed) = if let Some(existing) = registry.get(session_id) {
        if !existing.child_exited.load(Ordering::Acquire) {
            info!(session_id = %session_id, "re-attaching to detached PTY session");
            (existing, true)
        } else {
            registry.remove(session_id);
            match spawn_managed_pty(session_id, cols, rows, policy, registry.clone()) {
                Ok(m) => {
                    if policy.detach_timeout_secs > 0 {
                        registry.insert(session_id, m.clone());
                    }
                    (m, false)
                }
                Err(err) => {
                    warn!("failed to start PTY session: {err:#}");
                    let _ = write_json_frame(
                        &mut stream,
                        &StreamOpenAck::Error {
                            message: format!("{err:#}"),
                        },
                        MAX_CONTROL_FRAME_BYTES,
                    )
                    .await;
                    return;
                }
            }
        }
    } else {
        match spawn_managed_pty(session_id, cols, rows, policy, registry.clone()) {
            Ok(m) => {
                if policy.detach_timeout_secs > 0 {
                    registry.insert(session_id, m.clone());
                }
                (m, false)
            }
            Err(err) => {
                warn!("failed to start PTY session: {err:#}");
                let _ = write_json_frame(
                    &mut stream,
                    &StreamOpenAck::Error {
                        message: format!("{err:#}"),
                    },
                    MAX_CONTROL_FRAME_BYTES,
                )
                .await;
                return;
            }
        }
    };

    if let Err(err) =
        write_json_frame(&mut stream, &StreamOpenAck::Ok, MAX_CONTROL_FRAME_BYTES).await
    {
        warn!("failed to send PTY StreamOpenAck: {err}");
        if !resumed {
            managed.terminate();
        }
        return;
    }

    managed.attached_count.fetch_add(1, Ordering::AcqRel);
    let mut out_rx = managed.out_tx.subscribe();
    let mut term_rx = managed.terminate_tx.subscribe();
    let (mut yamux_read, mut yamux_write) = stream.split();

    if resumed {
        let replay = managed.snapshot_scrollback();
        if !replay.is_empty() {
            let _ = write_pty_output_frame(&mut yamux_write, &PtyOutputFrame::Output(replay)).await;
        }
        let _ = managed
            .in_tx
            .send(PtyFrame::Resize(PtyResize { cols, rows }))
            .await;
    }

    let explicit_terminate = Arc::new(AtomicBool::new(false));
    let explicit_term_in = explicit_terminate.clone();
    let in_tx = managed.in_tx.clone();

    let pump_out = async {
        loop {
            tokio::select! {
                res = out_rx.recv() => {
                    match res {
                        Ok(frame) => {
                            if write_pty_output_frame(&mut yamux_write, &frame).await.is_err() {
                                break;
                            }
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(broadcast::error::RecvError::Closed) => break,
                    }
                }
                _ = term_rx.changed() => {
                    if *term_rx.borrow() {
                        break;
                    }
                }
            }
        }
        let _ = yamux_write.close().await;
    };

    let pump_in = async {
        loop {
            match read_pty_frame(&mut yamux_read).await {
                Ok(Some(PtyFrame::Terminate)) => {
                    explicit_term_in.store(true, Ordering::Release);
                    let _ = in_tx.send(PtyFrame::Terminate).await;
                    break;
                }
                Ok(Some(frame)) => {
                    if in_tx.send(frame).await.is_err() {
                        break;
                    }
                }
                Ok(None) | Err(_) => break,
            }
        }
    };

    tokio::select! {
        _ = pump_out => {}
        _ = pump_in => {}
    }

    let remaining = managed
        .attached_count
        .fetch_sub(1, Ordering::AcqRel)
        .saturating_sub(1);

    let should_kill_now = explicit_terminate.load(Ordering::Acquire)
        || managed.child_exited.load(Ordering::Acquire)
        || policy.detach_timeout_secs == 0;

    if should_kill_now {
        registry.remove(session_id);
        managed.terminate();
    } else if remaining == 0 {
        let timeout_secs = policy.detach_timeout_secs;
        let managed_watch = managed.clone();
        let registry_watch = registry.clone();
        info!(
            session_id = %session_id,
            timeout_secs,
            "PTY client disconnected; keeping session detached for reconnect"
        );
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(timeout_secs)).await;
            if managed_watch.attached_count.load(Ordering::Acquire) == 0
                && !managed_watch.child_exited.load(Ordering::Acquire)
            {
                info!(
                    session_id = %managed_watch.session_id,
                    "detached PTY session expired; terminating"
                );
                registry_watch.remove(managed_watch.session_id);
                managed_watch.terminate();
            }
        });
    }
}
