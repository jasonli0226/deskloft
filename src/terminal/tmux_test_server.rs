//! A private tmux server for tests.

use std::fs;
use std::time::Instant;

use super::*;

const WAIT_LIMIT: Duration = Duration::from_secs(5);
const POLL_INTERVAL: Duration = Duration::from_millis(20);

/// A private tmux server and a temporary folder, both removed on drop.
pub struct TestServer {
    pub tmux: Tmux,
    pub dir: PathBuf,
}

impl TestServer {
    /// `None` when tmux is missing, unless the environment requires it.
    pub fn new() -> Option<Self> {
        if !Tmux::version_ok() {
            let required = std::env::var_os("DESKLOFT_REQUIRE_TMUX").is_some_and(|v| v == "1");
            assert!(!required, "tmux 3.2 or newer is required");
            println!("skipped: tmux is not installed");
            return None;
        }
        let name = format!("deskloft-test-{}", Uuid::new_v4());
        let dir = std::env::temp_dir().join(&name);
        fs::create_dir(&dir).unwrap();
        Some(Self {
            tmux: Tmux::new(name),
            dir: dir.canonicalize().unwrap(),
        })
    }

    pub fn meta(&self) -> TerminalMeta {
        TerminalMeta {
            terminal_id: Uuid::new_v4(),
            agent_kind: AgentKind::PiAgent,
            workspace: self.dir.clone(),
            launched_at: Utc::now(),
            agent_session_id: Some("pi:1|2;".into()),
            key_hash: None,
        }
    }

    pub fn launch(&self, argv: &[&str]) -> TerminalMeta {
        let meta = self.meta();
        self.tmux.launch(&meta, &words(argv), None).unwrap();
        meta
    }

    /// Runs a shell script as the agent, with the path of its output file as `$0`.
    pub fn launch_script(&self, meta: &TerminalMeta, script: &str, args: &[&str]) -> PathBuf {
        self.launch_script_with_key(meta, script, args, None)
    }

    pub fn launch_script_with_key(
        &self,
        meta: &TerminalMeta,
        script: &str,
        args: &[&str],
        key: Option<&LaunchKey>,
    ) -> PathBuf {
        let out = self.dir.join(format!("out-{}", meta.terminal_id));
        let mut argv = words(&["/bin/sh", "-c", script, out.to_str().unwrap()]);
        argv.extend(words(args));
        self.tmux.launch(meta, &argv, key).unwrap();
        out
    }

    pub fn panes(&self) -> Vec<Pane> {
        match self.tmux.list().unwrap() {
            Listing::Panes(panes) => panes,
            Listing::NoServer => Vec::new(),
        }
    }

    pub fn pane(&self, meta: &TerminalMeta) -> Pane {
        let same = |pane: &Pane| pane.meta.terminal_id == meta.terminal_id;
        self.panes().into_iter().find(same).unwrap()
    }

    pub fn query(&self, args: &[&str]) -> String {
        match self.tmux.run(&words(args), None).unwrap() {
            Reply::Done(output) => output,
            Reply::Refused(reason) => panic!("{reason}"),
        }
    }
}

impl Drop for TestServer {
    fn drop(&mut self) {
        // The replies are ignored because the server may have exited already.
        let _ = self.tmux.run(&words(&["kill-server"]), None);
        // tmux leaves its socket file behind and names it when nothing listens there.
        if let Ok(Reply::Refused(reason)) = self.tmux.run(&words(&["list-panes", "-a"]), None) {
            if let Some(socket) = reason.strip_prefix("no server running on ") {
                let _ = fs::remove_file(socket);
            }
        }
        let _ = fs::remove_dir_all(&self.dir);
    }
}

pub fn words(args: &[&str]) -> Vec<OsString> {
    args.iter().map(OsString::from).collect()
}

pub fn wait_until(what: &str, mut ready: impl FnMut() -> bool) {
    let deadline = Instant::now() + WAIT_LIMIT;
    while !ready() {
        assert!(Instant::now() < deadline, "timed out: {what}");
        std::thread::sleep(POLL_INTERVAL);
    }
}

pub fn read_when_written(file: &Path) -> String {
    wait_until("the agent's output", || file.exists());
    fs::read_to_string(file).unwrap()
}
