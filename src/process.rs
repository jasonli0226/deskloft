//! Process inspection through `ps`, which behaves the same on Linux and macOS.

use std::collections::HashSet;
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
