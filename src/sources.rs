//! Tells which of the watchers that look for agents still work. Without this, a dead watcher and
//! a machine without agents look the same.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use chrono::{DateTime, Duration, Utc};
use serde::Serialize;

/// Sources are polled every second. Longer than a slow poll of large logs.
const STALE_AFTER: Duration = Duration::seconds(15);

#[derive(Debug, Clone, Default)]
pub struct Sources(Arc<Mutex<Known>>);

#[derive(Debug, Default)]
struct Known {
    watchers: Vec<Watcher>,
    last_hook_at: Option<DateTime<Utc>>,
}

#[derive(Debug)]
struct Watcher {
    name: &'static str,
    started_at: DateTime<Utc>,
    last_poll_at: Option<DateTime<Utc>>,
    has_failed: bool,
}

/// What the health route reports about one source.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SourceHealth {
    pub name: &'static str,
    pub ok: bool,
    /// The last poll that did not fail.
    pub last_poll_at: Option<DateTime<Utc>>,
}

/// Reports the polls of one watcher.
#[derive(Debug, Clone)]
pub struct Reporter {
    sources: Sources,
    index: usize,
}

impl Sources {
    pub fn register(&self, name: &'static str) -> Reporter {
        let mut known = self.lock();
        known.watchers.push(Watcher {
            name,
            started_at: Utc::now(),
            last_poll_at: None,
            has_failed: false,
        });
        Reporter { sources: self.clone(), index: known.watchers.len() - 1 }
    }

    pub fn hook_received(&self) {
        self.lock().last_hook_at = Some(Utc::now());
    }

    pub fn last_hook_at(&self) -> Option<DateTime<Utc>> {
        self.lock().last_hook_at
    }

    pub fn health(&self, now: DateTime<Utc>) -> Vec<SourceHealth> {
        let known = self.lock();
        known
            .watchers
            .iter()
            .map(|watcher| {
                // A poll that hangs reports nothing at all.
                let silent_for = now - watcher.last_poll_at.unwrap_or(watcher.started_at);
                SourceHealth {
                    name: watcher.name,
                    ok: !watcher.has_failed && silent_for < STALE_AFTER,
                    last_poll_at: watcher.last_poll_at,
                }
            })
            .collect()
    }

    /// The data stays usable if a thread panicked with the lock.
    fn lock(&self) -> MutexGuard<'_, Known> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Reporter {
    pub fn name(&self) -> &'static str {
        self.sources.lock().watchers[self.index].name
    }

    pub fn polled(&self) {
        let watcher = &mut self.sources.lock().watchers[self.index];
        watcher.last_poll_at = Some(Utc::now());
        watcher.has_failed = false;
    }

    pub fn failed(&self) {
        self.sources.lock().watchers[self.index].has_failed = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_source_is_ok_until_it_fails_or_goes_silent() {
        let sources = Sources::default();
        let codex = sources.register("Codex");
        sources.register("Pi");
        let ok = |after: Duration| -> Vec<bool> {
            sources.health(Utc::now() + after).iter().map(|source| source.ok).collect()
        };
        assert_eq!(ok(Duration::zero()), [true, true], "the first poll can take a moment");
        assert_eq!(ok(STALE_AFTER), [false, false], "a hanging poll reports nothing");

        codex.failed();
        assert_eq!(ok(Duration::zero()), [false, true]);
        assert_eq!(sources.health(Utc::now())[0].last_poll_at, None);
        codex.polled();
        assert_eq!(ok(Duration::zero()), [true, true]);
        assert!(sources.health(Utc::now())[0].last_poll_at.is_some());
    }
}
