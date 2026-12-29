//! Runs the real program with `--control`. `tmux` is a fake script, so no agent and no tmux
//! server is started.

use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

#[path = "hub_control/viewer.rs"]
mod viewer;

const TOKEN: &str = "control-token-0123456789";
const TOKEN_LINE: &str = "Control token: ";
const WAIT_LIMIT: Duration = Duration::from_secs(20);
/// The hub gives blocking work 5 seconds. The hanging tmux would take a minute.
const SHUTDOWN_LIMIT: Duration = Duration::from_secs(12);
/// Hangs once the file `hang` exists, and leaves its PID in `hanging`. Has the terminal that the
/// file `pane` describes. Its attach client echoes, and leaves its PID in `attached`.
const FAKE_TMUX: &str = r#"#!/bin/sh
if [ "$1" = -V ]; then echo "tmux 3.6"; exit; fi
if [ -e "$HOME/hang" ]; then echo $$ > "$HOME/hanging"; exec sleep 60; fi
case "$*" in
*list-panes*) if [ -e "$HOME/pane" ]; then exec cat "$HOME/pane"; fi ;;
*attach-session*) echo $$ > "$HOME/attached"; echo ready; exec cat ;;
esac
echo "no server running on /fake" >&2
exit 1
"#;

/// A home folder with the fake tmux, removed on drop.
struct Home(PathBuf);

impl Home {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("deskloft-hub-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let tmux = dir.join("tmux");
        fs::write(&tmux, FAKE_TMUX).unwrap();
        fs::set_permissions(&tmux, fs::Permissions::from_mode(0o755)).unwrap();
        Self(dir)
    }

    fn hub(&self, args: &[&str], control_token: Option<&str>) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_deskloft"));
        command
            .args(["hub", "--no-watch", "--control"])
            .args(args)
            .env_clear()
            .env("PATH", format!("{}:/usr/bin:/bin", self.0.display()))
            .env("HOME", &self.0)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(token) = control_token {
            command.env("DESKLOFT_CONTROL_TOKEN", token);
        }
        command
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        if let Ok(pid) = fs::read_to_string(self.0.join("hanging")) {
            let _ = Command::new("kill").arg(pid.trim()).output();
        }
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[derive(Debug, Default)]
struct Printed {
    stdout: String,
    stderr: String,
}

/// A running hub, killed on drop.
struct Hub {
    child: Child,
    port: u16,
}

impl Hub {
    fn start(home: &Home, control_token: Option<&str>) -> Self {
        Self::start_with(home, control_token, &[])
    }

    fn start_with(home: &Home, control_token: Option<&str>, env: &[(&str, &str)]) -> Self {
        let port = free_port();
        let child = home
            .hub(&["--port", &port.to_string()], control_token)
            .envs(env.iter().copied())
            .spawn()
            .unwrap();
        let hub = Self { child, port };
        wait_until("the hub", || hub.control_status("").is_some());
        hub
    }

    /// The status of `GET /api/v1/control`, or `None` if the hub does not answer.
    fn control_status(&self, token: &str) -> Option<String> {
        let mut stream = TcpStream::connect(("127.0.0.1", self.port)).ok()?;
        let request = format!(
            "GET /api/v1/control HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\
             Authorization: Bearer {token}\r\nConnection: close\r\n\r\n",
            self.port
        );
        stream.write_all(request.as_bytes()).ok()?;
        let mut response = String::new();
        stream.read_to_string(&mut response).ok()?;
        response.split(' ').nth(1).map(str::to_string)
    }

    /// The status line of a WebSocket handshake with these headers.
    fn handshake(&self, headers: &str) -> String {
        let mut stream = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        let request = format!(
            "GET /ws HTTP/1.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\
             Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
             {headers}\r\n"
        );
        stream.write_all(request.as_bytes()).unwrap();
        let mut line = String::new();
        BufReader::new(stream).read_line(&mut line).unwrap();
        line.trim_end().to_string()
    }

    /// Sends what Ctrl-C sends, and returns what the hub printed.
    fn interrupt(mut self) -> Printed {
        let pid = self.child.id().to_string();
        assert!(Command::new("kill").args(["-INT", &pid]).status().unwrap().success());
        let start = Instant::now();
        while self.child.try_wait().unwrap().is_none() {
            assert!(start.elapsed() < SHUTDOWN_LIMIT, "the hub still runs");
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(self.child.wait().unwrap().success());
        let mut printed = Printed::default();
        let (stdout, stderr) = (self.child.stdout.take(), self.child.stderr.take());
        stdout.unwrap().read_to_string(&mut printed.stdout).unwrap();
        stderr.unwrap().read_to_string(&mut printed.stderr).unwrap();
        printed
    }
}

impl Drop for Hub {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}

fn wait_until(what: &str, mut ready: impl FnMut() -> bool) {
    let deadline = Instant::now() + WAIT_LIMIT;
    while !ready() {
        assert!(Instant::now() < deadline, "timed out: {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn printed(output: &Output) -> String {
    let text = [&output.stdout, &output.stderr].map(|bytes| String::from_utf8_lossy(bytes));
    text.concat()
}

#[test]
fn a_given_token_works_and_is_never_printed() {
    let home = Home::new();
    let hub = Hub::start(&home, Some(TOKEN));
    assert_eq!(hub.control_status("wrong").as_deref(), Some("401"));
    assert_eq!(hub.control_status(TOKEN).as_deref(), Some("200"));

    let printed = hub.interrupt();

    assert_eq!(printed.stdout, "");
    assert!(!printed.stderr.contains(TOKEN), "{printed:?}");
}

#[test]
fn a_generated_token_goes_to_stdout_and_logs_to_stderr() {
    let home = Home::new();
    // An empty variable counts as unset.
    let printed = Hub::start(&home, Some("")).interrupt();

    // Nothing else is on stdout, so a log file of stderr never has the token.
    let line = printed.stdout.strip_prefix(TOKEN_LINE).unwrap();
    let token = line.strip_suffix('\n').unwrap();
    assert_eq!(token.len(), 64, "{printed:?}");
    assert!(token.bytes().all(|byte| byte.is_ascii_hexdigit()));
    assert!(printed.stderr.contains("DeskLoft hub listening"), "{printed:?}");
    assert!(!printed.stderr.contains(token));
}

/// Claude Code reads the stdout of its hooks.
#[test]
fn the_hook_prints_nothing_to_stdout() {
    let home = Home::new();
    let mut child = Command::new(env!("CARGO_BIN_EXE_deskloft"))
        .args(["hook", "--verbose", "--port", &free_port().to_string()])
        .env_clear()
        .envs([("PATH", "/usr/bin:/bin"), ("RUST_LOG", "trace")])
        .env("HOME", &home.0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let payload = r#"{"hook_event_name":"SessionStart","session_id":"s1","cwd":"/"}"#;
    child.stdin.take().unwrap().write_all(payload.as_bytes()).unwrap();

    let output = child.wait_with_output().unwrap();

    assert!(output.status.success());
    // No hub listens there. This shows that the payload was accepted and sent.
    assert!(!output.stderr.is_empty());
    assert_eq!(output.stdout, b"");
}

/// A website whose name was rebound to 127.0.0.1 must not read telemetry.
#[test]
fn a_blank_hub_token_does_not_open_the_hub_to_other_hosts() {
    let home = Home::new();
    for blank in ["", "  "] {
        let hub = Hub::start_with(&home, Some(TOKEN), &[("DESKLOFT_TOKEN", blank)]);
        let rebound = "Host: evil.example\r\nOrigin: http://evil.example\r\n\
                       Sec-WebSocket-Protocol: deskloft.v1, deskloft.token.\r\n";
        assert_eq!(hub.handshake(rebound), "HTTP/1.1 403 Forbidden", "{blank:?}");
        // The hub is open to this machine, as without a token.
        let local = format!("Host: 127.0.0.1:{}\r\n", hub.port);
        assert_eq!(hub.handshake(&local), "HTTP/1.1 101 Switching Protocols");
    }
}

#[test]
fn help_does_not_show_the_hub_token() {
    for command in ["hub", "hook", "install-hooks", "node"] {
        let output = Command::new(env!("CARGO_BIN_EXE_deskloft"))
            .args([command, "--help"])
            .env("DESKLOFT_TOKEN", "hub-token-value")
            .output()
            .unwrap();
        let help = printed(&output);
        assert!(help.contains("DESKLOFT_TOKEN"), "{help}");
        assert!(!help.contains("hub-token-value"), "{help}");
    }
}

#[test]
fn a_hanging_tmux_does_not_keep_the_hub_alive() {
    let home = Home::new();
    let hub = Hub::start(&home, Some(TOKEN));
    fs::write(home.0.join("hang"), "").unwrap();
    wait_until("the hanging tmux", || home.0.join("hanging").exists());

    hub.interrupt();
}

#[test]
fn bad_options_stop_the_start() {
    let home = Home::new();
    for (args, token) in [
        (vec!["--lan", "--token", "hub-token"], Some(TOKEN)),
        (vec!["--token", TOKEN], Some(TOKEN)),
        (vec![], Some("too-short")),
        (vec![], Some("0123456789 abcdef")),
        (vec![], Some("0123456789abcdéf")),
    ] {
        let mut hub = home.hub(&args, token);
        hub.args(["--port", &free_port().to_string()]);
        let output = run_briefly(hub);
        assert_eq!(output.status.code(), Some(2), "{args:?}");
        let printed = printed(&output);
        assert!(printed.starts_with("error: "), "{printed}");
        assert!(!printed.contains(token.unwrap()), "{printed}");
    }
}

/// Every hub on port 0 would use the tmux server `deskloft-0`.
#[test]
fn control_needs_a_fixed_port() {
    let home = Home::new();
    let output = run_briefly(home.hub(&["--port", "0"], Some(TOKEN)));

    let printed = printed(&output);
    assert_eq!(output.status.code(), Some(2), "{printed}");
    assert!(printed.starts_with("error: ") && printed.contains("--port"), "{printed}");
}

/// Kills the program if it does not end by itself.
fn run_briefly(mut command: Command) -> Output {
    let mut child = command.spawn().unwrap();
    let deadline = Instant::now() + WAIT_LIMIT;
    while child.try_wait().unwrap().is_none() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(20));
    }
    let _ = child.kill();
    child.wait_with_output().unwrap()
}
