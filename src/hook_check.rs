//! Tells the user at startup when the Claude Code hooks are missing or outdated. Only reads the
//! settings; `deskloft install-hooks` changes them.

use std::path::Path;

use serde_json::Value;

use crate::claude::HOOK_EVENTS;
use crate::install::{hook_ports, quoted, read_settings};

/// One line about hooks that need attention, or `None` when there is nothing to do.
pub fn notice(settings: &Path, exe: &str, port: u16) -> Option<String> {
    // Without this folder, Claude Code was never used here.
    if !settings.parent()?.exists() {
        return None;
    }
    let shown = settings.display();
    let current = match read_settings(settings) {
        Ok(current) => current,
        Err(error) => return Some(format!("cannot check the Claude Code hooks in {shown}: {error}")),
    };
    let problem = problem(&current, port)?;
    let command = format!("{} install-hooks --port {port} --write", quoted(exe));
    Some(format!("Claude Code hooks {problem} ({shown}). To fix this, run: {command}"))
}

fn problem(settings: &Value, port: u16) -> Option<String> {
    let ports: Vec<_> =
        HOOK_EVENTS.iter().map(|event| (*event, hook_ports(settings, event))).collect();
    let missing: Vec<_> = ports
        .iter()
        .filter(|(_, ports)| !ports.contains(&port))
        .map(|(event, _)| *event)
        .collect();
    if missing.is_empty() {
        None
    } else if missing.len() < HOOK_EVENTS.len() {
        Some(format!("are outdated, missing {}", missing.join(", ")))
    } else if ports.iter().any(|(_, ports)| !ports.is_empty()) {
        Some("send to another port, not to this hub".into())
    } else {
        Some("are not installed, so its sessions do not appear".into())
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;

    use serde_json::{json, Value};

    use super::*;
    use crate::install::{hook_command, with_hooks};

    const EXE: &str = "/bin/deskloft";
    const PORT: u16 = 4517;

    struct ConfigDir(PathBuf);

    impl ConfigDir {
        fn new() -> Self {
            let name = format!("deskloft-hook-check-{}", uuid::Uuid::new_v4());
            let dir = std::env::temp_dir().join(name);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn notice(&self) -> Option<String> {
            notice(&self.0.join("settings.json"), EXE, PORT)
        }

        fn notice_for(&self, settings: &Value) -> Option<String> {
            fs::write(self.0.join("settings.json"), settings.to_string()).unwrap();
            self.notice()
        }
    }

    impl Drop for ConfigDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn installed(exe: &str, port: u16) -> Value {
        with_hooks(&json!({}), Some(&hook_command(exe, port))).unwrap()
    }

    #[test]
    fn complete_hooks_need_no_notice() {
        let dir = ConfigDir::new();
        assert_eq!(dir.notice_for(&installed(EXE, PORT)), None);
        // A build in another folder serves the same hooks.
        assert_eq!(dir.notice_for(&installed("/other/deskloft", PORT)), None);
    }

    #[test]
    fn names_the_events_that_an_older_version_did_not_register() {
        let mut settings = installed(EXE, PORT);
        settings["hooks"].as_object_mut().unwrap().remove("PostToolBatch");
        let notice = ConfigDir::new().notice_for(&settings).unwrap();
        assert!(notice.contains("outdated") && notice.contains("PostToolBatch"), "{notice}");
        assert!(!notice.contains("PreToolUse"), "{notice}");
        assert!(notice.contains("'/bin/deskloft' install-hooks --port 4517 --write"), "{notice}");
    }

    #[test]
    fn missing_hooks_are_reported_only_where_claude_code_is_set_up() {
        let dir = ConfigDir::new();
        let own = json!({"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "mine"}]}]}});
        for notice in [dir.notice(), dir.notice_for(&json!({})), dir.notice_for(&own)] {
            assert!(notice.unwrap().contains("not installed"));
        }
        assert_eq!(notice(&dir.0.join("none/settings.json"), EXE, PORT), None);
    }

    #[test]
    fn hooks_for_another_port_are_reported() {
        // The second port starts with the digits of the first one.
        for port in [4600, 45170] {
            let notice = ConfigDir::new().notice_for(&installed(EXE, port)).unwrap();
            assert!(notice.contains("another port"), "{notice}");
        }
    }

    #[test]
    fn unreadable_settings_are_reported_without_their_content() {
        let dir = ConfigDir::new();
        fs::write(dir.0.join("settings.json"), r#"{"env": "hunter2" "#).unwrap();
        let notice = dir.notice().unwrap();
        assert!(notice.contains("cannot check"), "{notice}");
        assert!(!notice.contains("hunter2"), "{notice}");
    }
}
