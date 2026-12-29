//! Pi adapter: follows the session logs in `~/.pi/agent/sessions`, read-only.

mod log;

use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::Value;

use self::log::Translator;
use crate::follow::{parse_time, read_header, Follower, Identity, RECENT};
use crate::model::{AgentEvent, AgentKind};
use crate::watch::{modified_since, Source};

pub struct PiLogs {
    sessions_dir: PathBuf,
    host_id: String,
    sessions: HashMap<PathBuf, Follower<Translator>>,
}

/// Details found only on the first line of a log.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Header {
    id: String,
    cwd: Option<PathBuf>,
    timestamp: Value,
}

/// `$PI_CODING_AGENT_DIR/sessions`, or `~/.pi/agent/sessions`.
pub fn sessions_dir() -> Option<PathBuf> {
    let agent_dir = match std::env::var_os("PI_CODING_AGENT_DIR").filter(|dir| !dir.is_empty()) {
        Some(dir) => PathBuf::from(dir),
        None => PathBuf::from(std::env::var_os("HOME")?).join(".pi/agent"),
    };
    Some(agent_dir.join("sessions"))
}

impl PiLogs {
    pub fn new(sessions_dir: PathBuf, host_id: String) -> Self {
        Self { sessions_dir, host_id, sessions: HashMap::new() }
    }

    /// Logs are grouped in one folder per project.
    fn discover(&mut self, now: DateTime<Utc>) {
        // The directory is missing when Pi is not installed.
        let Ok(projects) = fs::read_dir(&self.sessions_dir) else {
            return;
        };
        let logs = projects
            .flatten()
            .filter_map(|project| fs::read_dir(project.path()).ok())
            .flat_map(|files| files.flatten().map(|file| file.path()))
            .filter(|path| path.extension().is_some_and(|extension| extension == "jsonl"));
        for path in logs {
            if self.sessions.contains_key(&path) || !modified_since(&path, now - RECENT) {
                continue;
            }
            match self.open(&path, now) {
                Ok(Some(session)) => {
                    self.sessions.insert(path, session);
                }
                // The first line is still being written; try again on the next poll.
                Ok(None) => {}
                Err(error) => tracing::warn!(%error, "cannot open Pi session log"),
            }
        }
    }

    fn open(&self, path: &Path, now: DateTime<Utc>) -> io::Result<Option<Follower<Translator>>> {
        let Some(header) = read_header::<Header>(path)? else {
            return Ok(None);
        };
        let id = if header.id.is_empty() {
            path.file_stem().unwrap_or_default().to_string_lossy().into_owned()
        } else {
            header.id
        };
        let identity = Identity {
            session_id: format!("pi:{id}"),
            host_id: self.host_id.clone(),
            agent_kind: AgentKind::PiAgent,
            display_name: None,
            parent_session_id: None,
            root: header.cwd,
            started_at: parse_time(&header.timestamp),
        };
        Follower::open(path.to_path_buf(), Translator::default(), identity, now).map(Some)
    }
}

impl Source for PiLogs {
    fn poll(&mut self, now: DateTime<Utc>) -> Vec<AgentEvent> {
        self.discover(now);
        self.sessions.values_mut().flat_map(|session| session.poll(now)).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::AgentKind;
    use chrono::Duration;
    use std::fs;

    #[test]
    fn reports_the_start_time() {
        let base = std::env::temp_dir().join(format!("deskloft-{}", uuid::Uuid::new_v4()));
        let folder = base.join("sessions/--w--");
        fs::create_dir_all(&folder).unwrap();
        let line = r#"{"type":"session","id":"u1","timestamp":"2026-01-01T00:00:00Z","cwd":"/work"}"#;
        fs::write(folder.join("2026_u1.jsonl"), format!("{line}\n")).unwrap();
        let events = PiLogs::new(base.join("sessions"), "h1".into()).poll(Utc::now());
        fs::remove_dir_all(&base).unwrap();
        let expected = "2026-01-01T00:00:00Z".parse().unwrap();
        assert_eq!(events[0].payload.session_started_at, Some(expected));
    }

    #[test]
    fn follows_recent_sessions() {
        let base = std::env::temp_dir().join(format!("deskloft-{}", uuid::Uuid::new_v4()));
        let folder = base.join("sessions/--w--");
        fs::create_dir_all(&folder).unwrap();
        fs::create_dir_all(base.join("repo/.git")).unwrap();
        fs::write(base.join("repo/.git/HEAD"), "ref: refs/heads/main\n").unwrap();
        let repo = base.join("repo").display().to_string();
        let call = format!(
            r#"{{"type":"toolCall","id":"a","name":"read","arguments":{{"path":"{repo}/src/a.rs"}}}}"#
        );
        let log = [
            format!(r#"{{"type":"session","id":"u1","timestamp":"2026-01-01T00:00:00Z","cwd":"{repo}"}}"#),
            format!(
                r#"{{"type":"message","timestamp":"2026-01-01T00:00:01Z","message":{{"role":"assistant","stopReason":"toolUse","content":[{call}]}}}}"#
            ),
        ];
        fs::write(folder.join("2026_u1.jsonl"), log.join("\n") + "\n").unwrap();

        let new = || PiLogs::new(base.join("sessions"), "h1".into());
        let mut logs = new();
        let events = logs.poll(Utc::now());
        assert_eq!(events.len(), 2);
        let last = &events[1];
        assert_eq!(last.session_id, "pi:u1");
        assert_eq!(last.agent_kind, AgentKind::PiAgent);
        assert_eq!(last.payload.target.as_deref(), Some("src/a.rs"));
        assert_eq!(last.payload.git_branch.as_deref(), Some("main"));
        assert!(logs.poll(Utc::now()).is_empty());
        assert!(new().poll(Utc::now() + Duration::hours(1)).is_empty());
        fs::remove_dir_all(&base).unwrap();
    }
}
