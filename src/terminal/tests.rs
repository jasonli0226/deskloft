//! Agents are fake programs in a temporary folder. Real ones are never on the test's `PATH`.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::Instant;

use super::tmux::test_server::TestServer;
use super::*;

mod listing;

const WAIT_LIMIT: Duration = Duration::from_secs(5);
const POLL_INTERVAL: Duration = Duration::from_millis(20);
/// Set for the child process of `launch_and_refresh_without_tmux`.
const CHILD: &str = "DESKLOFT_TEST_NO_TMUX_CHILD";
const RUNS: &str = "exec cat";
const EXITS: &str = "exit 3";

/// A test server whose `bin` folder has `jas` and `pi`, which keep running, and `codex`,
/// which exits. `None` when tmux is missing.
pub(crate) fn setup() -> Option<(TestServer, Terminals)> {
    let server = TestServer::new()?;
    fs::create_dir(server.dir.join("bin")).unwrap();
    for (name, script) in [("jas", RUNS), ("codex", EXITS), ("pi", RUNS)] {
        let file = server.dir.join("bin").join(name);
        fs::write(&file, format!("#!/bin/sh\n{script}\n")).unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let terminals = registry(&server, server.tmux.clone());
    Some((server, terminals))
}

pub(crate) fn registry(server: &TestServer, tmux: Tmux) -> Terminals {
    let environment = Environment {
        path: server.dir.join("bin").into_os_string(),
        home: server.dir.clone(),
    };
    Terminals::with_environment(tmux, environment)
}

/// A tmux that always fails, because its socket name is too long.
pub(crate) fn broken_tmux() -> Tmux {
    Tmux::new("x".repeat(200))
}

pub(crate) fn terminal(status: TerminalStatus, pid: Option<u32>) -> Terminal {
    let meta = TerminalMeta {
        terminal_id: Uuid::new_v4(),
        agent_kind: AgentKind::Jas,
        workspace: "/work".into(),
        launched_at: Utc::now(),
        agent_session_id: None,
        key_hash: None,
    };
    Terminal { meta, pid, status }
}

pub(crate) async fn insert(terminals: &Terminals, terminal: &Terminal) {
    let mut known = terminals.inner.known.write().await;
    known.insert(terminal.meta.terminal_id, terminal.clone());
}

/// Forgets a terminal like `Terminals::remove`, but without tmux.
pub(crate) async fn forget(terminals: &Terminals, id: Uuid) {
    terminals.inner.known.write().await.remove(&id);
}

impl Terminals {
    pub(crate) async fn launch(
        &self,
        kind: AgentKind,
        folder: &str,
    ) -> Result<Terminal, LaunchError> {
        self.start(self.prepare_launch(Uuid::new_v4(), kind, folder).await?).await
    }
}

/// Makes launches, removals and refreshes wait until the result is dropped.
pub(crate) async fn hold_operations(terminals: &Terminals) -> impl Drop + '_ {
    terminals.inner.operation.lock().await
}

async fn wait_for_status(terminals: &Terminals, id: Uuid, status: TerminalStatus) -> Terminal {
    let deadline = Instant::now() + WAIT_LIMIT;
    loop {
        terminals.refresh().await;
        let terminal = terminals.get(id).await.unwrap();
        if terminal.status == status {
            return terminal;
        }
        assert!(Instant::now() < deadline, "timed out: {terminal:?}");
        tokio::time::sleep(POLL_INTERVAL).await;
    }
}

fn spawn_process() -> Child {
    Command::new("cat").stdin(Stdio::piped()).spawn().unwrap()
}

#[tokio::test]
async fn launches_an_agent() {
    let Some((server, terminals)) = setup() else {
        return;
    };

    let launched = terminals.launch(AgentKind::PiAgent, "~").await.unwrap();

    let id = launched.meta.terminal_id;
    assert_eq!(launched.status, TerminalStatus::Running);
    assert_eq!(launched.pid, Some(server.pane(&launched.meta).pid));
    assert_eq!(launched.meta.agent_kind, AgentKind::PiAgent);
    assert_eq!(launched.meta.workspace, server.dir);
    assert_eq!(launched.meta.agent_session_id, Some(format!("pi:{id}")));
    assert_eq!(terminals.get(id).await, Some(launched.clone()));
    assert_eq!(terminals.refresh().await, [launched]);
}

#[tokio::test]
async fn rebuilds_after_a_hub_restart() {
    let Some((server, terminals)) = setup() else {
        return;
    };
    let mut launched = Vec::new();
    for _ in 0..3 {
        launched.push(terminals.launch(AgentKind::Jas, "~").await.unwrap());
    }

    let restarted = registry(&server, server.tmux.clone());

    assert_eq!(restarted.get(launched[0].meta.terminal_id).await, None);
    assert_eq!(restarted.refresh().await, launched);
}

#[tokio::test]
async fn marks_exited_agents() {
    let Some((_server, terminals)) = setup() else {
        return;
    };
    let launched = terminals.launch(AgentKind::Codex, "~").await.unwrap();

    let id = launched.meta.terminal_id;
    let exited = wait_for_status(&terminals, id, TerminalStatus::Exited).await;

    assert_eq!(exited.pid, None);
    assert_eq!(exited.meta, launched.meta);
}

#[tokio::test]
async fn marks_terminals_lost_when_the_server_dies() {
    let Some((server, terminals)) = setup() else {
        return;
    };
    let running = terminals.launch(AgentKind::Jas, "~").await.unwrap();
    let exited = terminals.launch(AgentKind::Codex, "~").await.unwrap();
    let exited_id = exited.meta.terminal_id;
    wait_for_status(&terminals, exited_id, TerminalStatus::Exited).await;

    server.query(&["kill-server"]);

    let lost = [&running, &exited].map(|terminal| Terminal {
        meta: terminal.meta.clone(),
        pid: None,
        status: TerminalStatus::Lost,
    });
    assert_eq!(terminals.refresh().await, lost);

    let next = terminals.launch(AgentKind::Jas, "~").await.unwrap();
    assert_eq!(next.status, TerminalStatus::Running);
    let [first, second] = lost;
    assert_eq!(terminals.refresh().await, [first, second, next]);
}

#[tokio::test]
async fn lists_in_launch_order_then_by_id() {
    let Some((server, _)) = setup() else {
        return;
    };
    // This tmux cannot answer, so `refresh` returns what is known.
    let terminals = registry(&server, broken_tmux());
    let mut expected = [(); 4].map(|()| terminal(TerminalStatus::Lost, None));
    let start = Utc::now();
    for (terminal, (seconds, id)) in expected.iter_mut().zip([(0, 9), (1, 2), (1, 3), (2, 1)]) {
        terminal.meta.launched_at = start + chrono::Duration::seconds(seconds);
        terminal.meta.terminal_id = Uuid::from_u128(id);
        insert(&terminals, terminal).await;
    }

    assert_eq!(terminals.refresh().await, expected);
}

#[tokio::test]
async fn removes_running_exited_and_lost_terminals() {
    let Some((server, terminals)) = setup() else {
        return;
    };
    let running = terminals.launch(AgentKind::Jas, "~").await.unwrap();
    let exited = terminals.launch(AgentKind::Codex, "~").await.unwrap();
    let exited_id = exited.meta.terminal_id;
    wait_for_status(&terminals, exited_id, TerminalStatus::Exited).await;

    for terminal in [&running, &exited] {
        let id = terminal.meta.terminal_id;
        assert!(terminals.remove(id).await.unwrap());
        assert_eq!(terminals.get(id).await, None);
        assert!(!terminals.remove(id).await.unwrap());
    }
    assert_eq!(is_running(running.pid.unwrap()), Some(false));
    assert!(server.panes().is_empty());

    // No server runs any more.
    let lost = terminal(TerminalStatus::Lost, None);
    insert(&terminals, &lost).await;
    assert!(terminals.remove(lost.meta.terminal_id).await.unwrap());
    assert_eq!(terminals.refresh().await, []);
}

#[tokio::test]
async fn keeps_a_terminal_that_tmux_cannot_kill() {
    let Some((server, _)) = setup() else {
        return;
    };
    let terminals = registry(&server, broken_tmux());
    let lost = terminal(TerminalStatus::Lost, None);
    insert(&terminals, &lost).await;

    terminals.remove(lost.meta.terminal_id).await.unwrap_err();

    assert_eq!(terminals.get(lost.meta.terminal_id).await, Some(lost));
}

#[tokio::test]
async fn keeps_a_terminal_whose_agent_outlives_its_session() {
    let Some((_server, terminals)) = setup() else {
        return;
    };
    let mut process = spawn_process();
    let survivor = terminal(TerminalStatus::Running, Some(process.id()));
    let id = survivor.meta.terminal_id;
    insert(&terminals, &survivor).await;

    // The session does not exist, so `Tmux::kill` succeeds.
    let error = terminals.remove(id).await.unwrap_err();

    assert!(
        error.to_string().contains(&process.id().to_string()),
        "{error}"
    );
    assert_eq!(terminals.get(id).await, Some(survivor));
    assert_eq!(
        process.try_wait().unwrap(),
        None,
        "it must not be signalled"
    );

    process.kill().unwrap();
    process.wait().unwrap();
    assert!(terminals.remove(id).await.unwrap());
    assert_eq!(terminals.get(id).await, None);
}

#[tokio::test]
async fn limits_the_number_of_terminals() {
    let Some((server, terminals)) = setup() else {
        return;
    };
    for index in 1..MAX_TERMINALS {
        let status = [TerminalStatus::Exited, TerminalStatus::Lost][index % 2];
        insert(&terminals, &terminal(status, None)).await;
    }

    // Only one place is left.
    let (first, second) = tokio::join!(
        terminals.launch(AgentKind::Jas, "~"),
        terminals.launch(AgentKind::Jas, "~"),
    );

    let results = [first, second];
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    assert!(results.contains(&Err(LaunchError::TooManyTerminals)));
    assert_eq!(server.panes().len(), 1);

    let check = |kind, folder| terminals.launch(kind, folder);
    assert_eq!(
        check(AgentKind::Custom, "/missing").await,
        Err(LaunchError::UnknownAgent)
    );
    assert_eq!(
        check(AgentKind::Jas, "/missing").await,
        Err(LaunchError::FolderNotFound)
    );
}

#[tokio::test]
async fn reports_a_failed_launch() {
    let Some((server, _)) = setup() else {
        return;
    };
    let terminals = registry(&server, broken_tmux());

    let result = terminals.launch(AgentKind::Jas, "~").await;

    assert!(
        matches!(result, Err(LaunchError::TmuxFailed(_))),
        "{result:?}"
    );
    assert_eq!(terminals.refresh().await, []);
}

/// Runs itself again without tmux on the `PATH`.
#[test]
fn launch_and_refresh_without_tmux() {
    if std::env::var_os(CHILD).is_some() {
        let runtime = tokio::runtime::Runtime::new().unwrap();
        return runtime.block_on(check_without_tmux());
    }
    let output = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "terminal::tests::launch_and_refresh_without_tmux",
        ])
        .env(CHILD, "1")
        .env("PATH", "/nonexistent")
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(output.status.success(), "{stdout}");
    assert!(stdout.contains("1 passed"), "{stdout}");
}

async fn check_without_tmux() {
    let terminals = Terminals::new(Tmux::new(format!("deskloft-test-{}", Uuid::new_v4())));
    let running = terminal(TerminalStatus::Running, Some(7));
    insert(&terminals, &running).await;

    let result = terminals.launch(AgentKind::Custom, "").await;

    assert_eq!(result, Err(LaunchError::TmuxMissing));
    assert_eq!(terminals.refresh().await, [running]);
    let failure = terminals.inner.operation.lock().await.clone();
    assert_eq!(failure, Some(LaunchError::TmuxMissing.to_string()));
}

#[tokio::test]
async fn get_does_not_wait_for_a_running_operation() {
    let terminals = Terminals::new(Tmux::new("deskloft-test-unused".into()));
    let lost = terminal(TerminalStatus::Lost, None);
    insert(&terminals, &lost).await;
    let _operation = terminals.inner.operation.lock().await;

    let found = timeout(WAIT_LIMIT, terminals.get(lost.meta.terminal_id)).await;

    assert_eq!(found, Ok(Some(lost)));
}

#[tokio::test]
async fn a_slow_call_is_an_error() {
    let (finish, wait) = mpsc::channel::<()>();

    let result = run_blocking(POLL_INTERVAL, move || wait.recv()).await;

    assert_eq!(result.unwrap_err().kind(), io::ErrorKind::TimedOut);
    finish.send(()).unwrap();
    assert_eq!(run_blocking(WAIT_LIMIT, || 5).await.unwrap(), 5);
}

#[test]
fn a_timeout_of_the_checks_tells_that_nothing_was_started() {
    assert_eq!(checks_failure(timed_out()), LaunchError::ChecksTimedOut);
    assert_eq!(launch_failure(timed_out()), LaunchError::TmuxFailed("no answer in time".into()));
}
