//! Polling loop shared by adapters that read local transcripts.

use std::path::Path;
use std::time::Duration;

use chrono::{DateTime, Utc};

use crate::model::AgentEvent;
use crate::state::LabStore;

const POLL_INTERVAL: Duration = Duration::from_secs(1);

pub trait Source: Send + 'static {
    /// Returns events for everything written since the last call.
    fn poll(&mut self, now: DateTime<Utc>) -> Vec<AgentEvent>;
}

/// Forwards activity to the store until the process exits.
pub async fn watch(store: LabStore, mut source: impl Source) {
    let mut interval = tokio::time::interval(POLL_INTERVAL);
    loop {
        interval.tick().await;
        let polled = tokio::task::spawn_blocking(move || {
            let events = source.poll(Utc::now());
            (source, events)
        })
        .await;
        let events = match polled {
            Ok((returned, events)) => {
                source = returned;
                events
            }
            Err(error) => {
                tracing::error!(%error, "transcript watcher stopped");
                return;
            }
        };
        for event in events {
            store.ingest(event).await;
        }
    }
}

pub fn modified_since(path: &Path, limit: DateTime<Utc>) -> bool {
    path.metadata()
        .and_then(|metadata| metadata.modified())
        .is_ok_and(|modified| DateTime::<Utc>::from(modified) >= limit)
}
