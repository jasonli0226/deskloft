use std::collections::HashSet;
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, Instant};

use uuid::Uuid;

use super::*;
use crate::process::live_pids;
use crate::terminal::tmux::test_server::{wait_until, words};

const SIZE: Size = Size { cols: 80, rows: 24 };
const WAIT_LIMIT: Duration = Duration::from_secs(10);
/// Set for the child process of `the_client_gets_no_tokens`.
const CHILD: &str = "DESKLOFT_TEST_ATTACH_CHILD";

fn run(script: &str, args: &[&str]) -> (Attachment, mpsc::Receiver<Vec<u8>>) {
    let mut argv = words(&["sh", "-c", script, "sh"]);
    argv.extend(words(args));
    Attachment::open(argv, SIZE).unwrap()
}

async fn next(output: &mut mpsc::Receiver<Vec<u8>>) -> Option<Vec<u8>> {
    tokio::time::timeout(WAIT_LIMIT, output.recv()).await.expect("no output in time")
}

/// Reads the PID that a script prints first, followed by a newline.
async fn read_pid(output: &mut mpsc::Receiver<Vec<u8>>) -> u32 {
    let mut text = String::new();
    while !text.contains('\n') {
        text.push_str(std::str::from_utf8(&next(output).await.unwrap()).unwrap());
    }
    text.lines().next().unwrap().trim().parse().unwrap()
}

async fn read_all(mut output: mpsc::Receiver<Vec<u8>>) -> String {
    let mut bytes = Vec::new();
    while let Some(chunk) = next(&mut output).await {
        bytes.extend(chunk);
    }
    String::from_utf8(bytes).unwrap()
}

/// `live_pids` also lists zombies, so this proves that the client was reaped.
fn wait_until_reaped(pid: u32) {
    wait_until("the client's end", || live_pids(&[pid]) == Some(HashSet::new()));
}

struct TempFile(PathBuf);

impl TempFile {
    fn new() -> Self {
        Self(std::env::temp_dir().join(format!("deskloft-attach-{}", Uuid::new_v4())))
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[test]
fn sizes_are_clamped() {
    for ((cols, rows), expected) in [
        ((80, 24), (80, 24)),
        ((0, 0), (2, 1)),
        ((2, 1), (2, 1)),
        ((500, 300), (500, 300)),
        ((501, 301), (500, 300)),
        ((u64::MAX, u64::MAX), (500, 300)),
    ] {
        let size = Size::clamped(cols, rows);
        assert_eq!((size.cols, size.rows), expected);
    }
}

#[tokio::test]
async fn output_is_complete_and_in_order() {
    // More than the channel holds, so the reader has to wait in between.
    const LAST: u32 = 200_000;
    let (_attachment, output) = run("stty -opost; seq 1 $1", &[&LAST.to_string()]);
    let is_full = async {
        while output.len() < OUTPUT_CHUNKS {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    tokio::time::timeout(WAIT_LIMIT, is_full).await.expect("the channel is never full");

    let expected: String = (1..=LAST).map(|number| format!("{number}\n")).collect();

    assert!(read_all(output).await == expected);
}

#[tokio::test]
async fn dropping_ends_and_reaps_a_stubborn_client_without_waiting() {
    let (attachment, mut output) = run("trap '' HUP; echo $$; exec sleep 60", &[]);
    let pid = read_pid(&mut output).await;

    let start = Instant::now();
    drop(attachment);

    assert!(start.elapsed() < Duration::from_millis(100), "{:?}", start.elapsed());
    wait_until_reaped(pid);
}

#[tokio::test]
async fn closing_waits_until_the_client_is_reaped() {
    let (attachment, mut output) = run("trap '' HUP; echo $$; exec sleep 60", &[]);
    let pid = read_pid(&mut output).await;

    attachment.close().await;

    assert_eq!(live_pids(&[pid]), Some(HashSet::new()));
}

#[tokio::test]
async fn a_panic_ends_the_client() {
    let (attachment, mut output) = run("echo $$; exec sleep 60", &[]);
    let pid = read_pid(&mut output).await;

    let task = tokio::spawn(async move {
        let _attachment = attachment;
        panic!("expected by this test");
    });

    assert!(task.await.unwrap_err().is_panic());
    wait_until_reaped(pid);
}

/// An extra Enter could approve something.
#[tokio::test]
async fn detaching_types_nothing() {
    let typed = TempFile::new();
    // Survives the hangup for a moment, like a tmux server that still has the PTY open.
    let script = "trap '' HUP; stty raw -echo; echo $$; exec cat > \"$1\"";
    let (attachment, mut output) = run(script, &[typed.0.to_str().unwrap()]);
    let pid = read_pid(&mut output).await;
    attachment.write(b"yes").await.unwrap();
    let read = || std::fs::read(&typed.0).unwrap_or_default();
    wait_until("the input", || !read().is_empty());

    drop(attachment);

    wait_until_reaped(pid);
    assert_eq!(read(), b"yes");
}

#[tokio::test]
async fn stuck_input_blocks_nobody_else_and_ends_with_the_client() {
    let (stuck, mut output) = run("stty raw -echo; echo $$; exec sleep 60", &[]);
    let pid = read_pid(&mut output).await;
    let (other, mut echo) = run("stty raw -echo; echo $$; exec cat", &[]);
    read_pid(&mut echo).await;
    let bytes = vec![b'x'; 1024 * 1024];
    let mut write = Box::pin(stuck.write(&bytes));
    let waited = tokio::time::timeout(Duration::from_millis(300), &mut write).await;
    assert!(waited.is_err(), "the PTY took everything");

    other.write(b"hello").await.unwrap();
    assert_eq!(next(&mut echo).await.unwrap(), b"hello");

    crate::process::force_kill(pid).unwrap();
    let ended = tokio::time::timeout(WAIT_LIMIT, write).await.expect("still blocked");
    assert!(ended.is_err());
}

#[tokio::test]
async fn a_missing_program_is_an_error() {
    assert!(Attachment::open(words(&["/nonexistent/tmux"]), SIZE).is_err());
}

/// Runs itself again with secrets in the environment.
#[test]
fn the_client_gets_no_tokens() {
    if std::env::var_os(CHILD).is_some() {
        let print = async {
            let (_attachment, output) = run("env", &[]);
            println!("{}", read_all(output).await);
        };
        return tokio::runtime::Runtime::new().unwrap().block_on(print);
    }
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "terminal::attach::tests::the_client_gets_no_tokens", "--nocapture"])
        .env(CHILD, "kept")
        .env("TERM", "dumb")
        .env("DESKLOFT_TOKEN", "hidden-1")
        .env("DESKLOFT_CONTROL_TOKEN", "hidden-2")
        .env("TMUX", "hidden-3")
        .env("TMUX_PANE", "hidden-4")
        .env("CLAUDECODE", "hidden-5")
        .output()
        .unwrap();
    let env = String::from_utf8_lossy(&output.stdout);
    assert!(output.status.success() && env.contains("1 passed"), "{env}");
    let has = |line: &str| env.lines().any(|other| other.trim_end() == line);
    assert!(has("TERM=xterm-256color") && has("DESKLOFT_TEST_ATTACH_CHILD=kept"), "{env}");
    assert!(!env.contains("hidden-"));
}
