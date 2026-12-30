//! Runs agents in a private tmux server, so they survive a hub restart. This is the only
//! code that runs the `tmux` program. All calls block.

use std::ffi::{OsStr, OsString};
use std::io;
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::launch_key::{self, KeyHash, LaunchKey};
use crate::model::AgentKind;
use crate::process::{force_kill, is_running};
use crate::terminal::bindings::restrict_bindings;
use crate::terminal::environment::removed_variables;
use crate::terminal::launch::find_executable;

const PROGRAM: &str = "tmux";
const MIN_VERSION: (u32, u32) = (3, 2);
/// Runs an agent that has no arguments; see `agent_command`.
const ENV_PROGRAM: &str = "env";
/// Set on the agent's own pane, so panes that are split from it are not listed.
const META_OPTION: &str = "@deskloft_meta";
const LIST_FORMAT: &str = "#{session_name}|#{pane_pid}|#{pane_dead}|#{@deskloft_meta}";
const OPTIONS: [(&str, &str); 13] = [
    ("remain-on-exit", "on"),
    ("status", "off"),
    ("mouse", "on"),
    ("history-limit", "50000"),
    ("escape-time", "10"),
    ("window-size", "latest"),
    ("prefix", "None"),
    ("prefix2", "None"),
    ("default-terminal", "tmux-256color"),
    // Some agents advise the user to turn these on. Only an agent that asks gets focus reports,
    // or keys in a longer form.
    ("focus-events", "on"),
    ("extended-keys", "on"),
    // The server keeps the environment of the first launch. This refreshes the token for
    // each new session. The index leaves tmux's defaults, such as SSH_AUTH_SOCK, in place.
    ("update-environment[100]", "DESKLOFT_TOKEN"),
    // Each session gets its own, or none.
    ("update-environment[101]", launch_key::VARIABLE),
];
/// The longer form that most agents know. tmux has this option only since 3.5, so an error
/// about its name has to be ignored (`-q`).
const EXTENDED_KEYS_FORMAT: [&str; 5] =
    ["set-option", "-gq", "extended-keys-format", "csi-u", ";"];
/// Tells the viewers when tmux ignores what they type. Set for each viewer, because the server
/// may have been started by an older hub. The web client compares it; see `terminalInput.ts`.
const TITLE: &str = "#{?pane_in_mode,DeskLoft: scrolled back,DeskLoft}";
/// How often, and how long apart, to retry when the server exits during a command.
const EXIT_RETRIES: u32 = 10;
const EXIT_RETRY_DELAY: Duration = Duration::from_millis(20);
/// How long an agent may take to end after a hangup, and again after SIGKILL.
const EXIT_GRACE: Duration = Duration::from_secs(2);
const EXIT_POLL_INTERVAL: Duration = Duration::from_millis(20);

/// A private tmux server, named by its socket.
#[derive(Clone)]
pub struct Tmux {
    socket: String,
}

/// What the hub needs to rebuild a terminal after a restart. Stored in tmux.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TerminalMeta {
    pub terminal_id: Uuid,
    pub agent_kind: AgentKind,
    pub workspace: PathBuf,
    pub launched_at: DateTime<Utc>,
    pub agent_session_id: Option<String>,
    /// Set if the hooks of the agent prove their events; see `launch_key`. Agents that were
    /// launched by an older hub have none.
    #[serde(default)]
    pub key_hash: Option<KeyHash>,
}

pub struct Pane {
    pub meta: TerminalMeta,
    pub pid: u32,
    /// The agent has exited and only its screen is left.
    pub dead: bool,
}

pub enum Listing {
    Panes(Vec<Pane>),
    /// tmux said that no server runs, so every agent is gone.
    NoServer,
}

/// tmux's answer to a command.
enum Reply {
    Done(String),
    /// The command failed, with tmux's reason.
    Refused(String),
}

impl Tmux {
    pub fn new(socket: String) -> Self {
        Self { socket }
    }

    /// Whether a supported tmux is installed.
    pub fn version_ok() -> bool {
        tmux_command()
            .arg("-V")
            .output()
            .is_ok_and(|output| is_supported(&String::from_utf8_lossy(&output.stdout)))
    }

    /// Starts `argv` in a new session, in the folder `meta.workspace`. The program must be
    /// an absolute path. Check `version_ok` first: a missing tmux and a missing folder both
    /// give `NotFound`. The agent gets `key` through its environment, never through the
    /// arguments, which every user of this machine can read.
    pub fn launch(
        &self,
        meta: &TerminalMeta,
        argv: &[OsString],
        key: Option<&LaunchKey>,
    ) -> io::Result<()> {
        let agent = agent_command(argv)?;
        let encoded = to_hex(&serde_json::to_vec(meta)?);
        let session = session_name(meta.terminal_id);
        let target = pane_target(meta.terminal_id);

        // One invocation, so the options apply even to an agent that exits at once.
        let mut args = restrict_bindings();
        for (name, value) in OPTIONS {
            args.extend(["set-option", "-g", name, value, ";"].map(OsString::from));
        }
        args.extend(EXTENDED_KEYS_FORMAT.map(OsString::from));
        args.extend(["new-session", "-d", "-s", &session, "--"].map(OsString::from));
        args.extend(agent.into_iter().map(escape_separator));
        args.extend(
            [
                ";",
                "set-option",
                "-p",
                "-t",
                &target,
                META_OPTION,
                &encoded,
            ]
            .map(OsString::from),
        );

        // The folder is not passed with `-c`, where tmux would expand `#(...)`.
        match self.run_with(&args, Some(&meta.workspace), key)? {
            Reply::Done(_) => Ok(()),
            Reply::Refused(reason) => Err(io::Error::other(reason)),
        }
    }

    /// Lists the launched agents. An error means that their state is unknown, not that
    /// they are gone.
    pub fn list(&self) -> io::Result<Listing> {
        let args = ["list-panes", "-a", "-F", LIST_FORMAT].map(OsString::from);
        match self.run(&args, None)? {
            Reply::Done(output) => Ok(Listing::Panes(
                output.lines().filter_map(parse_pane).collect(),
            )),
            Reply::Refused(reason) if means_no_server(&reason) => Ok(Listing::NoServer),
            Reply::Refused(reason) => Err(io::Error::other(reason)),
        }
    }

    /// Ends the session and its agent, by force if the agent ignores the hangup. A session
    /// that is already gone is fine. Fails if the agent still runs afterwards, or without
    /// ending anything if `ps` cannot tell whether it does.
    pub fn kill(&self, terminal_id: Uuid) -> io::Result<()> {
        let agent = self.running_pid(terminal_id)?;
        if let Some(pid) = agent {
            // Checked first, because without the session a second attempt would find nothing.
            is_running(pid).ok_or_else(|| cannot_check(pid))?;
        }
        let args = ["kill-session", "-t", &session_target(terminal_id)].map(OsString::from);
        match self.run(&args, None)? {
            Reply::Refused(reason) if !means_no_session(&reason) => {
                return Err(io::Error::other(reason));
            }
            _ => {}
        }
        agent.map_or(Ok(()), end_process)
    }

    /// The agent's process, or `None` if it has exited. The PID of a dead pane is never
    /// returned, because another process may have it by now.
    fn running_pid(&self, terminal_id: Uuid) -> io::Result<Option<u32>> {
        let Listing::Panes(panes) = self.list()? else {
            return Ok(None);
        };
        let mut running = panes.iter().filter(|pane| !pane.dead);
        Ok(running
            .find(|pane| pane.meta.terminal_id == terminal_id)
            .map(|pane| pane.pid))
    }

    /// The command that shows the terminal, to be run in a PTY without `removed_variables`.
    pub fn attach_argv(&self, terminal_id: Uuid) -> Vec<OsString> {
        let target = session_target(terminal_id);
        // The browser terminal always understands UTF-8 (`-u`) and 24-bit colors, which its
        // `TERM` does not promise.
        let options = ["-u", "-T", "RGB"];
        let titles = ["set-option", "-g", "set-titles", "on", ";"];
        let title = ["set-option", "-g", "set-titles-string", TITLE, ";"];
        [PROGRAM]
            .into_iter()
            .chain(self.server_args())
            .chain(options)
            .chain(titles)
            .chain(title)
            .chain(["attach-session", "-t", &target])
            .map(OsString::from)
            .collect()
    }

    /// The attach command for a user's shell. The target is quoted because zsh expands
    /// words that start with `=`. Without `-f`, attaching when no server runs would start one
    /// with the user's configuration.
    pub fn attach_hint(&self, terminal_id: Uuid) -> String {
        let target = session_target(terminal_id);
        let server = self.server_args().join(" ");
        format!("{PROGRAM} {server} attach -t '{target}'")
    }

    /// Selects the private server and ignores the user's tmux configuration.
    fn server_args(&self) -> [&str; 4] {
        ["-L", &self.socket, "-f", "/dev/null"]
    }

    fn run(&self, args: &[OsString], folder: Option<&Path>) -> io::Result<Reply> {
        self.run_with(args, folder, None)
    }

    /// Runs one tmux command. A server that is just exiting drops the command, so it is
    /// sent again until that server is gone.
    fn run_with(
        &self,
        args: &[OsString],
        folder: Option<&Path>,
        key: Option<&LaunchKey>,
    ) -> io::Result<Reply> {
        let mut retries = EXIT_RETRIES;
        loop {
            let reply = self.run_once(args, folder, key)?;
            let exiting = matches!(&reply, Reply::Refused(reason) if means_server_exiting(reason));
            if !exiting || retries == 0 {
                return Ok(reply);
            }
            retries -= 1;
            thread::sleep(EXIT_RETRY_DELAY);
        }
    }

    fn run_once(
        &self,
        args: &[OsString],
        folder: Option<&Path>,
        key: Option<&LaunchKey>,
    ) -> io::Result<Reply> {
        let mut command = tmux_command();
        if let Some(key) = key {
            command.env(launch_key::VARIABLE, key.reveal());
        }
        command.args(self.server_args()).args(args);
        if let Some(folder) = folder {
            command.current_dir(folder);
        }
        let output = command.output()?;
        if output.status.success() {
            return Ok(Reply::Done(
                String::from_utf8_lossy(&output.stdout).into_owned(),
            ));
        }
        let reason = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        Ok(Reply::Refused(reason))
    }
}

fn tmux_command() -> Command {
    let mut command = Command::new(PROGRAM);
    command.stdin(Stdio::null());
    for name in removed_variables() {
        command.env_remove(name);
    }
    command
}

/// Waits for a process that was hung up, and kills it if it does not end.
fn end_process(pid: u32) -> io::Result<()> {
    if ends_in_time(pid)? {
        return Ok(());
    }
    force_kill(pid)?;
    if ends_in_time(pid)? {
        return Ok(());
    }
    Err(io::Error::other(format!("process {pid} survived SIGKILL")))
}

fn ends_in_time(pid: u32) -> io::Result<bool> {
    let deadline = Instant::now() + EXIT_GRACE;
    loop {
        match is_running(pid) {
            Some(false) => return Ok(true),
            Some(true) if Instant::now() >= deadline => return Ok(false),
            Some(true) => thread::sleep(EXIT_POLL_INTERVAL),
            None => return Err(cannot_check(pid)),
        }
    }
}

fn cannot_check(pid: u32) -> io::Error {
    io::Error::other(format!("cannot check process {pid}"))
}

fn session_name(terminal_id: Uuid) -> String {
    format!("dl-{terminal_id}")
}

/// `=` turns off tmux's prefix and pattern matching.
fn session_target(terminal_id: Uuid) -> String {
    format!("={}", session_name(terminal_id))
}

/// Commands that take a pane need the `:` to look for a session of that name.
fn pane_target(terminal_id: Uuid) -> String {
    format!("{}:", session_target(terminal_id))
}

/// tmux executes two or more words directly but passes a single word to a shell. `env`
/// adds a word without changing anything else.
fn agent_command(argv: &[OsString]) -> io::Result<Vec<OsString>> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    agent_command_with_path(argv, &path)
}

fn agent_command_with_path(argv: &[OsString], path: &OsStr) -> io::Result<Vec<OsString>> {
    let invalid = |message| Err(io::Error::new(io::ErrorKind::InvalidInput, message));
    match argv {
        [program, ..] if !Path::new(program).is_absolute() => {
            invalid("the agent's program must be an absolute path")
        }
        [] => invalid("the agent has no program"),
        // `env` would read it as a variable assignment.
        [program] if program.as_bytes().contains(&b'=') => {
            invalid("the path of the agent's program must not contain '='")
        }
        [program] => {
            let env = find_executable(ENV_PROGRAM, path).ok_or_else(|| {
                io::Error::new(io::ErrorKind::NotFound, "`env` was not found on PATH")
            })?;
            Ok(vec![env.into_os_string(), program.clone()])
        }
        _ => Ok(argv.to_vec()),
    }
}

/// tmux ends a command at an argument with a trailing `;`, unless it is written as `\;`.
fn escape_separator(arg: OsString) -> OsString {
    match arg.as_bytes().strip_suffix(b";") {
        Some(start) => OsString::from_vec([start, br"\;"].concat()),
        None => arg,
    }
}

/// Parses a line of `LIST_FORMAT`. `None` for panes that DeskLoft did not launch.
fn parse_pane(line: &str) -> Option<Pane> {
    let mut fields = line.splitn(4, '|');
    let session = fields.next()?;
    let pid = fields.next()?.parse().ok()?;
    let dead = fields.next()? == "1";
    let meta: TerminalMeta = serde_json::from_slice(&from_hex(fields.next()?)?).ok()?;
    (session == session_name(meta.terminal_id)).then_some(Pane { meta, pid, dead })
}

/// The socket refuses connections or does not exist. Other connection errors, such as a
/// denied permission, say nothing about the server.
fn means_no_server(reason: &str) -> bool {
    reason.starts_with("no server running on ")
        || (reason.starts_with("error connecting to ")
            && reason.ends_with("(No such file or directory)"))
}

fn means_no_session(reason: &str) -> bool {
    means_no_server(reason) || reason.starts_with("can't find session: ")
}

/// Also printed when the server crashes; a retry then finds no server.
fn means_server_exiting(reason: &str) -> bool {
    reason.starts_with("server exited")
}

/// Parses the output of `tmux -V`, such as `tmux 3.6a` or `tmux next-3.7`.
fn is_supported(version: &str) -> bool {
    let parse = || {
        let number = version.trim().strip_prefix("tmux ")?;
        let (major, minor) = number
            .strip_prefix("next-")
            .unwrap_or(number)
            .split_once('.')?;
        let minor = minor.split(|c: char| !c.is_ascii_digit()).next()?;
        Some((major.parse().ok()?, minor.parse().ok()?))
    };
    parse().is_some_and(|version: (u32, u32)| version >= MIN_VERSION)
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn from_hex(text: &str) -> Option<Vec<u8>> {
    let digit = |byte: u8| char::from(byte).to_digit(16);
    text.as_bytes()
        .chunks(2)
        .map(|pair| match pair {
            [high, low] => u8::try_from(digit(*high)? * 16 + digit(*low)?).ok(),
            _ => None,
        })
        .collect()
}

#[cfg(test)]
#[path = "tmux_env_tests.rs"]
mod env_tests;
#[cfg(test)]
#[path = "keys_tests.rs"]
mod keys_tests;
#[cfg(test)]
#[path = "tmux_test_server.rs"]
pub(crate) mod test_server;
#[cfg(test)]
#[path = "tmux_tests.rs"]
mod tests;
