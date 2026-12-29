//! Hub token stored for `deskloft hook`, so it is neither in Claude Code's settings nor on a
//! command line. There is one file per hub port, readable only by the user.

use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

const FILE_MODE: u32 = 0o600;
const DIR_MODE: u32 = 0o700;

/// Location of the token for the hub on `port`, or `None` without a home directory.
pub fn default_path(port: u16) -> Option<PathBuf> {
    let absolute = |name| std::env::var_os(name).map(PathBuf::from).filter(|dir| dir.is_absolute());
    let config = absolute("XDG_CONFIG_HOME").or_else(|| Some(absolute("HOME")?.join(".config")))?;
    Some(config.join("deskloft").join(format!("hook-token-{port}")))
}

/// Picks the explicit token, or else the stored one.
pub fn resolve(explicit: Option<&str>, path: Option<&Path>) -> Result<Option<String>, String> {
    if let Some(token) = explicit.filter(|token| !token.is_empty()) {
        return Ok(Some(token.to_string()));
    }
    let Some(path) = path else {
        return Ok(None);
    };
    match fs::read_to_string(path) {
        Ok(token) => Ok(Some(token.trim().to_string())),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("cannot read hub token {}: {e}", path.display())),
    }
}

/// Stores the token atomically in a file that only the user can read.
pub fn store(path: &Path, token: &str) -> Result<(), String> {
    if token.is_empty() || token.trim() != token || token.chars().any(char::is_control) {
        return Err("the token is empty, padded or contains control characters".into());
    }
    let staged = path.with_extension("new");
    let stored = write_private(&staged, token).and_then(|()| fs::rename(&staged, path));
    if stored.is_err() {
        // Do not leave a copy of the token behind. The write error matters more.
        let _ = fs::remove_file(&staged);
    }
    stored.map_err(|e| format!("cannot store hub token {}: {e}", path.display()))
}

/// Deletes the stored token and reports whether there was one.
pub fn remove(path: &Path) -> Result<bool, String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("cannot remove hub token {}: {e}", path.display())),
    }
}

fn write_private(path: &Path, token: &str) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        DirBuilder::new().recursive(true).mode(DIR_MODE).create(dir)?;
    }
    // The mode only applies to new files, so do not reuse one from an interrupted run.
    if let Err(e) = fs::remove_file(path) {
        if e.kind() != io::ErrorKind::NotFound {
            return Err(e);
        }
    }
    let mut file = OpenOptions::new().write(true).create_new(true).mode(FILE_MODE).open(path)?;
    writeln!(file, "{token}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    /// A path in a fresh directory that is deleted when the test ends.
    struct TempToken(PathBuf);

    impl TempToken {
        fn new() -> Self {
            let id = uuid::Uuid::new_v4();
            Self(std::env::temp_dir().join(format!("deskloft-token-{id}")))
        }
        fn path(&self) -> PathBuf {
            self.0.join("deskloft/hook-token-4517")
        }
    }

    impl Drop for TempToken {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn stored_token_is_private_and_replaceable() {
        let temp = TempToken::new();
        let path = temp.path();
        store(&path, "old").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        store(&path, "t0k").unwrap();

        assert_eq!(resolve(None, Some(&path)).unwrap().as_deref(), Some("t0k"));
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&path), 0o600);
        assert_eq!(mode(path.parent().unwrap()), 0o700);
        assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
    }

    #[test]
    fn explicit_token_wins_unless_empty() {
        let temp = TempToken::new();
        let path = temp.path();
        store(&path, "stored").unwrap();
        assert_eq!(resolve(Some("mine"), Some(&path)).unwrap().as_deref(), Some("mine"));
        assert_eq!(resolve(Some(""), Some(&path)).unwrap().as_deref(), Some("stored"));
    }

    #[test]
    fn missing_token_is_not_an_error_but_an_unreadable_one_is() {
        let temp = TempToken::new();
        assert_eq!(resolve(None, None).unwrap(), None);
        assert_eq!(resolve(None, Some(&temp.path())).unwrap(), None);
        fs::create_dir_all(temp.path()).unwrap();
        assert!(resolve(None, Some(&temp.path())).is_err());
    }

    #[test]
    fn rejects_tokens_that_cannot_be_sent_in_a_header() {
        let temp = TempToken::new();
        for token in ["", " ", "a\r\nX-Evil: 1", " padded "] {
            assert!(store(&temp.path(), token).is_err(), "{token:?}");
        }
        assert!(!temp.path().exists());
    }

    #[test]
    fn remove_reports_whether_a_token_existed() {
        let temp = TempToken::new();
        store(&temp.path(), "t0k").unwrap();
        assert_eq!(remove(&temp.path()), Ok(true));
        assert!(!temp.path().exists());
        assert_eq!(remove(&temp.path()), Ok(false));
    }
}
