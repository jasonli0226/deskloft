//! Reads repository facts straight from `.git`, which is much faster than spawning `git`.

use std::fs;
use std::path::{Path, PathBuf};

/// Returns the closest directory at or above `path` that contains `.git`.
pub fn repo_root(path: &Path) -> Option<PathBuf> {
    path.ancestors().find(|dir| dir.join(".git").exists()).map(Path::to_path_buf)
}

pub fn branch(cwd: &Path) -> Option<String> {
    let dot_git = repo_root(cwd)?.join(".git");
    let git_dir = if dot_git.is_dir() {
        dot_git
    } else {
        // Worktrees and submodules use a file that points at the real directory.
        let pointer = fs::read_to_string(&dot_git).ok()?;
        dot_git.parent()?.join(pointer.strip_prefix("gitdir:")?.trim())
    };
    let head = fs::read_to_string(git_dir.join("HEAD")).ok()?;
    head.trim().strip_prefix("ref: refs/heads/").map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_branch_from_repo_and_worktree() {
        let root = std::env::temp_dir().join(format!("deskloft-{}", uuid::Uuid::new_v4()));
        let nested = root.join("repo/src");
        fs::create_dir_all(&nested).unwrap();
        fs::create_dir_all(root.join("repo/.git/worktrees/wt")).unwrap();
        fs::create_dir_all(root.join("wt")).unwrap();
        fs::write(root.join("repo/.git/HEAD"), "ref: refs/heads/feat/a\n").unwrap();
        fs::write(root.join("repo/.git/worktrees/wt/HEAD"), "ref: refs/heads/b\n").unwrap();
        fs::write(root.join("wt/.git"), "gitdir: ../repo/.git/worktrees/wt\n").unwrap();

        assert_eq!(branch(&nested).as_deref(), Some("feat/a"));
        assert_eq!(branch(&root.join("wt")).as_deref(), Some("b"));
        assert_eq!(repo_root(&nested.join("missing.rs")), Some(root.join("repo")));
        assert_eq!(repo_root(&root.join("other")), None);
        fs::remove_dir_all(&root).unwrap();
    }
}
