//! Runs `scripts/start.sh` with stub tools on `PATH`, so nothing is built or served.
#![cfg(unix)]

use std::fs;
use std::io::ErrorKind;
use std::net::TcpListener;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::{Mutex, MutexGuard, PoisonError};

use tokio::net::TcpSocket;

const SCRIPT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/scripts/start.sh");
const REPO: &str = env!("CARGO_MANIFEST_DIR");

/// Held while a stub is written and while a process starts. A process that starts during a write
/// holds a copy of the write handle until it calls `exec`, and Linux refuses to run a stub that is
/// open for writing ("Text file busy"). Every process in this file must start under this lock.
static STUB_WRITE_OR_SPAWN: Mutex<()> = Mutex::new(());

fn lock_stub_write_or_spawn() -> MutexGuard<'static, ()> {
    // The lock guards no data, so a test that failed while holding it must not fail the others.
    STUB_WRITE_OR_SPAWN.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Stub `cargo`, `node` and `pnpm` that log their arguments.
struct Tools {
    dir: PathBuf,
}

impl Tools {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("deskloft-start-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let tools = Self { dir };
        tools.stub("cargo", "echo \"cargo $*\" >> \"$STUB_LOG\"");
        tools.stub("pnpm", "echo \"pnpm $*\" >> \"$STUB_LOG\"");
        tools.stub("node", "echo v20.0.0");
        tools
    }

    fn stub(&self, name: &str, body: &str) {
        let path = self.dir.join(name);
        let _lock = lock_stub_write_or_spawn();
        fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn without(self, name: &str) -> Self {
        fs::remove_file(self.dir.join(name)).unwrap();
        self
    }

    fn run(&self, args: &[&str]) -> Output {
        self.run_from(&self.dir, SCRIPT, args)
    }

    fn run_from(&self, dir: &Path, script: &str, args: &[&str]) -> Output {
        // `PATH` holds only the stubs, so tools installed on this machine stay hidden.
        let mut command = Command::new("/bin/bash");
        command
            .arg(script)
            .args(args)
            .current_dir(dir)
            .env("PATH", &self.dir)
            .env("STUB_LOG", self.dir.join("log"))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        // `spawn` returns after `exec`. The lock ends there, so the scripts still run in parallel.
        let lock = lock_stub_write_or_spawn();
        let child = command.spawn().unwrap();
        drop(lock);
        child.wait_with_output().unwrap()
    }

    fn log(&self) -> Vec<String> {
        fs::read_to_string(self.dir.join("log"))
            .unwrap_or_default()
            .lines()
            .map(str::to_string)
            .collect()
    }
}

impl Drop for Tools {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

/// A port that stays free for the script and that nobody else can take while this value lives.
/// The socket is bound, so the system gives the port to no other process, but it does not
/// listen, so the script cannot connect and sees a free port.
struct FreePort {
    number: String,
    _socket: TcpSocket,
}

fn free_port() -> FreePort {
    let socket = TcpSocket::new_v4().unwrap();
    socket.bind(([127, 0, 0, 1], 0).into()).unwrap();
    let number = socket.local_addr().unwrap().port().to_string();
    FreePort { number, _socket: socket }
}

fn stderr(output: &Output) -> String {
    String::from_utf8_lossy(&output.stderr).into_owned()
}

#[test]
fn builds_then_runs_the_hub_from_another_directory() {
    let tools = Tools::new();
    let port = free_port();
    let output = tools.run(&["--demo", "--port", &port.number]);

    assert!(output.status.success(), "{}", stderr(&output));
    let manifest = Path::new(REPO).join("Cargo.toml");
    let manifest = manifest.display();
    assert_eq!(
        tools.log(),
        [
            format!("pnpm --dir {REPO}/web install --frozen-lockfile"),
            format!("pnpm --dir {REPO}/web build"),
            format!("cargo build --release --manifest-path {manifest}"),
            format!(
                "cargo run --quiet --release --manifest-path {manifest} -- \
                 hub --static-dir {REPO}/web/dist --demo --port {}",
                port.number
            ),
        ]
    );
}

#[test]
fn offers_the_hooks_for_the_port_and_token_of_the_hub() {
    let tools = Tools::new();
    tools.stub("cargo", "echo \"$DESKLOFT_TOKEN cargo $*\" >> \"$STUB_LOG\"");
    let port = free_port();
    let output = tools.run(&["--port", &port.number, "--token=t0k-secret"]);

    assert!(output.status.success(), "{}", stderr(&output));
    let log = tools.log();
    let offer = log.iter().position(|line| line.contains("install-hooks")).unwrap();
    assert!(log[offer].starts_with("t0k-secret cargo run "), "{}", log[offer]);
    let hooks = format!("-- install-hooks --ask --port {}", port.number);
    assert!(log[offer].ends_with(&hooks), "{}", log[offer]);
    assert!(log[offer + 1].contains("-- hub "), "{log:?}");
}

#[test]
fn does_not_offer_the_hooks_when_the_hub_does_not_watch_agents() {
    for option in ["--demo", "--no-watch"] {
        let tools = Tools::new();
        let port = free_port();
        assert!(tools.run(&["--port", &port.number, option]).status.success());
        assert!(!tools.log().iter().any(|line| line.contains("install-hooks")), "{option}");
    }
}

#[test]
fn runs_the_hub_even_if_the_hooks_cannot_be_installed() {
    let tools = Tools::new();
    let body = "echo \"cargo $*\" >> \"$STUB_LOG\"\ncase \"$*\" in *install-hooks*) exit 1 ;; esac";
    tools.stub("cargo", body);
    let port = free_port();
    let output = tools.run(&["--port", &port.number]);

    assert!(output.status.success(), "{}", stderr(&output));
    assert!(tools.log().last().unwrap().contains("-- hub "));
}

#[test]
fn names_every_missing_tool_and_builds_nothing() {
    let tools = Tools::new().without("cargo").without("pnpm");
    let port = free_port();
    let output = tools.run(&["--port", &port.number]);

    assert_eq!(output.status.code(), Some(1));
    let stderr = stderr(&output);
    assert!(stderr.contains("cargo"), "{stderr}");
    assert!(stderr.contains("pnpm"), "{stderr}");
    assert!(!stderr.contains("Node.js"), "{stderr}");
    assert!(tools.log().is_empty());
}

#[test]
fn names_missing_node() {
    let tools = Tools::new().without("node");
    let port = free_port();
    let output = tools.run(&["--port", &port.number]);

    assert_eq!(output.status.code(), Some(1));
    assert!(stderr(&output).contains("Node.js 20+"));
}

#[test]
fn rejects_an_old_node() {
    let tools = Tools::new();
    tools.stub("node", "echo v18.19.1");
    let port = free_port();
    let output = tools.run(&["--port", &port.number]);

    assert_eq!(output.status.code(), Some(1));
    assert!(stderr(&output).contains("found v18.19.1"));
    assert!(tools.log().is_empty());
}

#[test]
fn reports_a_port_in_use_before_building() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port().to_string();
    let tools = Tools::new();

    for args in [vec!["--port", &port], vec![&*format!("--port={port}")]] {
        let output = tools.run(&args);
        assert_eq!(output.status.code(), Some(1));
        assert!(stderr(&output).contains(&format!("port {port} is already in use")));
    }
    assert!(tools.log().is_empty());
}

#[test]
fn no_other_process_can_take_the_free_port_before_the_script_checks_it() {
    let tools = Tools::new();
    let port = free_port();
    let thief = TcpListener::bind(format!("127.0.0.1:{}", port.number));
    let output = tools.run(&["--port", &port.number]);

    assert!(output.status.success(), "{}", stderr(&output));
    assert_eq!(thief.unwrap_err().kind(), ErrorKind::AddrInUse);
}

#[test]
fn runs_from_inside_the_scripts_directory() {
    let tools = Tools::new();
    let scripts = Path::new(REPO).join("scripts");
    let port = free_port();
    let output = tools.run_from(&scripts, "start.sh", &["--port", &port.number]);

    assert!(output.status.success(), "{}", stderr(&output));
    assert!(tools.log()[0].contains(&format!("--dir {REPO}/web ")));
}

#[test]
fn rejects_a_missing_or_invalid_port_before_building() {
    let tools = Tools::new();

    for args in [
        vec!["--demo", "--port"],
        vec!["--port="],
        vec!["--port", "abc"],
        vec!["--port", "0"],
        vec!["--port", "65536"],
        vec!["--port", "99999999999999999999"],
    ] {
        let output = tools.run(&args);
        assert_eq!(output.status.code(), Some(1), "{args:?}");
        assert!(stderr(&output).contains("--port needs a number from 1 to 65535"), "{args:?}");
    }
    assert!(tools.log().is_empty());
}

#[test]
fn stops_when_the_web_build_fails() {
    let tools = Tools::new();
    tools.stub("pnpm", "exit 3");
    let port = free_port();
    let output = tools.run(&["--port", &port.number]);

    assert_eq!(output.status.code(), Some(3));
    assert!(tools.log().is_empty());
}

#[test]
fn help_needs_no_tools() {
    let tools = Tools::new().without("cargo").without("node").without("pnpm");
    let output = tools.run(&["--help"]);

    assert!(output.status.success());
    assert!(String::from_utf8_lossy(&output.stdout).contains("Usage: scripts/start.sh"));
}
