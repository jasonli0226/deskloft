//! `deskloft hook`: forwards one Claude Code hook payload to the local hub.

//!
//! Claude Code waits for this command, so it must be quick, print nothing to stdout
//! (which can be added to Claude's context) and never fail the tool call.

use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::Path;
use std::time::Duration;

use chrono::Utc;
use uuid::Uuid;

use crate::claude::{map_hooks, HookInput};
use crate::git;
use crate::hook_token;
use crate::launch_key::{self, LaunchKey};
use crate::model::{AgentEvent, AgentKind};
use crate::process::claude_ancestor_pid;
use crate::redact::redact_event;

const CONNECT_TIMEOUT: Duration = Duration::from_millis(200);
const IO_TIMEOUT: Duration = Duration::from_millis(500);
/// Tool results can embed base64 images, so leave room for those.
const MAX_PAYLOAD_BYTES: u64 = 8 * 1024 * 1024;

/// Reads one hook payload from stdin and forwards it. Errors are reported only if `verbose`.
pub fn run(port: u16, token: Option<&str>, verbose: bool) {
    if let Err(error) = forward_stdin(port, token) {
        if verbose {
            eprintln!("deskloft hook: {error}");
        }
    }
}

fn forward_stdin(port: u16, token: Option<&str>) -> Result<(), String> {
    let raw = read_payload(io::stdin().lock())?;
    let token = hook_token::resolve(token, hook_token::default_path(port).as_deref())?;
    let mut events = build_events(&raw);

    // Process lookup spawns `ps`, so do it once per session or prompt, not per tool call.
    if events.iter().any(|event| event.payload.tool_name.is_none()) {
        let pid = claude_ancestor_pid();
        for event in &mut events {
            event.payload.pid = pid;
        }
    }
    let launch_key = LaunchKey::from_env();
    events
        .iter()
        .try_for_each(|event| post_event(port, token.as_deref(), launch_key.as_ref(), event))
}

fn read_payload(mut input: impl Read) -> Result<String, String> {
    let describe = |e: io::Error| format!("cannot read stdin: {e}");
    let mut raw = Vec::new();
    input
        .by_ref()
        .take(MAX_PAYLOAD_BYTES + 1)
        .read_to_end(&mut raw)
        .map_err(describe)?;
    if raw.len() as u64 > MAX_PAYLOAD_BYTES {
        // Read the rest without keeping it, so Claude Code does not hit a closed pipe.
        io::copy(&mut input, &mut io::sink()).map_err(describe)?;
        return Err(format!("payload is larger than {MAX_PAYLOAD_BYTES} bytes"));
    }
    String::from_utf8(raw).map_err(|e| format!("payload is not UTF-8: {e}"))
}

pub fn build_events(raw: &str) -> Vec<AgentEvent> {
    let Ok(input) = serde_json::from_str::<HookInput>(raw) else {
        return Vec::new();
    };
    if input.session_id.is_empty() {
        return Vec::new();
    }
    let git_branch = input.cwd.as_deref().and_then(|cwd| git::branch(Path::new(cwd)));
    let host_id = host_name();
    let timestamp = Utc::now();

    map_hooks(&input)
        .into_iter()
        .map(|mapped| {
            let mut payload = mapped.payload;
            payload.git_branch = git_branch.clone();
            redact_event(&AgentEvent {
                event_id: Uuid::new_v4().to_string(),
                session_id: mapped.session_id,
                host_id: host_id.clone(),
                agent_kind: AgentKind::ClaudeCode,
                timestamp,
                kind: mapped.kind,
                payload,
            })
        })
        .collect()
}

pub fn host_name() -> String {
    hostname::get()
        .ok()
        .and_then(|name| name.into_string().ok())
        .unwrap_or_else(|| "localhost".to_string())
}

pub fn post_event(
    port: u16,
    token: Option<&str>,
    launch_key: Option<&LaunchKey>,
    event: &AgentEvent,
) -> Result<(), String> {
    let body = serde_json::to_string(event).map_err(|e| e.to_string())?;
    let auth = token
        .map(|token| format!("Authorization: Bearer {token}\r\n"))
        .unwrap_or_default();
    let proof = launch_key
        .map(|key| format!("{}: {}\r\n", launch_key::HEADER, key.reveal()))
        .unwrap_or_default();
    let request = format!(
        "POST /api/v1/events HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\
         Content-Type: application/json\r\nContent-Length: {}\r\n{auth}{proof}\
         Connection: close\r\n\r\n{body}",
        body.len()
    );
    let status = send_request(port, &request).map_err(|e| format!("hub unreachable: {e}"))?;
    if status.starts_with('2') {
        Ok(())
    } else {
        Err(format!("hub responded with status {status}"))
    }
}

fn send_request(port: u16, request: &str) -> io::Result<String> {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let mut stream = TcpStream::connect_timeout(&address, CONNECT_TIMEOUT)?;
    stream.set_read_timeout(Some(IO_TIMEOUT))?;
    stream.set_write_timeout(Some(IO_TIMEOUT))?;
    stream.write_all(request.as_bytes())?;

    // "HTTP/1.1 202"
    let mut status_line = [0; 12];
    stream.read_exact(&mut status_line)?;
    Ok(String::from_utf8_lossy(&status_line[9..]).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::{build_router, AppState};
    use crate::state::LabStore;

    const RAW: &str = r#"{"session_id":"s1","hook_event_name":"PreToolUse","cwd":"/work",
        "tool_name":"Bash","tool_input":{"command":"TOKEN=hunter2 cargo test --offline","description":"Run offline tests"}}"#;

    #[test]
    fn builds_event_with_summarized_target_and_redacted_detail() {
        let event = build_events(RAW).remove(0);
        assert_eq!(event.session_id, "s1");
        assert_eq!(event.payload.target.as_deref(), Some("cargo test"));
        assert_eq!(event.payload.description.as_deref(), Some("Run offline tests"));
        assert_eq!(
            event.payload.detail.as_deref(),
            Some("[REDACTED] cargo test --offline")
        );
        assert!(!serde_json::to_string(&event).unwrap().contains("hunter2"));
    }

    #[test]
    fn ignores_malformed_or_anonymous_input() {
        assert!(build_events("not json").is_empty());
        assert!(build_events(r#"{"hook_event_name":"Stop"}"#).is_empty());
    }

    #[tokio::test]
    async fn posts_to_token_protected_hub() {
        let store = LabStore::new(false);
        let app = build_router(
            AppState { store: store.clone(), auth_token: Some("t0k".into()), control: None },
            None,
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(listener, app).await });

        let event = build_events(RAW).remove(0);
        let (ok, denied) = tokio::task::spawn_blocking(move || {
            (post_event(port, Some("t0k"), None, &event), post_event(port, None, None, &event))
        })
        .await
        .unwrap();
        assert_eq!(ok, Ok(()));
        assert!(denied.unwrap_err().contains("401"));
        assert_eq!(store.snapshot().await.len(), 1);
    }

    #[test]
    fn oversized_payload_is_drained_and_rejected() {
        let mut at_limit = io::repeat(b' ').take(MAX_PAYLOAD_BYTES);
        assert_eq!(read_payload(&mut at_limit).unwrap().len() as u64, MAX_PAYLOAD_BYTES);

        let mut oversized = io::repeat(b' ').take(MAX_PAYLOAD_BYTES + 1000);
        assert!(read_payload(&mut oversized).unwrap_err().contains("larger than"));
        assert_eq!(oversized.limit(), 0);
    }
}
