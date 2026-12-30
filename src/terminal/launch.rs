//! Launch rules: which program runs an agent, where it lives, and which folders are valid.

use std::error::Error;
use std::ffi::{OsStr, OsString};
use std::fmt;
use std::fs;
use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use uuid::Uuid;

use crate::model::AgentKind;

/// Launchable agents, in the order they are offered.
const LAUNCHABLE: [AgentKind; 5] = [
    AgentKind::ClaudeCode,
    AgentKind::Codex,
    AgentKind::Antigravity,
    AgentKind::PiAgent,
    AgentKind::Jas,
];
const EXECUTE_BITS: u32 = 0o111;

/// The command for a new terminal.
pub struct LaunchSpec {
    /// The program's absolute path, then its arguments. Never passed through a shell.
    pub argv: Vec<OsString>,
    /// Set when the session ID is known before the agent starts.
    pub agent_session_id: Option<String>,
}

#[derive(Debug, PartialEq)]
pub enum LaunchError {
    UnknownAgent,
    FolderNotFound,
    FolderNotAccessible,
    NotADirectory,
    TooManyTerminals,
    TmuxMissing,
    /// The checks took too long, so nothing was started.
    ChecksTimedOut,
    TmuxFailed(String),
}

impl fmt::Display for LaunchError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownAgent => f.write_str("This agent is not installed or cannot be launched."),
            Self::FolderNotFound => {
                f.write_str("Folder not found. Enter a full path or one starting with ~/.")
            }
            Self::FolderNotAccessible => {
                f.write_str("That folder cannot be opened. Check its permissions.")
            }
            Self::NotADirectory => f.write_str("That path is a file. Choose a folder."),
            Self::TooManyTerminals => {
                f.write_str("Too many terminals are open. Close one and try again.")
            }
            Self::TmuxMissing => f.write_str("tmux 3.2 or newer is needed. Install it and try again."),
            Self::ChecksTimedOut => f.write_str(
                "The checks before the launch took too long. Nothing was started. Try again.",
            ),
            Self::TmuxFailed(detail) => write!(f, "tmux failed: {detail}"),
        }
    }
}

impl Error for LaunchError {}

fn program_name(kind: AgentKind) -> Option<&'static str> {
    match kind {
        AgentKind::ClaudeCode => Some("claude"),
        AgentKind::Codex => Some("codex"),
        AgentKind::Antigravity => Some("agy"),
        AgentKind::PiAgent => Some("pi"),
        AgentKind::Jas => Some("jas"),
        AgentKind::Custom => None,
    }
}

fn is_executable(file: &Path) -> bool {
    fs::metadata(file)
        .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & EXECUTE_BITS != 0)
}

/// Looks up `name` in the absolute entries of `path`. Relative entries are skipped because
/// the launched program runs in another folder.
pub(super) fn find_executable(name: &str, path: &OsStr) -> Option<PathBuf> {
    std::env::split_paths(path)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(name))
        .find(|file| is_executable(file))
}

fn find_program(kind: AgentKind, path: &OsStr) -> Option<PathBuf> {
    find_executable(program_name(kind)?, path)
}

/// The agents whose program is installed on `path`.
pub fn available_agents(path: &OsStr) -> Vec<AgentKind> {
    LAUNCHABLE
        .into_iter()
        .filter(|kind| find_program(*kind, path).is_some())
        .collect()
}

pub fn launch_spec(
    kind: AgentKind,
    terminal_id: Uuid,
    path: &OsStr,
) -> Result<LaunchSpec, LaunchError> {
    let program = find_program(kind, path).ok_or(LaunchError::UnknownAgent)?;
    let mut argv = vec![program.into_os_string()];
    let mut agent_session_id = None;
    // Pi accepts a session ID up front, which links the terminal to its session log.
    if kind == AgentKind::PiAgent {
        argv.extend(["--session-id".into(), terminal_id.to_string().into()]);
        agent_session_id = Some(format!("pi:{terminal_id}"));
    }
    Ok(LaunchSpec {
        argv,
        agent_session_id,
    })
}

/// Returns the canonical directory for an absolute path, `~` or `~/...`.
pub fn resolve_folder(input: &str, home: &Path) -> Result<PathBuf, LaunchError> {
    let folder = match input.strip_prefix('~') {
        Some("") => home.to_path_buf(),
        // Extra slashes would make `join` discard `home`.
        Some(rest) if rest.starts_with('/') => home.join(rest.trim_start_matches('/')),
        _ => PathBuf::from(input),
    };
    if !folder.is_absolute() {
        return Err(LaunchError::FolderNotFound);
    }
    let folder = folder.canonicalize().map_err(folder_error)?;
    if !folder.is_dir() {
        return Err(LaunchError::NotADirectory);
    }
    // Looking up `.` needs the same permission as working in the folder.
    fs::metadata(folder.join(".")).map_err(folder_error)?;
    Ok(folder)
}

fn folder_error(error: io::Error) -> LaunchError {
    match error.kind() {
        io::ErrorKind::PermissionDenied => LaunchError::FolderNotAccessible,
        _ => LaunchError::FolderNotFound,
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::{symlink, PermissionsExt};

    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let id = Uuid::new_v4();
            let dir = std::env::temp_dir().join(format!("deskloft-launch-{id}"));
            fs::create_dir_all(&dir).unwrap();
            Self(dir.canonicalize().unwrap())
        }

        fn file(&self, name: &str, mode: u32) -> PathBuf {
            let file = self.0.join(name);
            fs::write(&file, "#!/bin/sh\n").unwrap();
            fs::set_permissions(&file, fs::Permissions::from_mode(mode)).unwrap();
            file
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn lists_only_installed_agents() {
        let bin = TempDir::new();
        bin.file("pi", 0o755);
        bin.file("claude", 0o100);
        bin.file("jas", 0o644);
        fs::create_dir(bin.0.join("codex")).unwrap();
        symlink(bin.0.join("missing"), bin.0.join("agy")).unwrap();

        let found = available_agents(bin.0.as_os_str());

        assert_eq!(found, [AgentKind::ClaudeCode, AgentKind::PiAgent]);
    }

    #[test]
    fn the_first_path_entry_wins_and_links_are_kept() {
        let (first, second) = (TempDir::new(), TempDir::new());
        let real = second.file("claude-1.2", 0o755);
        second.file("claude", 0o755);
        let link = first.0.join("claude");
        symlink(real, &link).unwrap();
        let path = std::env::join_paths([&first.0, &second.0]).unwrap();

        let spec = launch_spec(AgentKind::ClaudeCode, Uuid::new_v4(), &path).unwrap();

        assert_eq!(spec.argv, [link.into_os_string()]);
    }

    #[test]
    fn ignores_relative_and_empty_path_entries() {
        let bin = TempDir::new();
        bin.file("claude", 0o755);
        let cwd = std::env::current_dir().unwrap();
        let up: PathBuf = cwd.components().skip(1).map(|_| "..").collect();
        let relative = up.join(bin.0.strip_prefix("/").unwrap());
        assert!(relative.join("claude").is_file());
        let path = std::env::join_paths([PathBuf::new(), relative]).unwrap();

        assert_eq!(available_agents(&path), []);
    }

    #[test]
    fn pi_gets_a_session_id() {
        let bin = TempDir::new();
        let pi = bin.file("pi", 0o755);
        let id = Uuid::new_v4();

        let spec = launch_spec(AgentKind::PiAgent, id, bin.0.as_os_str()).unwrap();

        let id_text = id.to_string();
        assert_eq!(
            spec.argv,
            [pi.as_os_str(), "--session-id".as_ref(), id_text.as_ref()]
        );
        assert_eq!(spec.agent_session_id, Some(format!("pi:{id}")));
    }

    #[test]
    fn other_agents_run_without_arguments() {
        let bin = TempDir::new();
        let programs = [
            (AgentKind::ClaudeCode, "claude"),
            (AgentKind::Codex, "codex"),
            (AgentKind::Antigravity, "agy"),
            (AgentKind::Jas, "jas"),
        ];
        for (kind, program) in programs {
            let file = bin.file(program, 0o755);

            let spec = launch_spec(kind, Uuid::new_v4(), bin.0.as_os_str()).unwrap();

            assert_eq!(spec.argv, [file.into_os_string()]);
            assert_eq!(spec.agent_session_id, None);
        }
    }

    #[test]
    fn custom_agents_are_refused() {
        let bin = TempDir::new();
        bin.file("custom", 0o755);

        let result = launch_spec(AgentKind::Custom, Uuid::new_v4(), bin.0.as_os_str());

        assert_eq!(result.err(), Some(LaunchError::UnknownAgent));
    }

    #[test]
    fn missing_programs_are_refused() {
        let bin = TempDir::new();

        let result = launch_spec(AgentKind::Codex, Uuid::new_v4(), bin.0.as_os_str());

        assert_eq!(result.err(), Some(LaunchError::UnknownAgent));
    }

    #[test]
    fn resolves_home_and_links() {
        let home = TempDir::new();
        let repo = home.0.join("repo");
        fs::create_dir(&repo).unwrap();
        let link = home.0.join("link");
        symlink(&repo, &link).unwrap();

        assert_eq!(resolve_folder("~", &home.0), Ok(home.0.clone()));
        assert_eq!(resolve_folder("~/repo", &home.0), Ok(repo.clone()));
        assert_eq!(resolve_folder("~//repo", &home.0), Ok(repo.clone()));
        assert_eq!(resolve_folder(link.to_str().unwrap(), &home.0), Ok(repo));
    }

    #[test]
    fn refuses_folders_that_cannot_be_entered() {
        let home = TempDir::new();
        let locked = home.0.join("locked");
        let inner = locked.join("inner");
        fs::create_dir_all(&inner).unwrap();
        let set_mode =
            |mode| fs::set_permissions(&locked, fs::Permissions::from_mode(mode)).unwrap();
        let check = |folder: &Path| resolve_folder(folder.to_str().unwrap(), &home.0);

        set_mode(0o600);
        // Root may enter every folder.
        let is_root = fs::metadata(&inner).is_ok();
        let results = [check(&locked), check(&inner)];
        // An agent can work in a folder that it cannot list.
        set_mode(0o100);
        let unlisted = check(&locked);
        set_mode(0o700);

        if !is_root {
            assert_eq!(results, [const { Err(LaunchError::FolderNotAccessible) }; 2]);
        }
        assert_eq!(unlisted, Ok(locked));
    }

    #[test]
    fn refuses_bad_folders() {
        let home = TempDir::new();
        let file = home.file("notes", 0o644);
        let missing = home.0.join("missing");
        let check = |input: &str| resolve_folder(input, &home.0).err();

        assert_eq!(
            check(missing.to_str().unwrap()),
            Some(LaunchError::FolderNotFound)
        );
        assert_eq!(
            check(file.to_str().unwrap()),
            Some(LaunchError::NotADirectory)
        );
        for input in ["", "src", "./src", "~other"] {
            assert_eq!(check(input), Some(LaunchError::FolderNotFound), "{input:?}");
        }
    }
}
