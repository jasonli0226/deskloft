//! The routes and the periodic task sync at the same time.

use super::*;

/// No tmux server has this name, and nothing here asks for one.
fn idle_terminals() -> Terminals {
    Terminals::new(Tmux::new(format!("deskloft-test-{}", Uuid::new_v4())))
}

#[tokio::test]
async fn a_waiting_sync_applies_the_newest_list() {
    let store = LabStore::with_lan(false, false);
    let terminals = idle_terminals();
    let (removed, launched) = (running(), running());
    insert(&terminals, &removed).await;
    let mut rx = store.subscribe();

    let order = store.desk_order.lock().await;
    let sync = {
        let (store, terminals) = (store.clone(), terminals.clone());
        tokio::spawn(async move { store.sync_desks(&terminals).await })
    };
    tokio::task::yield_now().await;
    forget(&terminals, removed.meta.terminal_id).await;
    insert(&terminals, &launched).await;
    drop(order);
    sync.await.unwrap();

    let messages = received(&mut rx);
    assert!(
        matches!(&messages[..], [ServerMessage::SessionUpsert { session }]
            if session.session_id == desk_id(&launched)),
        "{messages:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn overlapping_syncs_never_undo_a_newer_one() {
    const CALLERS: usize = 8;
    const ROUNDS: usize = 40;
    let store = LabStore::with_lan(false, false);
    let terminals = idle_terminals();
    let periodic = {
        let (store, terminals) = (store.clone(), terminals.clone());
        tokio::spawn(async move {
            loop {
                store.sync_desks(&terminals).await;
                tokio::task::yield_now().await;
            }
        })
    };

    let callers = (0..CALLERS).map(|_| {
        let (store, terminals) = (store.clone(), terminals.clone());
        tokio::spawn(async move {
            for _ in 0..ROUNDS {
                let terminal = running();
                let id = desk_id(&terminal);
                insert(&terminals, &terminal).await;
                store.sync_desks(&terminals).await;
                assert!(session_ids(&store).await.contains(&id), "a new desk is missing");
                forget(&terminals, terminal.meta.terminal_id).await;
                store.sync_desks(&terminals).await;
                assert!(!session_ids(&store).await.contains(&id), "a removed desk is back");
            }
        })
    });
    for caller in callers.collect::<Vec<_>>() {
        caller.await.unwrap();
    }
    periodic.abort();
}
