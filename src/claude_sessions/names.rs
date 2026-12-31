//! Names the task of each Claude Code desk. A session has a name in its session file. A sub-agent
//! has a description in a file next to its transcript, below `~/.claude/projects`.
//!
//! Neither format is documented. Without a name, the desk shows something else.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;

use serde_json::Value;

use super::SessionFile;
use crate::model::{AgentKind, AgentSession, ServerMessage};
use crate::redact::redact_text;
use crate::state::LabStore;

/// Far above the size of a real file.
const MAX_META_BYTES: u64 = 64 * 1024;

/// The name of each session with a file. `None` if the file has no name.
pub(super) fn session_names(files: &[SessionFile]) -> HashMap<String, Option<String>> {
    files
        .iter()
        .map(|file| (file.session_id.clone(), file.name.as_str().and_then(clean)))
        .collect()
}

/// Descriptions of `subagents`, by session ID. Those without a description are left out.
pub(super) fn subagent_names(
    projects: &Path,
    subagents: Vec<String>,
) -> HashMap<String, Option<String>> {
    if subagents.is_empty() {
        return HashMap::new();
    }
    let Ok(entries) = fs::read_dir(projects) else {
        return HashMap::new();
    };
    // The folder of a project cannot be told from the workspace, which can change.
    let folders: Vec<_> = entries.flatten().map(|entry| entry.path()).collect();
    subagents
        .into_iter()
        .filter_map(|id| {
            let file = meta_file(&id)?;
            let name = folders.iter().find_map(|folder| read_description(&folder.join(&file)))?;
            Some((id, Some(name)))
        })
        .collect()
}

/// The file of a sub-agent within the folder of its project. The ID comes from an event, so it
/// must not lead to another folder.
fn meta_file(session_id: &str) -> Option<String> {
    let (parent, agent) = session_id.split_once(':')?;
    let is_plain = |id: &str| {
        !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
    };
    (is_plain(parent) && is_plain(agent))
        .then(|| format!("{parent}/subagents/agent-{agent}.meta.json"))
}

fn read_description(path: &Path) -> Option<String> {
    let mut content = Vec::new();
    File::open(path).ok()?.take(MAX_META_BYTES).read_to_end(&mut content).ok()?;
    let meta: Value = serde_json::from_slice(&content).ok()?;
    clean(meta.get("description")?.as_str()?)
}

/// The text can come from a prompt.
fn clean(name: &str) -> Option<String> {
    Some(redact_text(name)).filter(|name| !name.is_empty())
}

fn is_local(session: &AgentSession, host_id: &str) -> bool {
    session.agent_kind == AgentKind::ClaudeCode && session.host_id == host_id
}

impl LabStore {
    /// Sub-agents that still need a name. Theirs does not change.
    pub(super) async fn unnamed_subagents(&self, host_id: &str) -> Vec<String> {
        let sessions = self.sessions.read().await;
        sessions
            .values()
            .filter(|s| is_local(s, host_id) && s.parent_session_id.is_some())
            .filter(|s| s.task_name.is_none())
            .map(|s| s.session_id.clone())
            .collect()
    }

    /// Sets the names that changed. Sessions that are not in `names` keep theirs.
    pub(super) async fn name_tasks(
        &self,
        host_id: &str,
        names: HashMap<String, Option<String>>,
    ) {
        let is_changed = |session: &AgentSession| {
            is_local(session, host_id)
                && names.get(&session.session_id).is_some_and(|name| *name != session.task_name)
        };
        if !self.sessions.read().await.values().any(is_changed) {
            return;
        }
        let mut sessions = self.sessions.write().await;
        for session in sessions.values_mut().filter(|session| is_changed(session)) {
            session.task_name = names[&session.session_id].clone();
            let _ = self.tx.send(ServerMessage::SessionUpsert { session: session.clone() });
        }
    }
}
