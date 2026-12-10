pub mod error;
pub mod framing;
pub mod protocol;
pub mod signing;
pub mod ws_adapter;
pub mod yamux_driver;

pub use error::ProtocolError;
pub use framing::{
    read_control_message, read_desktop_frame, read_json_frame, read_pty_frame,
    read_pty_output_frame, write_control_message, write_desktop_frame, write_json_frame,
    write_pty_frame, write_pty_output_frame, DesktopWireFrame, PtyFrame, PtyOutputFrame,
    MAX_CONTROL_FRAME_BYTES, MAX_FILE_FRAME_BYTES,
};
pub use protocol::{
    canonical_script_shell, script_signing_message, AgentPolicyReport, BuiltinCheck, ContainerInfo,
    ControlMessage, DesktopInput, DesktopServerEvent, DiscoveredHost, DiskPartitionInfo,
    EnrollRequest,
    EnrollResponse, FileEntry, FileRequest, FileResponse, HostDetails, NetInterfaceInfo,
    NodeSummary, ProcessInfo, PtyResize, ScriptEnvVar, ScriptRecord, ScriptRunRecord, SiteSummary,
    StreamKind,
    StreamOpenAck, StreamOpenHeader, SystemdUnitInfo, TelemetryPayload, TerminalSessionSummary,
    TunnelPreset, TunnelRequest,
};
pub use ws_adapter::{WsByteStream, WsFrame};
pub use yamux_driver::{YamuxHandle, YamuxSession};
