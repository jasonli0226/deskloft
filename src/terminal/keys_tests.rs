//! What an agent gets when the user presses a key or moves the focus, through a real attach
//! client.

use std::fs;
use std::path::PathBuf;
use std::time::Duration;

use super::test_server::{wait_until, TestServer};
use crate::terminal::attach::{Attachment, Size};

const SIZE: Size = Size { cols: 80, rows: 24 };
/// Prints what the agent asks for (`$1`), and then saves its input.
const SAVE_INPUT: &str = r#"stty raw -echo; : > "$0"; printf "$1"; exec cat >> "$0""#;
const PASTE_ON: &str = r"\033[?2004h";
const FOCUS_ON: &str = r"\033[?1004h";
/// Asks for all keys in the longer form that `extended-keys` allows.
const EXTENDED_KEYS_ON: &str = r"\033[>4;2m";
/// Longer than `escape-time`, and long enough for input that should not arrive.
const SETTLE_TIME: Duration = Duration::from_millis(300);

/// An agent and a viewer that types to it like the web client.
struct Typing {
    input: PathBuf,
    attachment: Attachment,
    read: usize,
}

impl Typing {
    async fn start(server: &TestServer, asks_for: &str) -> Self {
        let meta = server.meta();
        let input = server.launch_script(&meta, SAVE_INPUT, &[asks_for]);
        wait_until("the agent", || input.exists());
        let argv = server.tmux.attach_argv(meta.terminal_id);
        let (attachment, mut output) = Attachment::open(argv, SIZE).unwrap();
        // The client must not wait for a reader.
        tokio::spawn(async move { while output.recv().await.is_some() {} });
        wait_until("the viewer", || !server.query(&["list-clients"]).is_empty());
        tokio::time::sleep(SETTLE_TIME).await;
        Self { input, attachment, read: 0 }
    }

    /// Types `keys` and returns what the agent gets.
    async fn send(&mut self, keys: &str) -> String {
        self.attachment.write(keys.as_bytes()).await.unwrap();
        tokio::time::sleep(SETTLE_TIME).await;
        self.received()
    }

    /// Types `keys`, which must arrive in one of the `expected` forms.
    async fn expect(&mut self, keys: &str, expected: &[&str]) {
        self.attachment.write(keys.as_bytes()).await.unwrap();
        // tmux 3.6 holds Esc back at first, because this viewer does not tell its version.
        let input = self.input.clone();
        let read = self.read;
        wait_until("the key", || fs::read(&input).unwrap().len() > read);
        tokio::time::sleep(SETTLE_TIME).await;
        let received = self.received();
        assert!(expected.contains(&received.as_str()), "{keys:?} arrived as {received:?}");
    }

    fn received(&mut self) -> String {
        let all = fs::read(&self.input).unwrap();
        let new = String::from_utf8(all[self.read..].to_vec()).unwrap();
        self.read = all.len();
        new
    }
}

#[test]
fn agents_find_no_reason_to_advise_a_change_of_the_configuration() {
    let Some(server) = TestServer::new() else {
        return;
    };
    server.launch(&["/bin/cat"]);

    let option = |name| server.query(&["show-options", "-gqv", name]).trim().to_owned();
    assert_eq!(option("focus-events"), "on");
    assert_eq!(option("extended-keys"), "on");
    // tmux has it since 3.5.
    assert!(["", "csi-u"].contains(&option("extended-keys-format").as_str()));
}

/// Programs that do not ask for extended keys never receive raw CSI u bytes for Shift+Enter.
#[tokio::test]
async fn ordinary_keys_arrive_unchanged() {
    let Some(server) = TestServer::new() else {
        return;
    };
    let mut typing = Typing::start(&server, PASTE_ON).await;

    for keys in [
        "\x1b", "\r", "\x1b[A", "\x1b[D", "\x03", "\n", "\t", "\x1b[Z", "\x7f", "\x1b\r", "é漢",
        "\x1b[200~a\rb\x1b[201~",
    ] {
        typing.expect(keys, &[keys]).await;
    }
    let received = typing.send("\x1b[13;2u").await;
    assert!(["", "\r"].contains(&received.as_str()), "unexpected Shift+Enter reply: {received:?}");
    typing.expect("x", &["x"]).await;
}

/// Newer versions of tmux send Ctrl+C and Shift+Enter in the longer form, but only to an agent
/// that asks for it.
#[tokio::test]
async fn keys_arrive_at_an_agent_that_asks_for_extended_keys() {
    let Some(server) = TestServer::new() else {
        return;
    };
    let asks_for = format!("{PASTE_ON}{EXTENDED_KEYS_ON}");
    let mut typing = Typing::start(&server, &asks_for).await;

    for keys in ["\x1b", "\r", "\x1b[A", "\x1b[D", "\t", "\x7f", "é漢", "\x1b[200~a\rb\x1b[201~"] {
        typing.expect(keys, &[keys]).await;
    }
    typing.expect("\x03", &["\x03", "\x1b[99;5u"]).await;
    typing.expect("\x1b[13;2u", &["\x1b[13;2u", "\x1b[27;2;13~"]).await;
}

#[tokio::test]
async fn only_an_agent_that_asks_gets_focus_reports() {
    let Some(server) = TestServer::new() else {
        return;
    };
    let mut quiet = Typing::start(&server, PASTE_ON).await;
    for report in ["\x1b[I", "\x1b[O", "\x1b[I"] {
        assert_eq!(quiet.send(report).await, "");
    }
    quiet.expect("x", &["x"]).await;

    let mut curious = Typing::start(&server, FOCUS_ON).await;
    curious.send("\x1b[I").await;
    assert_eq!(curious.send("\x1b[O").await, "\x1b[O");
    assert_eq!(curious.send("\x1b[I").await, "\x1b[I");
}
