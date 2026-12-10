//! Native MeshCentral-style remote desktop streaming (no external VNC server required).
//!
//! Captures JPEG frames from the active desktop session (Linux Wayland/X11 or Windows)
//! and injects mouse/keyboard input events received over the multiplexed yamux stream.

use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::Arc;
use std::time::Duration;

use futures_util::AsyncReadExt;
use parallax_core::{
    read_json_frame, write_desktop_frame, write_json_frame, DesktopInput, DesktopServerEvent,
    DesktopWireFrame, StreamOpenAck, MAX_CONTROL_FRAME_BYTES,
};
use sha2::{Digest, Sha256};
use tokio::process::Command;
use tracing::{debug, info, warn};

#[cfg(unix)]
#[derive(Debug, Clone)]
struct LinuxGuiSession {
    uid: u32,
    username: Option<String>,
    xdg_runtime_dir: Option<String>,
    wayland_display: Option<String>,
    x11_display: Option<String>,
    xauthority: Option<String>,
    screen_width: u32,
    screen_height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CaptureBackend {
    #[cfg(unix)]
    Grim,
    #[cfg(unix)]
    Spectacle,
    #[cfg(unix)]
    FfmpegX11,
    #[cfg(unix)]
    ImageMagickImport,
    #[cfg(unix)]
    Scrot,
    #[cfg(windows)]
    WindowsGdi,
}

impl CaptureBackend {
    fn as_str(&self) -> &'static str {
        match self {
            #[cfg(unix)]
            CaptureBackend::Grim => "wayland-grim",
            #[cfg(unix)]
            CaptureBackend::Spectacle => "kde-spectacle",
            #[cfg(unix)]
            CaptureBackend::FfmpegX11 => "x11-ffmpeg",
            #[cfg(unix)]
            CaptureBackend::ImageMagickImport => "x11-import",
            #[cfg(unix)]
            CaptureBackend::Scrot => "x11-scrot",
            #[cfg(windows)]
            CaptureBackend::WindowsGdi => "windows-gdi",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum InputBackend {
    #[cfg(unix)]
    Xdotool,
    #[cfg(unix)]
    Ydotool,
    #[cfg(windows)]
    WindowsUser32,
    None,
}

impl InputBackend {
    fn as_str(&self) -> &'static str {
        match self {
            #[cfg(unix)]
            InputBackend::Xdotool => "xdotool",
            #[cfg(unix)]
            InputBackend::Ydotool => "ydotool",
            #[cfg(windows)]
            InputBackend::WindowsUser32 => "windows-user32",
            InputBackend::None => "none",
        }
    }
}

fn bin_exists(name: &str) -> bool {
    #[cfg(windows)]
    {
        let _ = name;
        true
    }
    #[cfg(not(windows))]
    {
        let path_var = std::env::var("PATH")
            .unwrap_or_else(|_| "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin".into());
        path_var
            .split(':')
            .any(|dir| std::path::Path::new(dir).join(name).is_file())
    }
}

#[cfg(unix)]
fn username_for_uid(uid: u32) -> Option<String> {
    let passwd = std::fs::read_to_string("/etc/passwd").ok()?;
    for line in passwd.lines() {
        let mut parts = line.split(':');
        let name = parts.next()?;
        let _pw = parts.next()?;
        let id: u32 = parts.next()?.parse().ok()?;
        if id == uid {
            return Some(name.to_string());
        }
    }
    None
}

#[cfg(unix)]
fn discover_linux_gui_session() -> Option<LinuxGuiSession> {
    use std::os::unix::fs::MetadataExt;

    let mut uid: Option<u32> = None;
    let mut xdg_runtime_dir: Option<String> = std::env::var("XDG_RUNTIME_DIR").ok();
    let mut wayland_display: Option<String> = std::env::var("WAYLAND_DISPLAY").ok();
    let mut x11_display: Option<String> = std::env::var("DISPLAY").ok();
    let mut xauthority: Option<String> = std::env::var("XAUTHORITY").ok();

    // Scan /run/user/<uid> for active Wayland sockets (works even when agent runs as root via systemd)
    if wayland_display.is_none() {
        if let Ok(rd) = std::fs::read_dir("/run/user") {
            for entry in rd.flatten() {
                let Ok(dir_uid) = entry.file_name().to_string_lossy().parse::<u32>() else {
                    continue;
                };
                if dir_uid == 0 {
                    continue;
                }
                let run_dir = entry.path();
                for sock in ["wayland-0", "wayland-1"] {
                    if run_dir.join(sock).exists() {
                        uid = Some(dir_uid);
                        xdg_runtime_dir = Some(run_dir.to_string_lossy().into_owned());
                        wayland_display = Some(sock.to_string());
                        break;
                    }
                }
                if wayland_display.is_some() {
                    break;
                }
            }
        }
    }

    // Scan /tmp/.X11-unix/X* for active X11 displays
    if x11_display.is_none() {
        if let Ok(rd) = std::fs::read_dir("/tmp/.X11-unix") {
            for entry in rd.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if let Some(num) = name.strip_prefix('X') {
                    x11_display = Some(format!(":{num}"));
                    if uid.is_none() {
                        if let Ok(meta) = entry.metadata() {
                            if meta.uid() > 0 {
                                uid = Some(meta.uid());
                            }
                        }
                    }
                    break;
                }
            }
        }
    }

    let resolved_uid = uid.unwrap_or_else(|| unsafe { libc::geteuid() });
    let username = username_for_uid(resolved_uid);

    if xauthority.is_none() {
        if let Some(ref uname) = username {
            let home_xauth = format!("/home/{uname}/.Xauthority");
            if std::path::Path::new(&home_xauth).exists() {
                xauthority = Some(home_xauth);
            }
        }
        if xauthority.is_none() {
            if let Some(ref run) = xdg_runtime_dir {
                let gdm_xauth = format!("{run}/gdm/Xauthority");
                if std::path::Path::new(&gdm_xauth).exists() {
                    xauthority = Some(gdm_xauth);
                }
            }
        }
    }

    if wayland_display.is_none() && x11_display.is_none() {
        return None;
    }

    Some(LinuxGuiSession {
        uid: resolved_uid,
        username,
        xdg_runtime_dir,
        wayland_display,
        x11_display,
        xauthority,
        screen_width: 1920,
        screen_height: 1080,
    })
}

#[cfg(unix)]
fn build_session_cmd(session: &LinuxGuiSession, program: &str, args: &[&str]) -> Command {
    let is_root = unsafe { libc::geteuid() == 0 };
    if is_root && session.uid != 0 {
        if let Some(ref uname) = session.username {
            let runuser = if std::path::Path::new("/usr/sbin/runuser").exists() {
                "/usr/sbin/runuser"
            } else if std::path::Path::new("/sbin/runuser").exists() {
                "/sbin/runuser"
            } else {
                "runuser"
            };
            let mut cmd = Command::new(runuser);
            cmd.arg("-u").arg(uname).arg("--");
            cmd.arg("env");
            if let Some(ref d) = session.xdg_runtime_dir {
                cmd.arg(format!("XDG_RUNTIME_DIR={d}"));
            }
            if let Some(ref w) = session.wayland_display {
                cmd.arg(format!("WAYLAND_DISPLAY={w}"));
            }
            if let Some(ref x) = session.x11_display {
                cmd.arg(format!("DISPLAY={x}"));
            }
            if let Some(ref xa) = session.xauthority {
                cmd.arg(format!("XAUTHORITY={xa}"));
            }
            cmd.arg(program);
            cmd.args(args);
            return cmd;
        }
    }
    let mut cmd = Command::new(program);
    if let Some(ref d) = session.xdg_runtime_dir {
        cmd.env("XDG_RUNTIME_DIR", d);
    }
    if let Some(ref w) = session.wayland_display {
        cmd.env("WAYLAND_DISPLAY", w);
    }
    if let Some(ref x) = session.x11_display {
        cmd.env("DISPLAY", x);
    }
    if let Some(ref xa) = session.xauthority {
        cmd.env("XAUTHORITY", xa);
    }
    cmd.args(args);
    cmd
}

#[cfg(unix)]
fn select_linux_backends(session: &LinuxGuiSession) -> Option<(CaptureBackend, InputBackend)> {
    let capture = if session.wayland_display.is_some() && bin_exists("grim") {
        Some(CaptureBackend::Grim)
    } else if bin_exists("spectacle") {
        Some(CaptureBackend::Spectacle)
    } else if session.x11_display.is_some() && bin_exists("ffmpeg") {
        Some(CaptureBackend::FfmpegX11)
    } else if session.x11_display.is_some() && bin_exists("import") {
        Some(CaptureBackend::ImageMagickImport)
    } else if session.x11_display.is_some() && bin_exists("scrot") {
        Some(CaptureBackend::Scrot)
    } else {
        None
    }?;

    let input = if session.x11_display.is_some() && bin_exists("xdotool") {
        InputBackend::Xdotool
    } else if bin_exists("ydotool") {
        InputBackend::Ydotool
    } else {
        InputBackend::None
    };

    Some((capture, input))
}

#[cfg(unix)]
async fn capture_jpeg_linux(
    session: &LinuxGuiSession,
    backend: CaptureBackend,
    quality: u8,
) -> anyhow::Result<Vec<u8>> {
    let q_str = quality.clamp(25, 95).to_string();
    let tmp_path = format!("/tmp/parallax-desk-{}.jpg", std::process::id());

    let out = match backend {
        CaptureBackend::Grim => {
            build_session_cmd(session, "grim", &["-t", "jpeg", "-q", &q_str, "-"])
                .output()
                .await?
        }
        CaptureBackend::Spectacle => {
            let o = build_session_cmd(session, "spectacle", &["-b", "-n", "-o", &tmp_path])
                .output()
                .await?;
            if o.status.success() {
                if let Ok(bytes) = tokio::fs::read(&tmp_path).await {
                    let _ = tokio::fs::remove_file(&tmp_path).await;
                    return Ok(bytes);
                }
            }
            o
        }
        CaptureBackend::FfmpegX11 => {
            let disp = session.x11_display.as_deref().unwrap_or(":0");
            // Map quality 25..95 -> ffmpeg q:v 18..3
            let qv = (22u8.saturating_sub(quality / 5)).clamp(2, 20).to_string();
            build_session_cmd(
                session,
                "ffmpeg",
                &[
                    "-loglevel",
                    "error",
                    "-f",
                    "x11grab",
                    "-i",
                    disp,
                    "-vframes",
                    "1",
                    "-q:v",
                    &qv,
                    "-f",
                    "image2pipe",
                    "-vcodec",
                    "mjpeg",
                    "-",
                ],
            )
            .output()
            .await?
        }
        CaptureBackend::ImageMagickImport => {
            build_session_cmd(
                session,
                "import",
                &["-window", "root", "-quality", &q_str, "jpeg:-"],
            )
            .output()
            .await?
        }
        CaptureBackend::Scrot => {
            let o = build_session_cmd(session, "scrot", &["-q", &q_str, "-o", &tmp_path])
                .output()
                .await?;
            if o.status.success() {
                if let Ok(bytes) = tokio::fs::read(&tmp_path).await {
                    let _ = tokio::fs::remove_file(&tmp_path).await;
                    return Ok(bytes);
                }
            }
            o
        }
    };

    if !out.status.success() || out.stdout.is_empty() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        anyhow::bail!(
            "{} capture failed (exit {:?}): {}",
            backend.as_str(),
            out.status.code(),
            stderr.trim()
        );
    }
    Ok(out.stdout)
}

#[cfg(unix)]
async fn inject_input_linux(
    session: &LinuxGuiSession,
    backend: InputBackend,
    input: DesktopInput,
) {
    match backend {
        InputBackend::Xdotool => {
            let w = session.screen_width as f32;
            let h = session.screen_height as f32;
            match input {
                DesktopInput::MouseMove { x, y } => {
                    let px = (x.clamp(0.0, 1.0) * w).round() as u32;
                    let py = (y.clamp(0.0, 1.0) * h).round() as u32;
                    let _ = build_session_cmd(
                        session,
                        "xdotool",
                        &["mousemove", &px.to_string(), &py.to_string()],
                    )
                    .status()
                    .await;
                }
                DesktopInput::MouseButton { button, down, x, y } => {
                    let px = (x.clamp(0.0, 1.0) * w).round() as u32;
                    let py = (y.clamp(0.0, 1.0) * h).round() as u32;
                    let btn = match button {
                        0 => "1",
                        1 => "2",
                        2 => "3",
                        _ => "1",
                    };
                    let act = if down { "mousedown" } else { "mouseup" };
                    let _ = build_session_cmd(
                        session,
                        "xdotool",
                        &["mousemove", &px.to_string(), &py.to_string(), act, btn],
                    )
                    .status()
                    .await;
                }
                DesktopInput::MouseWheel { dy, .. } => {
                    let btn = if dy < 0 { "4" } else { "5" };
                    let _ = build_session_cmd(session, "xdotool", &["click", btn])
                        .status()
                        .await;
                }
                DesktopInput::Key { key, down, .. } => {
                    if let Some(xkey) = map_dom_key_to_x11(&key) {
                        let act = if down { "keydown" } else { "keyup" };
                        let _ = build_session_cmd(session, "xdotool", &[act, &xkey])
                            .status()
                            .await;
                    }
                }
                DesktopInput::Settings { .. } => {}
            }
        }
        InputBackend::Ydotool => {
            let w = session.screen_width as f32;
            let h = session.screen_height as f32;
            match input {
                DesktopInput::MouseMove { x, y } => {
                    let px = (x.clamp(0.0, 1.0) * w).round() as u32;
                    let py = (y.clamp(0.0, 1.0) * h).round() as u32;
                    let _ = build_session_cmd(
                        session,
                        "ydotool",
                        &["mousemove", "-a", "-x", &px.to_string(), "-y", &py.to_string()],
                    )
                    .status()
                    .await;
                }
                DesktopInput::MouseButton { button, down, .. } => {
                    let code = match (button, down) {
                        (0, true) => "0x40",
                        (0, false) => "0x80",
                        (2, true) => "0x41",
                        (2, false) => "0x81",
                        _ => return,
                    };
                    let _ = build_session_cmd(session, "ydotool", &["click", code])
                        .status()
                        .await;
                }
                _ => {}
            }
        }
        InputBackend::None => {}
    }
}

#[cfg(unix)]
fn map_dom_key_to_x11(key: &str) -> Option<String> {
    let mapped = match key {
        "Enter" => "Return",
        "Backspace" => "BackSpace",
        "Tab" => "Tab",
        "Escape" => "Escape",
        " " => "space",
        "ArrowUp" => "Up",
        "ArrowDown" => "Down",
        "ArrowLeft" => "Left",
        "ArrowRight" => "Right",
        "Delete" => "Delete",
        "Home" => "Home",
        "End" => "End",
        "PageUp" => "Page_Up",
        "PageDown" => "Page_Down",
        "Control" => "Control_L",
        "Shift" => "Shift_L",
        "Alt" => "Alt_L",
        "Meta" => "Super_L",
        k if k.len() == 1 && k.bytes().all(|b| b.is_ascii_alphanumeric()) => k,
        _ => return None,
    };
    Some(mapped.to_string())
}

#[cfg(windows)]
async fn capture_jpeg_windows(quality: u8) -> anyhow::Result<Vec<u8>> {
    use base64::Engine;
    let q = quality.clamp(25, 95);
    let ps = format!(
        r#"Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$b = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap $b.Width,$b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Left,$b.Top,0,0,$bmp.Size)
$ms = New-Object System.IO.MemoryStream
$enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object {{ $_.MimeType -eq 'image/jpeg' }}
$ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]{q})
$bmp.Save($ms, $enc, $ep)
[Convert]::ToBase64String($ms.ToArray())"#
    );
    let out = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
        .output()
        .await?;
    if !out.status.success() {
        anyhow::bail!("Windows screen capture failed");
    }
    let b64 = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64)?;
    Ok(bytes)
}

pub async fn handle_desktop_stream(
    mut stream: yamux::Stream,
    initial_quality: u8,
    initial_fps: u8,
    allowed: bool,
) {
    if !allowed {
        warn!("rejected native desktop stream: disabled by local agent policy");
        let _ = write_json_frame(
            &mut stream,
            &StreamOpenAck::Error {
                message: "Remote desktop is disabled by this client's local policy (/etc/parallax/policy.toml)."
                    .to_string(),
            },
            MAX_CONTROL_FRAME_BYTES,
        )
        .await;
        return;
    }

    #[cfg(unix)]
    let (session, capture_backend, input_backend) = {
        let Some(sess) = discover_linux_gui_session() else {
            let _ = write_json_frame(
                &mut stream,
                &StreamOpenAck::Error {
                    message: "No active Wayland or X11 desktop session found on this host."
                        .to_string(),
                },
                MAX_CONTROL_FRAME_BYTES,
            )
            .await;
            return;
        };
        let Some((cap, inp)) = select_linux_backends(&sess) else {
            let _ = write_json_frame(
                &mut stream,
                &StreamOpenAck::Error {
                    message: "No capture tool found (install `grim` for Wayland, `spectacle` for KDE, or `ffmpeg`/`scrot` for X11)."
                        .to_string(),
                },
                MAX_CONTROL_FRAME_BYTES,
            )
            .await;
            return;
        };
        (sess, cap, inp)
    };

    #[cfg(windows)]
    let (capture_backend, input_backend) =
        (CaptureBackend::WindowsGdi, InputBackend::WindowsUser32);

    if let Err(err) =
        write_json_frame(&mut stream, &StreamOpenAck::Ok, MAX_CONTROL_FRAME_BYTES).await
    {
        warn!("failed to send Desktop StreamOpenAck: {err}");
        return;
    }

    info!(
        backend = capture_backend.as_str(),
        input = input_backend.as_str(),
        "native desktop session started"
    );

    let (mut yamux_read, mut yamux_write) = stream.split();
    let quality = Arc::new(AtomicU8::new(initial_quality.clamp(25, 95)));
    let fps = Arc::new(AtomicU8::new(initial_fps.clamp(1, 20)));

    // Announce active capture/input backend to browser
    if let Ok(info_json) = serde_json::to_string(&DesktopServerEvent::Info {
        backend: capture_backend.as_str().to_string(),
        input_backend: input_backend.as_str().to_string(),
    }) {
        let _ = write_desktop_frame(&mut yamux_write, &DesktopWireFrame::Event(info_json)).await;
    }

    let q_in = quality.clone();
    let fps_in = fps.clone();
    #[cfg(unix)]
    let sess_in = session.clone();

    let pump_in = async move {
        loop {
            match read_json_frame::<_, DesktopInput>(&mut yamux_read, MAX_CONTROL_FRAME_BYTES).await
            {
                Ok(Some(DesktopInput::Settings {
                    quality: new_q,
                    fps: new_fps,
                })) => {
                    q_in.store(new_q.clamp(25, 95), Ordering::Relaxed);
                    fps_in.store(new_fps.clamp(1, 20), Ordering::Relaxed);
                }
                Ok(Some(ev)) => {
                    #[cfg(unix)]
                    inject_input_linux(&sess_in, input_backend, ev).await;
                    #[cfg(windows)]
                    let _ = ev;
                }
                Ok(None) | Err(_) => break,
            }
        }
    };

    let pump_out = async move {
        let mut last_hash: Option<[u8; 32]> = None;
        loop {
            let cur_q = quality.load(Ordering::Relaxed);
            let cur_fps = fps.load(Ordering::Relaxed).max(1);
            let frame_interval = Duration::from_millis(1000 / cur_fps as u64);
            let started = tokio::time::Instant::now();

            #[cfg(unix)]
            let cap_res = capture_jpeg_linux(&session, capture_backend, cur_q).await;
            #[cfg(windows)]
            let cap_res = capture_jpeg_windows(cur_q).await;

            match cap_res {
                Ok(jpeg) if !jpeg.is_empty() => {
                    let hash: [u8; 32] = Sha256::digest(&jpeg).into();
                    if last_hash.as_ref() != Some(&hash) {
                        last_hash = Some(hash);
                        if write_desktop_frame(&mut yamux_write, &DesktopWireFrame::Jpeg(jpeg))
                            .await
                            .is_err()
                        {
                            break;
                        }
                    }
                }
                Ok(_) => {}
                Err(err) => {
                    debug!("desktop frame capture error: {err:#}");
                    if let Ok(err_json) = serde_json::to_string(&DesktopServerEvent::Error {
                        message: format!("{err:#}"),
                    }) {
                        let _ = write_desktop_frame(
                            &mut yamux_write,
                            &DesktopWireFrame::Event(err_json),
                        )
                        .await;
                    }
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
            }

            let elapsed = started.elapsed();
            if elapsed < frame_interval {
                tokio::time::sleep(frame_interval - elapsed).await;
            }
        }
    };

    tokio::select! {
        _ = pump_in => {}
        _ = pump_out => {}
    }

    debug!("native desktop session ended");
}
