//! `deskloft hook`: forwards one Claude Code hook payload to the local hub.

//!
//! Claude Code waits for this command, so it must be quick, print nothing to stdout
//! (which can be added to Claude's context) and never fail the tool call.

use std::fs;
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::Path;
use std::time::Duration;

use chrono::Utc;
use uuid::Uuid;

use crate::claude::{map_hook, HookInput};
use crate::model::{AgentEvent, AgentKind};
use crate::process::claude_ancestor_pid;
use crate::redact::redact_event;

const CONNECT_TIMEOUT: Duration = Duration::from_millis(200);
const IO_TIMEOUT: Duration = Duration::from_millis(500);

/// Reads one hook payload from stdin and forwards it. Errors are reported only if `verbose`.
pub fn run(port: u16, token: Option<&str>, verbose: bool) {
    if let Err(error) = forward_stdin(port, token) {
        if verbose {
            eprintln!("deskloft hook: {error}");
        }
    }
}

fn forward_stdin(port: u16, token: Option<&str>) -> Result<(), String> {
    let mut raw = String::new();
    io::stdin()
        .read_to_string(&mut raw)
        .map_err(|e| format!("cannot read stdin: {e}"))?;
    let mut event = build_event(&raw).ok_or("payload ignored")?;

    // Process lookup spawns `ps`, so do it once per session or prompt, not per tool call.
    if event.payload.tool_name.is_none() {
        event.payload.pid = claude_ancestor_pid();
    }
    post_event(port, token, &event)
}

pub fn build_event(raw: &str) -> Option<AgentEvent> {
    let input: HookInput = serde_json::from_str(raw).ok()?;
    if input.session_id.is_empty() {
        return None;
    }
    let (kind, mut payload) = map_hook(&input)?;
    payload.git_branch = input.cwd.as_deref().and_then(|cwd| git_branch(Path::new(cwd)));

    Some(redact_event(&AgentEvent {
        event_id: Uuid::new_v4().to_string(),
        session_id: input.session_id,
        host_id: host_name(),
        agent_kind: AgentKind::ClaudeCode,
        timestamp: Utc::now(),
        kind,
        payload,
    }))
}

pub fn host_name() -> String {
    hostname::get()
        .ok()
        .and_then(|name| name.into_string().ok())
        .unwrap_or_else(|| "localhost".to_string())
}

/// Reads the branch straight from `.git`, which is much faster than spawning `git`.
fn git_branch(cwd: &Path) -> Option<String> {
    let dot_git = cwd.ancestors().map(|dir| dir.join(".git")).find(|path| path.exists())?;
    let git_dir = if dot_git.is_dir() {
        dot_git
    } else {
        // Worktrees and submodules use a file that points at the real directory.
        let pointer = fs::read_to_string(&dot_git).ok()?;
        dot_git.parent()?.join(pointer.strip_prefix("gitdir:")?.trim())
    };
    let head = fs::read_to_string(git_dir.join("HEAD")).ok()?;
    head.trim().strip_prefix("ref: refs/heads/").map(str::to_string)
}

pub fn post_event(port: u16, token: Option<&str>, event: &AgentEvent) -> Result<(), String> {
    let body = serde_json::to_string(event).map_err(|e| e.to_string())?;
    let auth = token
        .map(|token| format!("Authorization: Bearer {token}\r\n"))
        .unwrap_or_default();
    let request = format!(
        "POST /api/v1/events HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\
         Content-Type: application/json\r\nContent-Length: {}\r\n{auth}\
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
    use std::fs;

    const RAW: &str = r#"{"session_id":"s1","hook_event_name":"PreToolUse","cwd":"/work",
        "tool_name":"Bash","tool_input":{"command":"cargo test hunter2"}}"#;

    #[test]
    fn builds_event_without_arguments() {
        let event = build_event(RAW).unwrap();
        assert_eq!(event.session_id, "s1");
        assert_eq!(event.payload.target.as_deref(), Some("cargo test"));
        assert!(!serde_json::to_string(&event).unwrap().contains("hunter2"));
    }

    #[test]
    fn ignores_malformed_or_anonymous_input() {
        assert!(build_event("not json").is_none());
        assert!(build_event(r#"{"hook_event_name":"Stop"}"#).is_none());
    }

    #[test]
    fn reads_branch_from_repo_and_worktree() {
        let root = std::env::temp_dir().join(format!("deskloft-{}", uuid::Uuid::new_v4()));
        let nested = root.join("repo/src");
        fs::create_dir_all(&nested).unwrap();
        fs::create_dir_all(root.join("repo/.git/worktrees/wt")).unwrap();
        fs::create_dir_all(root.join("wt")).unwrap();
        fs::write(root.join("repo/.git/HEAD"), "ref: refs/heads/feat/a\n").unwrap();
        fs::write(root.join("repo/.git/worktrees/wt/HEAD"), "ref: refs/heads/b\n").unwrap();
        fs::write(root.join("wt/.git"), "gitdir: ../repo/.git/worktrees/wt\n").unwrap();

        assert_eq!(git_branch(&nested).as_deref(), Some("feat/a"));
        assert_eq!(git_branch(&root.join("wt")).as_deref(), Some("b"));
        fs::remove_dir_all(&root).unwrap();
    }

    #[tokio::test]
    async fn posts_to_token_protected_hub() {
        let store = LabStore::new(false);
        let app = build_router(
            AppState { store: store.clone(), auth_token: Some("t0k".into()) },
            None,
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(listener, app).await });

        let event = build_event(RAW).unwrap();
        let (ok, denied) = tokio::task::spawn_blocking(move || {
            (post_event(port, Some("t0k"), &event), post_event(port, None, &event))
        })
        .await
        .unwrap();
        assert_eq!(ok, Ok(()));
        assert!(denied.unwrap_err().contains("401"));
        assert_eq!(store.snapshot().await.len(), 1);
    }
}
