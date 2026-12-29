//! Counts the open terminal sockets, and closes them when the hub stops.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::watch;
use uuid::Uuid;

pub const MAX_VIEWERS: usize = 8;

#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Until the first resize message.
    pub first_resize: Duration,
    /// How long the client may block output, or the terminal may block input.
    pub blocked: Duration,
    /// How long the client may take to answer a close frame when the hub stops.
    pub hub_stop: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            first_resize: Duration::from_secs(5),
            blocked: Duration::from_secs(10),
            hub_stop: Duration::from_secs(1),
        }
    }
}

/// The open terminal sockets. Clones share the same state.
#[derive(Clone)]
pub struct Viewers {
    pub limits: Limits,
    /// Per terminal, without zeros.
    counts: Arc<watch::Sender<HashMap<Uuid, usize>>>,
    stopping: Arc<watch::Sender<bool>>,
}

impl Viewers {
    pub fn new(limits: Limits) -> Self {
        Self { limits, counts: Arc::default(), stopping: Arc::default() }
    }

    /// Takes a place, or returns `None` if the terminal has `MAX_VIEWERS` already.
    pub fn join(&self, terminal_id: Uuid) -> Option<Place> {
        let joined = self.counts.send_if_modified(|counts| {
            let count = counts.entry(terminal_id).or_default();
            let free = *count < MAX_VIEWERS;
            *count += usize::from(free);
            free
        });
        joined.then(|| Place { viewers: self.clone(), terminal_id })
    }

    /// Asks every socket to close, also those that are opened later.
    pub fn stop(&self) {
        self.stopping.send_replace(true);
    }

    /// Completes after `stop`.
    pub async fn stopping(&self) {
        // Cannot fail, because `self` keeps the sender.
        let _ = self.stopping.subscribe().wait_for(|stopping| *stopping).await;
    }

    /// Completes when no place is taken.
    pub async fn all_gone(&self) {
        let _ = self.counts.subscribe().wait_for(HashMap::is_empty).await;
    }
}

/// One viewer's place, free again when this is dropped.
pub struct Place {
    viewers: Viewers,
    terminal_id: Uuid,
}

impl Drop for Place {
    fn drop(&mut self) {
        self.viewers.counts.send_modify(|counts| {
            if let Some(count) = counts.get_mut(&self.terminal_id) {
                *count -= 1;
                if *count == 0 {
                    counts.remove(&self.terminal_id);
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_dropped_place_is_free_again() {
        let viewers = Viewers::new(Limits::default());
        let (full, other) = (Uuid::new_v4(), Uuid::new_v4());
        let mut places: Vec<_> = (0..MAX_VIEWERS).map(|_| viewers.join(full).unwrap()).collect();
        assert!(viewers.join(full).is_none());
        assert!(viewers.join(other).is_some());

        places.pop();
        places.push(viewers.join(full).unwrap());
        assert!(viewers.join(full).is_none());

        drop(places);
        viewers.all_gone().await;
        assert!(viewers.counts.borrow().is_empty());
    }
}
