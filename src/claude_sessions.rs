//! Finds what the Claude Code hooks missed, for example while the hub was stopped. Claude Code
//! keeps a small file for each running session in `~/.claude/sessions`, with its status.
//!
//! Hooks tell more and come first. This only corrects a desk that still differs from the file
//! some time after the status changed. The format is not documented, so files that do not fit
//! are skipped.

mod correct;
mod names;

use std::collections::{HashMap, HashSet};
use std::fs;
use std::panic::AssertUnwindSafe;
use std::path::{Path, PathBuf};
use std::time::Duration as StdDuration;

use chrono::{DateTime, Duration, Utc};
use futures_util::FutureExt;
use serde::Deserialize;
use serde_json::Value;
use tokio::time::MissedTickBehavior;

use crate::model::AgentEvent;
use crate::process::is_claude;
use crate::sources::Reporter;
use crate::state::LabStore;
use crate::watch::RETRY_DELAY;
use crate::{git, hook, install};

const POLL_INTERVAL: StdDuration = StdDuration::from_secs(1);
/// Leaves the hooks enough time to report a change first.
const HOOK_GRACE: Duration = Duration::seconds(3);
/// Other kinds, such as background workers, may have nobody at a prompt.
const INTERACTIVE: &str = "interactive";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Idle,
    Busy,
    /// Shows a permission prompt or a question.
    Waiting,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionFile {
    pid: u32,
    session_id: String,
    cwd: PathBuf,
    kind: String,
    status: Status,
    #[serde(with = "chrono::serde::ts_milliseconds")]
    status_updated_at: DateTime<Utc>,
    /// Any type, because a file with an unexpected name still tells the status.
    #[serde(default)]
    name: Value,
}

/// `$CLAUDE_CONFIG_DIR/sessions`, or `~/.claude/sessions`.
pub fn sessions_dir() -> Option<PathBuf> {
    Some(install::default_settings_path().ok()?.with_file_name("sessions"))
}

/// Corrects the store until the process exits.
pub async fn watch(store: LabStore, sessions_dir: PathBuf, reporter: Reporter) {
    let mut watcher = Watcher::new(sessions_dir, hook::host_name(), is_claude);
    let mut interval = tokio::time::interval(POLL_INTERVAL);
    interval.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        interval.tick().await;
        let polled = AssertUnwindSafe(watcher.poll(&store, Utc::now())).catch_unwind().await;
        if polled.is_ok_and(|was_read| was_read) {
            reporter.polled();
            continue;
        }
        reporter.failed();
        tracing::error!(source = reporter.name(), "watcher failed; trying again");
        tokio::time::sleep(RETRY_DELAY).await;
    }
}

struct Watcher {
    sessions_dir: PathBuf,
    host_id: String,
    /// Whether a process is Claude Code. A crash leaves the file, and the PID can be reused.
    is_running: fn(u32) -> bool,
    /// The last status change that was compared, by session. A desk that the user dismissed
    /// comes back only after another change.
    compared: HashMap<String, DateTime<Utc>>,
    /// Sessions whose process is gone.
    ended: HashSet<(u32, String)>,
}

impl Watcher {
    fn new(sessions_dir: PathBuf, host_id: String, is_running: fn(u32) -> bool) -> Self {
        Self {
            sessions_dir,
            host_id,
            is_running,
            compared: HashMap::new(),
            ended: HashSet::new(),
        }
    }

    /// Returns whether the files could be read.
    async fn poll(&mut self, store: &LabStore, now: DateTime<Utc>) -> bool {
        let folder = self.sessions_dir.clone();
        let Ok(files) = tokio::task::spawn_blocking(move || read_sessions(&folder)).await else {
            return false;
        };
        self.compared.retain(|id, _| files.iter().any(|file| file.session_id == *id));
        self.ended.retain(|(pid, id)| {
            files.iter().any(|file| file.pid == *pid && file.session_id == *id)
        });
        let session_names = names::session_names(&files);
        for file in files {
            if now - file.status_updated_at >= HOOK_GRACE {
                self.compare(store, file, now).await;
            }
        }
        store.name_tasks(&self.host_id, session_names).await;
        self.name_subagents(store).await
    }

    /// Returns whether the files could be read.
    async fn name_subagents(&self, store: &LabStore) -> bool {
        let unnamed = store.unnamed_subagents(&self.host_id).await;
        let projects = self.sessions_dir.with_file_name("projects");
        let read = tokio::task::spawn_blocking(move || names::subagent_names(&projects, unnamed));
        let Ok(found) = read.await else { return false };
        store.name_tasks(&self.host_id, found).await;
        true
    }

    async fn compare(&mut self, store: &LabStore, file: SessionFile, now: DateTime<Utc>) {
        let key = (file.pid, file.session_id.clone());
        if self.ended.contains(&key) {
            return;
        }
        let is_new_status =
            self.compared.get(&file.session_id) != Some(&file.status_updated_at);
        if store.differs_from(&file, &self.host_id, is_new_status).await {
            let (is_running, pid, folder) = (self.is_running, file.pid, file.cwd.clone());
            let checked = tokio::task::spawn_blocking(move || {
                is_running(pid).then(|| git::branch(&folder))
            });
            // Neither a crashed session nor a reused PID may bring a desk back.
            let Some(branch) = checked.await.ok().flatten() else {
                self.ended.insert(key);
                return;
            };
            let event = AgentEvent::from_session_file(&file, &self.host_id, branch, now);
            store.correct(&file, event, is_new_status).await;
        }
        self.compared.insert(file.session_id, file.status_updated_at);
    }
}

fn read_sessions(folder: &Path) -> Vec<SessionFile> {
    // The folder is missing when Claude Code is not installed.
    let Ok(entries) = fs::read_dir(folder) else {
        return Vec::new();
    };
    entries
        .flatten()
        .map(|entry| entry.path())
        // The folder also holds keys, which must not be read.
        .filter(|path| path.extension().is_some_and(|extension| extension == "json"))
        .filter_map(|path| fs::read(path).ok())
        .filter_map(|content| serde_json::from_slice::<SessionFile>(&content).ok())
        .filter(|file| file.kind == INTERACTIVE && !file.session_id.is_empty())
        .collect()
}

#[cfg(test)]
mod tests;
