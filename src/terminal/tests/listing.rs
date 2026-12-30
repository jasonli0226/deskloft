//! How a listing changes the known terminals. Needs no tmux.

use super::*;

fn pane(terminal: &Terminal, pid: u32, dead: bool) -> Pane {
    let meta = terminal.meta.clone();
    Pane { meta, pid, dead }
}

fn known(terminals: &[Terminal]) -> Registry {
    let entry = |terminal: &Terminal| (terminal.meta.terminal_id, terminal.clone());
    terminals.iter().map(entry).collect()
}

#[test]
fn keeps_state_when_tmux_cannot_answer() {
    let before = known(&[
        terminal(TerminalStatus::Running, Some(7)),
        terminal(TerminalStatus::Exited, None),
        terminal(TerminalStatus::Lost, None),
    ]);

    let after = apply_listing(&before, Err(io::Error::other("no answer")));

    assert_eq!(after, before);
}

#[test]
fn missing_sessions_are_lost() {
    let running = terminal(TerminalStatus::Running, Some(7));
    let gone = [
        terminal(TerminalStatus::Running, Some(8)),
        terminal(TerminalStatus::Exited, None),
    ];
    let before = known(&[running.clone(), gone[0].clone(), gone[1].clone()]);

    let listing = Listing::Panes(vec![pane(&running, 7, false)]);
    let after = apply_listing(&before, Ok(listing));

    assert_eq!(after.len(), 3);
    assert_eq!(after[&running.meta.terminal_id], running);
    for terminal in &gone {
        let lost = &after[&terminal.meta.terminal_id];
        assert_eq!((lost.status, lost.pid), (TerminalStatus::Lost, None));
    }
    let after = apply_listing(&before, Ok(Listing::NoServer));
    assert!(after.values().all(|t| t.status == TerminalStatus::Lost));
}

#[test]
fn lost_terminals_can_come_back() {
    let lost = [(); 2].map(|()| terminal(TerminalStatus::Lost, None));

    let panes = vec![pane(&lost[0], 7, false), pane(&lost[1], 8, true)];
    let after = apply_listing(&known(&lost), Ok(Listing::Panes(panes)));

    let state = |index: usize| {
        let terminal = &after[&lost[index].meta.terminal_id];
        (terminal.status, terminal.pid)
    };
    assert_eq!(state(0), (TerminalStatus::Running, Some(7)));
    assert_eq!(state(1), (TerminalStatus::Exited, None));
}

#[test]
fn logs_a_failure_once() {
    assert!(is_new_failure(None, Some("a")));
    assert!(!is_new_failure(Some("a"), Some("a")));
    assert!(is_new_failure(Some("a"), Some("b")));
    assert!(!is_new_failure(Some("a"), None));
    assert!(!is_new_failure(None, None));
}

#[tokio::test]
async fn listing_fails_at_once_when_slot_is_busy() {
    let terminals = Terminals::new(broken_tmux());
    let _held = terminals.inner.listing.lock().await;
    let start = Instant::now();

    let error = terminals.list().await.err().expect("busy slot must fail");

    assert_eq!(error.kind(), io::ErrorKind::TimedOut);
    assert!(start.elapsed() < Duration::from_secs(1), "{:?}", start.elapsed());
}
