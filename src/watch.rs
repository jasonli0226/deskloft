//! Polling loop shared by adapters that read local transcripts.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;
use std::time::Duration;

use chrono::{DateTime, Utc};
use tokio::time::MissedTickBehavior;

use crate::model::AgentEvent;
use crate::sources::Reporter;
use crate::state::LabStore;

const POLL_INTERVAL: Duration = Duration::from_secs(1);
/// Keeps a source that fails every time from filling the log.
pub const RETRY_DELAY: Duration = Duration::from_secs(5);

pub trait Source: Send + 'static {
    /// Returns events for everything written since the last call.
    fn poll(&mut self, now: DateTime<Utc>) -> Vec<AgentEvent>;
}

/// Forwards activity to the store until the process exits. After a panic, the same source goes
/// on: it has already read the line that it could not handle, and a new one would read old
/// events again and count them twice.
pub async fn watch(store: LabStore, mut source: impl Source, reporter: Reporter) {
    let mut interval = tokio::time::interval(POLL_INTERVAL);
    interval.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        interval.tick().await;
        let polled = tokio::task::spawn_blocking(move || {
            let events = catch_unwind(AssertUnwindSafe(|| source.poll(Utc::now())));
            (source, events)
        })
        .await;
        let events = match polled {
            Ok((returned, events)) => {
                source = returned;
                events
            }
            Err(error) => {
                // Only when the runtime shuts down.
                tracing::debug!(%error, "transcript watcher stopped");
                return;
            }
        };
        match events {
            Ok(events) => {
                store.ingest_all(events).await;
                reporter.polled();
            }
            // The panic hook has already written the reason.
            Err(_) => {
                reporter.failed();
                tracing::error!(source = reporter.name(), "transcript watcher failed; trying again");
                tokio::time::sleep(RETRY_DELAY).await;
            }
        }
    }
}

pub fn modified_since(path: &Path, limit: DateTime<Utc>) -> bool {
    path.metadata()
        .and_then(|metadata| metadata.modified())
        .is_ok_and(|modified| DateTime::<Utc>::from(modified) >= limit)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Fails on its second poll, like an adapter that meets a line it cannot handle.
    struct Flaky(u32);

    impl Source for Flaky {
        fn poll(&mut self, _: DateTime<Utc>) -> Vec<AgentEvent> {
            self.0 += 1;
            assert_ne!(self.0, 2, "expected by the test");
            let event = serde_json::json!({
                "eventId": format!("e{}", self.0), "sessionId": "s1", "hostId": "h1",
                "agentKind": "codex", "timestamp": Utc::now(), "type": "tool_start",
            });
            vec![serde_json::from_value(event).unwrap()]
        }
    }

    #[tokio::test]
    async fn a_source_goes_on_after_a_panic_and_reports_it() {
        let store = LabStore::with_lan(false, false);
        let reporter = store.sources.register("Codex");
        let watcher = tokio::spawn(watch(store.clone(), Flaky(0), reporter));
        let is_ok = || store.sources.health(Utc::now())[0].ok;
        let tool_calls = || async {
            store.snapshot().await.first().map_or(0, |session| session.metrics.tool_calls)
        };

        let deadline = tokio::time::Instant::now() + RETRY_DELAY * 3;
        let mut was_reported = false;
        // The third poll shows that the same source went on.
        while tool_calls().await < 2 {
            assert!(tokio::time::Instant::now() < deadline, "the source did not go on");
            was_reported |= !is_ok();
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(was_reported);
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(is_ok());
        watcher.abort();
    }
}
