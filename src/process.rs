//! Process inspection through `ps`, which behaves the same on Linux and macOS.

use std::collections::HashSet;
use std::io;
use std::process::Command;

const MAX_ANCESTOR_DEPTH: usize = 8;

/// Returns which of `pids` are alive, or `None` when that cannot be determined.
pub fn live_pids(pids: &[u32]) -> Option<HashSet<u32>> {
    if pids.is_empty() {
        return Some(HashSet::new());
    }
    let list = pids.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
    let output = run_ps(&["-o", "pid=", "-p", &list])?;
    Some(output.split_whitespace().filter_map(|pid| pid.parse().ok()).collect())
}

/// Whether the process still runs, or `None` when that cannot be determined. A zombie has
/// ended, even if its parent never collects it.
pub fn is_running(pid: u32) -> Option<bool> {
    let state = run_ps(&["-o", "stat=", "-p", &pid.to_string()])?;
    let state = state.trim();
    Some(!state.is_empty() && !state.starts_with('Z'))
}

/// Sends SIGKILL. Success does not mean that the process has ended, and a process that is
/// already gone is not an error; check `is_running`.
pub fn force_kill(pid: u32) -> io::Result<()> {
    // 0 would address the caller's own process group.
    if pid == 0 {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let output = Command::new("kill").args(["-KILL", &pid.to_string()]).output()?;
    if output.status.success() || is_running(pid) == Some(false) {
        return Ok(());
    }
    Err(io::Error::other(kill_failure_message(pid, &output)))
}

fn kill_failure_message(pid: u32, output: &std::process::Output) -> String {
    let reason = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    if reason.is_empty() {
        format!("kill -KILL {pid} failed ({})", output.status)
    } else {
        format!("kill -KILL {pid} failed: {reason}")
    }
}

/// Walks up from the current process to the Claude Code process that spawned the hook.
pub fn claude_ancestor_pid() -> Option<u32> {
    let mut pid = std::os::unix::process::parent_id();
    for _ in 0..MAX_ANCESTOR_DEPTH {
        let line = run_ps(&["-o", "ppid=,args=", "-p", &pid.to_string()])?;
        let (parent, is_claude) = parse_ancestor(&line)?;
        if is_claude {
            return Some(pid);
        }
        pid = parent;
    }
    None
}

/// Whether `pid` is a running Claude Code process.
pub fn is_claude(pid: u32) -> bool {
    run_ps(&["-o", "ppid=,args=", "-p", &pid.to_string()])
        .and_then(|line| parse_ancestor(&line))
        .is_some_and(|(_, is_claude)| is_claude)
}

/// `ps` exits with 1 and prints nothing when no process matches; other failures are `None`.
fn run_ps(args: &[&str]) -> Option<String> {
    let output = Command::new("ps").args(args).output().ok()?;
    let no_match = output.status.code() == Some(1) && output.stderr.is_empty();
    (output.status.success() || no_match)
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

/// Parses `ps -o ppid=,args=` output and reports whether the process is Claude Code.
fn parse_ancestor(line: &str) -> Option<(u32, bool)> {
    let mut words = line.split_whitespace();
    let parent = words.next()?.parse().ok()?;
    let program = words.next().and_then(|path| path.rsplit('/').next());
    let is_claude = match program {
        Some("claude") => true,
        Some("node" | "bun") => words.next().is_some_and(|script| script.contains("claude-code")),
        _ => false,
    };
    Some((parent, is_claude))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_live_and_dead_processes() {
        let mut child = std::process::Command::new("true").spawn().unwrap();
        let dead = child.id();
        child.wait().unwrap();
        let me = std::process::id();
        assert_eq!(live_pids(&[me, dead]), Some(HashSet::from([me])));
        assert_eq!(live_pids(&[dead]), Some(HashSet::new()));
        assert_eq!(live_pids(&[]), Some(HashSet::new()));
    }

    #[test]
    fn a_killed_process_is_not_running_even_as_a_zombie() {
        assert_eq!(is_running(std::process::id()), Some(true));
        let mut child = std::process::Command::new("cat")
            .stdin(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let pid = child.id();
        assert_eq!(is_running(pid), Some(true));

        // Not waited for, so it stays a zombie.
        force_kill(pid).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while is_running(pid) != Some(false) {
            assert!(std::time::Instant::now() < deadline);
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert_eq!(live_pids(&[pid]), Some(HashSet::from([pid])));

        child.wait().unwrap();
        assert_eq!(is_running(pid), Some(false));
        assert!(force_kill(pid).is_ok());
        assert!(force_kill(0).is_err());
    }

    #[test]
    fn formats_kill_failure_message_with_stderr() {
        use std::os::unix::process::ExitStatusExt;
        use std::process::{ExitStatus, Output};

        let with_stderr = Output {
            status: ExitStatus::from_raw(1 << 8),
            stdout: Vec::new(),
            stderr: b"kill: (1) - Operation not permitted\n".to_vec(),
        };
        assert_eq!(
            kill_failure_message(1, &with_stderr),
            "kill -KILL 1 failed: kill: (1) - Operation not permitted"
        );

        let without_stderr = Output {
            status: ExitStatus::from_raw(1 << 8),
            stdout: Vec::new(),
            stderr: Vec::new(),
        };
        let msg = kill_failure_message(99, &without_stderr);
        assert!(msg.starts_with("kill -KILL 99 failed ("), "{msg}");
    }

    #[test]
    fn recognizes_claude_ancestors() {
        for (line, expected) in [
            (" 12 claude --resume", Some((12, true))),
            ("12 /home/u/.local/bin/claude", Some((12, true))),
            ("12 node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js", Some((12, true))),
            ("12 /bin/sh -c /home/u/claude/deskloft hook || true", Some((12, false))),
            ("", None),
        ] {
            assert_eq!(parse_ancestor(line), expected, "{line}");
        }
    }
}
