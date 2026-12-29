//! What a viewer can do with the mouse and the keys, through a real attach client.

use std::time::Duration;

use tokio::sync::mpsc;

use crate::terminal::attach::{Attachment, Size};
use crate::terminal::tmux::test_server::{wait_until, TestServer};
use crate::terminal::tmux::TerminalMeta;

const SIZE: Size = Size { cols: 80, rows: 24 };
const WAIT_LIMIT: Duration = Duration::from_secs(5);
/// Lets tmux open a menu before the next event, like a person does.
const EVENT_DELAY: Duration = Duration::from_millis(20);
/// The tables that tmux uses while the prefix is off. The user's `EDITOR` selects one of the
/// copy modes.
const TABLES: [&str; 3] = ["root", "copy-mode", "copy-mode-vi"];
const FORBIDDEN: [&str; 17] = [
    "display-menu",
    "display-popup",
    "command-prompt",
    "confirm-before",
    "choose-",
    "customize-mode",
    "run-shell",
    "split-window",
    "new-window",
    "new-session",
    "new-pane",
    "kill-",
    "respawn-",
    "swap-",
    "move-",
    "break-pane",
    "join-pane",
];
/// Mouse buttons as xterm encodes them.
const LEFT: u8 = 0;
const RIGHT: u8 = 2;
const ALT_RIGHT: u8 = 10;
const DRAG: u8 = 32;
const WHEEL_UP: u8 = 64;
const WHEEL_DOWN: u8 = 65;
/// Prints more than a screen. The last line is at the bottom, above the cursor.
const LINES: &str = "seq -f 'word%g' 1 100; exec cat";

struct Viewer<'a> {
    server: &'a TestServer,
    attachment: Attachment,
    output: mpsc::Receiver<Vec<u8>>,
}

impl<'a> Viewer<'a> {
    async fn attach(server: &'a TestServer, meta: &TerminalMeta) -> Self {
        let argv = server.tmux.attach_argv(meta.terminal_id);
        let (attachment, output) = Attachment::open(argv, SIZE).unwrap();
        let viewer = Self { server, attachment, output };
        wait_until("the viewer", || !server.query(&["list-clients"]).is_empty());
        viewer
    }

    async fn send(&self, keys: &str) {
        // Fails if the session is gone, which the callers notice.
        let _ = self.attachment.write(keys.as_bytes()).await;
        tokio::time::sleep(EVENT_DELAY).await;
    }

    async fn press(&self, button: u8, column: u8, row: u8) {
        self.send(&format!("\x1b[<{button};{column};{row}M")).await;
    }

    async fn release(&self, button: u8, column: u8, row: u8) {
        self.send(&format!("\x1b[<{button};{column};{row}m")).await;
    }

    /// Whether `text` is shown before the client ends or the time is up.
    async fn shows(&mut self, text: &str) -> bool {
        let search = async {
            let mut shown = Vec::new();
            while let Some(chunk) = self.output.recv().await {
                shown.extend(chunk);
                if String::from_utf8_lossy(&shown).contains(text) {
                    return true;
                }
            }
            false
        };
        tokio::time::timeout(WAIT_LIMIT, search).await.unwrap_or(false)
    }

    fn format(&self, format: &str) -> String {
        self.server.query(&["list-panes", "-a", "-F", format]).trim().to_owned()
    }

    fn wait_for_copy_mode(&self, expected: &str) {
        wait_until("copy mode", || self.format("#{pane_in_mode}") == expected);
    }
}

fn launch(server: &TestServer, script: &str) -> TerminalMeta {
    server.launch(&["/bin/sh", "-c", script])
}

#[tokio::test]
async fn the_mouse_opens_no_menu() {
    let Some(server) = TestServer::new() else {
        return;
    };
    let meta = launch(&server, "exec cat");
    let agent = server.pane(&meta).pid.to_string();
    let mut viewer = Viewer::attach(&server, &meta).await;

    // The buttons alternate, because tmux takes a fast second press for a double click.
    let buttons = [RIGHT, ALT_RIGHT].into_iter().cycle();
    // The menu would open around the pointer, so one of the rows is "Horizontal Split".
    for (row, button) in (1..=24).zip(buttons.clone()) {
        viewer.press(button, 40, 5).await;
        viewer.press(button + DRAG, 40, row).await;
        viewer.release(button, 40, row).await;
    }
    // The shortcuts of "Horizontal Split", "Respawn" and "Kill", with each button.
    for (key, button) in ["h", "R", "X", "h", "R", "X"].into_iter().zip(buttons) {
        viewer.press(button, 40, 5).await;
        viewer.send(key).await;
        viewer.release(button, 40, 5).await;
    }
    viewer.send("\nstill-here\n").await;

    assert!(viewer.shows("still-here").await, "the session has ended");
    assert_eq!(viewer.format("#{pane_pid} #{pane_dead}"), format!("{agent} 0"));
}

/// The second launch reaches a server whose bindings are already changed.
#[test]
fn no_reachable_binding_can_change_the_session() {
    let Some(server) = TestServer::new() else {
        return;
    };
    for _ in 0..2 {
        launch(&server, "exec cat");

        for table in TABLES {
            let bindings = server.query(&["list-keys", "-T", table]);
            assert!(bindings.contains("WheelUpPane"), "{table}: {bindings}");
            for binding in bindings.lines() {
                let found = FORBIDDEN.iter().find(|command| binding.contains(**command));
                assert_eq!(found, None, "{binding}");
            }
        }
    }
}

#[tokio::test]
async fn the_wheel_scrolls_and_copy_mode_can_be_left() {
    let Some(server) = TestServer::new() else {
        return;
    };
    let meta = launch(&server, LINES);
    let mut viewer = Viewer::attach(&server, &meta).await;
    assert!(viewer.shows("word100").await);

    for leave in ["q", "\x1b[<65;40;5M"] {
        viewer.press(WHEEL_UP, 40, 5).await;
        viewer.wait_for_copy_mode("1");
        viewer.press(WHEEL_UP, 40, 5).await;
        wait_until("the scrolling", || viewer.format("#{scroll_position}") == "5");

        viewer.send(leave).await;
        viewer.wait_for_copy_mode("0");
    }
    viewer.press(WHEEL_DOWN, 40, 5).await;
    assert_eq!(viewer.format("#{pane_in_mode}"), "0");

    viewer.send("typed-again\n").await;
    assert!(viewer.shows("typed-again").await);
}

/// The web client shows a hint while it has this title; see `terminalInput.ts`.
#[tokio::test]
async fn the_title_tells_that_typing_is_ignored() {
    let Some(server) = TestServer::new() else {
        return;
    };
    let meta = launch(&server, &format!("printf '\\033]2;DeskLoft: scrolled back\\007'; {LINES}"));
    let mut viewer = Viewer::attach(&server, &meta).await;
    // Not the title that the agent has set.
    assert!(viewer.shows("]0;DeskLoft\x07").await);

    for leave in ["q", "\x1b[<65;40;5M"] {
        viewer.press(WHEEL_UP, 40, 5).await;
        assert!(viewer.shows("]0;DeskLoft: scrolled back\x07").await);
        viewer.send(leave).await;
        assert!(viewer.shows("]0;DeskLoft\x07").await);
    }
}

#[tokio::test]
async fn dragging_selects_and_copies() {
    let Some(server) = TestServer::new() else {
        return;
    };
    let meta = launch(&server, LINES);
    let mut viewer = Viewer::attach(&server, &meta).await;
    assert!(viewer.shows("word100").await);

    viewer.press(LEFT, 1, 23).await;
    viewer.press(LEFT + DRAG, 4, 23).await;
    viewer.press(LEFT + DRAG, 8, 23).await;
    viewer.wait_for_copy_mode("1");
    viewer.release(LEFT, 8, 23).await;

    viewer.wait_for_copy_mode("0");
    assert_eq!(server.query(&["show-buffer"]).trim_end(), "word100");
}
