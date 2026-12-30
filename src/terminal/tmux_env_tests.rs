//! What an agent inherits, and what happens without a working `ps`. The tests change the
//! environment, so each one runs in a child process of its own.

use std::fs;
use std::os::unix::fs::PermissionsExt;

use super::test_server::{read_when_written, TestServer};
use super::*;

const TOKEN: &str = "DESKLOFT_TOKEN";
/// Set for the child process.
const CHILD: &str = "DESKLOFT_TEST_ENV_CHILD";
/// Writes atomically, so a reader never sees a partial file.
const SAVE_ENV: &str = r#"env > "$0.tmp" && mv "$0.tmp" "$0"; exec cat"#;
/// Names and values that must not reach an agent.
const HIDDEN: [&str; 6] = [
    "0123-outer-key",
    "DESKLOFT_CONTROL_TOKEN",
    "control-value",
    "CLAUDECODE",
    "/nowhere",
    "%987",
];

/// What `cargo run` sets for a program through rustup, except for `CARGO_MANIFEST_DIR`.
const SET_BY_CARGO: [&str; 8] = [
    "CARGO",
    "CARGO_MANIFEST_LINKS",
    "CARGO_MANIFEST_PATH",
    "CARGO_PKG_NAME",
    "CARGO_PKG_VERSION",
    "RUSTUP_TOOLCHAIN",
    "RUSTUP_TOOLCHAIN_SOURCE",
    "RUST_RECURSION_COUNT",
];
/// These may be the user's own.
const KEPT_WITH_CARGO: [&str; 4] =
    ["CARGO_HOME", "CARGO_TARGET_DIR", "LD_LIBRARY_PATH", "RUSTUP_HOME"];
const MANIFEST_DIR: &str = "CARGO_MANIFEST_DIR";

/// Runs `check` in a copy of the test binary that runs only the test `name`.
fn in_child_process(name: &str, check: fn(&TestServer)) {
    // Skips or fails here when tmux is missing.
    let Some(server) = TestServer::new() else {
        return;
    };
    if std::env::var_os(CHILD).is_some() {
        return check(&server);
    }
    let test = format!("terminal::tmux::env_tests::{name}");
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", &test, "--nocapture"])
        .env(CHILD, "1")
        .env(TOKEN, "telemetry-value")
        .env("DESKLOFT_CONTROL_TOKEN", "control-value")
        .env("CLAUDECODE", "1")
        .env(launch_key::VARIABLE, "0123-outer-key")
        .env("TMUX", "/nowhere,1,0")
        .env("TMUX_PANE", "%987")
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "{stdout}{stderr}");
    assert!(stdout.contains("1 passed"), "{stdout}");
}

/// Launches an agent and returns its environment, which must not contain `HIDDEN`.
fn agent_env(server: &TestServer) -> String {
    let env = read_when_written(&server.launch_script(&server.meta(), SAVE_ENV, &[]));
    assert_hides_secrets(&env);
    env
}

fn assert_hides_secrets(env: &str) {
    for hidden in HIDDEN {
        assert!(!env.contains(hidden), "{hidden}");
    }
}

fn value<'a>(env: &'a str, name: &str) -> Option<&'a str> {
    env.lines()
        .find_map(|line| line.strip_prefix(name)?.strip_prefix('='))
}

#[test]
fn hides_the_control_token() {
    in_child_process("hides_the_control_token", |server| {
        assert_eq!(value(&agent_env(server), TOKEN), Some("telemetry-value"));

        let global = server.query(&["show-environment", "-g"]);
        assert_hides_secrets(&global);
        assert_eq!(value(&global, TOKEN), Some("telemetry-value"));
    });
}

#[test]
fn later_launches_get_the_current_hub_token() {
    in_child_process("later_launches_get_the_current_hub_token", |server| {
        // tmux refreshes this one by default, which must stay so.
        const SSH: &str = "SSH_AUTH_SOCK";
        for (token, ssh) in [("token-a", "/ssh-a"), ("token-b", "/ssh-b")] {
            std::env::set_var(TOKEN, token);
            std::env::set_var(SSH, ssh);
            let env = agent_env(server);
            assert_eq!(value(&env, TOKEN), Some(token));
            assert_eq!(value(&env, SSH), Some(ssh));
        }
        std::env::remove_var(TOKEN);
        assert_eq!(value(&agent_env(server), TOKEN), None);
        assert_eq!(server.panes().len(), 3);
    });
}

#[test]
fn each_agent_gets_only_its_own_launch_key() {
    in_child_process("each_agent_gets_only_its_own_launch_key", |server| {
        let keys = [Some(LaunchKey::generate()), Some(LaunchKey::generate()), None];
        for key in &keys {
            let out =
                server.launch_script_with_key(&server.meta(), SAVE_ENV, &[], key.as_ref());
            let env = read_when_written(&out);
            let expected = key.as_ref().map(LaunchKey::reveal);
            assert_eq!(value(&env, launch_key::VARIABLE), expected);
        }
    });
}

/// Sets every variable that a hub under cargo may have, except for `CARGO_MANIFEST_DIR`.
fn set_cargo_variables() {
    for name in SET_BY_CARGO.into_iter().chain(KEPT_WITH_CARGO) {
        std::env::set_var(name, format!("/value-of-{name}"));
    }
}

#[test]
fn agents_do_not_get_the_variables_of_cargo_run() {
    in_child_process("agents_do_not_get_the_variables_of_cargo_run", |server| {
        set_cargo_variables();
        std::env::set_var(MANIFEST_DIR, "/deskloft");

        let env = agent_env(server);
        let global = server.query(&["show-environment", "-g"]);

        for name in SET_BY_CARGO.into_iter().chain([MANIFEST_DIR]) {
            assert_eq!(value(&env, name), None, "{name}");
            assert_eq!(value(&global, name), None, "{name}");
        }
        for name in KEPT_WITH_CARGO {
            assert_eq!(value(&env, name), Some(format!("/value-of-{name}").as_str()));
        }
    });
}

/// The user may have chosen a toolchain on purpose.
#[test]
fn agents_keep_these_variables_without_cargo_run() {
    in_child_process("agents_keep_these_variables_without_cargo_run", |server| {
        set_cargo_variables();
        std::env::remove_var(MANIFEST_DIR);

        let env = agent_env(server);

        for name in SET_BY_CARGO.into_iter().chain(KEPT_WITH_CARGO) {
            assert_eq!(value(&env, name), Some(format!("/value-of-{name}").as_str()));
        }
    });
}

/// Without `ps`, nobody could tell whether the agent has ended.
#[test]
fn a_failing_ps_keeps_the_session() {
    in_child_process("a_failing_ps_keeps_the_session", |server| {
        let meta = server.launch(&["/bin/cat"]);
        let pid = server.pane(&meta).pid;
        let path = std::env::var("PATH").unwrap();
        let ps = server.dir.join("ps");
        fs::write(&ps, "#!/bin/sh\necho broken >&2\nexit 1\n").unwrap();
        fs::set_permissions(&ps, fs::Permissions::from_mode(0o755)).unwrap();
        std::env::set_var("PATH", format!("{}:{path}", server.dir.display()));

        // A second attempt must not succeed just because the first one ended the session.
        for _ in 0..2 {
            let error = server.tmux.kill(meta.terminal_id).unwrap_err();
            assert!(error.to_string().contains(&pid.to_string()), "{error}");
            assert_eq!(server.pane(&meta).pid, pid);
        }

        std::env::set_var("PATH", path);
        assert_eq!(is_running(pid), Some(true));
        server.tmux.kill(meta.terminal_id).unwrap();
        assert_eq!(is_running(pid), Some(false));
        assert!(server.panes().is_empty());
    });
}
