//! What an agent inherits. The tests change the environment, so each one runs in a child
//! process of its own.

use super::test_server::{read_when_written, TestServer};
use super::*;

const TOKEN: &str = "DESKLOFT_TOKEN";
/// Set for the child process.
const CHILD: &str = "DESKLOFT_TEST_ENV_CHILD";
/// Writes atomically, so a reader never sees a partial file.
const SAVE_ENV: &str = r#"env > "$0.tmp" && mv "$0.tmp" "$0"; exec cat"#;
/// Names and values that must not reach an agent.
const HIDDEN: [&str; 5] = [
    "DESKLOFT_CONTROL_TOKEN",
    "control-value",
    "CLAUDECODE",
    "/nowhere",
    "%987",
];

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
