use std::io::{Read, Write};

use anyhow::Context;
use futures_util::{AsyncReadExt, AsyncWriteExt};
use parallax_core::{
    read_pty_frame, write_json_frame, write_pty_output_frame, PtyFrame, PtyOutputFrame,
    StreamOpenAck, MAX_CONTROL_FRAME_BYTES,
};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use tokio::sync::mpsc;
use tracing::{debug, info, warn};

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
/// (e.g. during `sudo`, `passwd`, `ssh`, or `mysql -p` password prompts).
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

fn build_pty_command(
    shell_override: Option<String>,
    mode: Option<String>,
    target_user: Option<String>,
) -> anyhow::Result<CommandBuilder> {
    let mode_norm = mode
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("login")
        .to_ascii_lowercase();

    #[cfg(unix)]
    {
        let is_root = unsafe { libc::geteuid() == 0 };
        let default_path = std::env::var("PATH").unwrap_or_else(|_| {
            "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin".to_string()
        });

        if mode_norm == "login" {
            if is_root {
                let login_bin = if std::path::Path::new("/bin/login").exists() {
                    "/bin/login"
                } else if std::path::Path::new("/usr/bin/login").exists() {
                    "/usr/bin/login"
                } else {
                    "login"
                };
                // Run /bin/login inside a thin sh wrapper so that if PAM/utmp rejects
                // /bin/login (e.g. inside LXC/Docker containers), it gracefully falls back
                // to an interactive `su -` username/password prompt instead of dropping the terminal.
                let mut cmd = CommandBuilder::new("/bin/sh");
                cmd.arg("-c");
                cmd.arg(format!(
                    r#"{login_bin}; RC=$?; if [ $RC -ne 0 ]; then printf "\r\nLogin: "; read -r U && [ -n "$U" ] && exec su - "$U"; fi"#
                ));
                cmd.env("TERM", "xterm-256color");
                cmd.env("PATH", &default_path);
                info!(mode = "login", bin = login_bin, "spawning interactive OS login prompt");
                return Ok(cmd);
            } else {
                // Agent is already running as an unprivileged user (not root);
                // `/bin/login` requires root, so start the unprivileged user's shell.
                let shell = shell_override.unwrap_or_else(default_shell);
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

        if mode_norm == "user" {
            let username = target_user
                .as_deref()
                .map(str::trim)
                .unwrap_or("");
            if !is_valid_unix_username(username) {
                anyhow::bail!(
                    "terminal_mode is 'user' but no valid terminal_user is configured for this device"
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
                    if let Some(sh) = shell_override.as_deref().filter(|s| !s.trim().is_empty()) {
                        c.arg("-s");
                        c.arg(sh);
                    }
                    c
                } else {
                    let mut c = CommandBuilder::new("su");
                    c.arg("-");
                    c.arg(username);
                    if let Some(sh) = shell_override.as_deref().filter(|s| !s.trim().is_empty()) {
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
                // Non-root agent: if target matches current user, spawn shell directly, else `su - <user>`
                let current_user = std::env::var("USER").unwrap_or_default();
                if current_user == username {
                    let shell = shell_override.unwrap_or_else(default_shell);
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

    // Mode "root" (direct shell) or Windows fallback
    let shell = shell_override.unwrap_or_else(default_shell);
    let mut cmd = CommandBuilder::new(&shell);
    cmd.env("TERM", "xterm-256color");
    info!(mode = %mode_norm, shell = %shell, "spawning direct PTY shell");
    Ok(cmd)
}

pub async fn handle_pty_stream(
    mut stream: yamux::Stream,
    cols: u16,
    rows: u16,
    shell_override: Option<String>,
    mode: Option<String>,
    target_user: Option<String>,
) {
    let cols = cols.max(20);
    let rows = rows.max(5);

    let spawn_result = (|| -> anyhow::Result<_> {
        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .context("failed to open native PTY")?;

        let cmd = build_pty_command(shell_override, mode, target_user)?;
        let child = pair
            .slave
            .spawn_command(cmd)
            .context("failed to spawn PTY command")?;
        drop(pair.slave);

        #[cfg(unix)]
        let master_fd = pair.master.as_raw_fd();
        #[cfg(not(unix))]
        let master_fd: Option<i32> = None;

        let child_pid = child.process_id();

        let reader = pair
            .master
            .try_clone_reader()
            .context("failed to clone PTY reader")?;
        let writer = pair
            .master
            .take_writer()
            .context("failed to take PTY writer")?;

        Ok((pair.master, child, child_pid, master_fd, reader, writer))
    })();

    let (master, mut child, child_pid, master_fd, mut pty_reader, mut pty_writer) =
        match spawn_result {
            Ok(parts) => parts,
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
        };

    if let Err(err) =
        write_json_frame(&mut stream, &StreamOpenAck::Ok, MAX_CONTROL_FRAME_BYTES).await
    {
        warn!("failed to send PTY StreamOpenAck: {err}");
        terminate_process_group(child_pid);
        let _ = child.kill();
        let _ = child.wait();
        return;
    }

    info!(cols, rows, pid = ?child_pid, "PTY session started");

    let (mut yamux_read, mut yamux_write) = stream.split();
    let (out_tx, mut out_rx) = mpsc::channel::<PtyOutputFrame>(64);
    let (in_tx, mut in_rx) = mpsc::channel::<PtyFrame>(64);

    // Blocking task 1: read PTY stdout -> tag sensitive chunks when ECHO is off -> out_tx
    let reader_task = tokio::task::spawn_blocking(move || {
        let mut buf = [0u8; 4096];
        loop {
            match pty_reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let data = buf[..n].to_vec();
                    let frame = if is_pty_echo_off(master_fd) {
                        PtyOutputFrame::SensitiveOutput(data)
                    } else {
                        PtyOutputFrame::Output(data)
                    };
                    if out_tx.blocking_send(frame).is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    });

    // Blocking task 2: receive stdin/resize from in_rx -> PTY master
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
            }
        }
    });

    let pump_out = async {
        while let Some(frame) = out_rx.recv().await {
            if write_pty_output_frame(&mut yamux_write, &frame)
                .await
                .is_err()
            {
                break;
            }
        }
        let _ = yamux_write.close().await;
    };

    let pump_in = async {
        loop {
            match read_pty_frame(&mut yamux_read).await {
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

    // Cleanly reap child process group to prevent zombies or orphaned subshells.
    drop(in_tx);
    terminate_process_group(child_pid);
    let _ = child.kill();
    let _ = child.wait();
    let _ = reader_task.await;
    let _ = writer_task.await;
    debug!(pid = ?child_pid, "PTY session and child process group cleaned up");
}
