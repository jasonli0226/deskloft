//! Logging can block, for example on a full pipe, so it must not hold up the store.

use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use super::*;

/// Set for the child process of `the_session_limit_is_logged_without_the_lock`.
const CHILD: &str = "DESKLOFT_TEST_LIMIT_LOG_CHILD";

/// Runs itself again, because `tracing` turns off a log call for the whole process if a test
/// without a subscriber reaches it first.
#[test]
fn the_session_limit_is_logged_without_the_lock() {
    if std::env::var_os(CHILD).is_some() {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        return runtime.block_on(check_limit_log());
    }
    let test = "desk::tests::store_lock::the_session_limit_is_logged_without_the_lock";
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", test])
        .env(CHILD, "1")
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(output.status.success(), "{stdout}");
    assert!(stdout.contains("1 passed"), "{stdout}");
}

async fn check_limit_log() {
    let store = LabStore::with_lan(false, false);
    let start = |id: String| event(&id, EventKind::SessionStart, Utc::now());
    store.ingest_all((0..MAX_SESSIONS).map(|index| start(format!("s{index}"))).collect()).await;

    let (free, blocked) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
    let writer = {
        let (store, free, blocked) = (store.clone(), free.clone(), blocked.clone());
        move || {
            let count = if store.sessions.try_read().is_ok() { &free } else { &blocked };
            count.fetch_add(1, Ordering::Relaxed);
            std::io::sink()
        }
    };
    let subscriber = tracing_subscriber::fmt().with_writer(writer).finish();
    let _guard = tracing::subscriber::set_default(subscriber);

    store.ingest(start("one".into())).await;
    store.ingest_all(vec![start("two".into()), start("three".into())]).await;

    assert_eq!((free.load(Ordering::Relaxed), blocked.load(Ordering::Relaxed)), (2, 0));
}

/// Watchers find nothing most of the time.
#[tokio::test]
async fn an_empty_batch_does_not_wait_for_the_store() {
    let store = LabStore::with_lan(false, false);
    let _held = store.sessions.write().await;
    let limit = std::time::Duration::from_millis(200);
    let done = tokio::time::timeout(limit, store.ingest_all(Vec::new())).await;
    assert!(done.is_ok(), "waits for the lock");
}
