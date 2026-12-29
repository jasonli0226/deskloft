//! Launches in progress. The agent may already write its log while the store does not know its
//! terminal yet. Its session would then look like that of an earlier launch in the same folder.

use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use super::matching::launch_folders;
use super::{folder_facts, FOLDER_TIME_LIMIT};
use crate::model::{AgentKind, AgentSession};
use crate::state::LabStore;
use crate::terminal::run_blocking;

/// What is known about an agent before it starts.
#[derive(Debug, Clone)]
pub(crate) struct Pending {
    id: u64,
    agent_kind: AgentKind,
    /// Like the folders of `Launch`.
    folders: Vec<String>,
}

impl Pending {
    /// Whether `session` may be this agent, going by its kind and folder.
    pub fn may_be(&self, session: &AgentSession) -> bool {
        session.agent_kind == self.agent_kind
            && session.session_folder.as_ref().is_some_and(|folder| self.folders.contains(folder))
    }
}

/// The launches in progress. Clones share the same state.
#[derive(Debug, Clone, Default)]
pub(crate) struct PendingLaunches(Arc<Mutex<State>>);

#[derive(Debug, Default)]
struct State {
    next_id: u64,
    launches: Vec<Pending>,
}

impl PendingLaunches {
    fn add(&self, agent_kind: AgentKind, folders: Vec<String>) -> PendingLaunch {
        let mut state = self.lock();
        let id = state.next_id;
        state.next_id += 1;
        state.launches.push(Pending { id, agent_kind, folders });
        PendingLaunch { id, all: self.clone() }
    }

    pub fn list(&self) -> Vec<Pending> {
        self.lock().launches.clone()
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Keeps a launch announced. Dropping it withdraws the launch, however the launch ended.
#[must_use = "dropping this withdraws the launch"]
#[derive(Debug)]
pub struct PendingLaunch {
    id: u64,
    all: PendingLaunches,
}

impl Drop for PendingLaunch {
    fn drop(&mut self) {
        self.all.lock().launches.retain(|pending| pending.id != self.id);
    }
}

impl LabStore {
    /// Announces an agent that is about to start in `workspace`. Until the result is dropped, no
    /// session of its kind gets a terminal by this folder. Drop it only after the sync that
    /// makes the terminal known, or once the launch has failed.
    pub async fn announce_launch(&self, kind: AgentKind, workspace: &Path) -> PendingLaunch {
        let folder = workspace.to_path_buf();
        let facts = run_blocking(FOLDER_TIME_LIMIT, move || folder_facts(&folder)).await;
        let repo_root = facts.unwrap_or_default().repo_root;
        self.pending.add(kind, launch_folders(workspace, repo_root.as_deref()))
    }
}
