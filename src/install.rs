//! `deskloft install-hooks`: registers the hook command in Claude Code's settings.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::claude::HOOK_EVENTS;
use crate::hook_token;

/// Seconds before Claude Code gives up on the hook; the hook's own timeouts are shorter.
const HOOK_TIMEOUT_SECS: u32 = 2;
const COMMAND_MARKER: &str = "deskloft' hook --port ";

pub struct Options {
    /// Settings file, or `None` for Claude Code's default.
    pub settings: Option<PathBuf>,
    pub port: u16,
    /// Hub token to store for the hooks. Without one, a stored token is kept.
    pub token: Option<String>,
    pub token_file: Option<PathBuf>,
    pub remove: bool,
    pub write: bool,
}

/// Prints the planned change, and applies it when `write` is set.
pub fn run(options: Options) -> Result<(), String> {
    let Options { settings, port, token, token_file, remove, write } = options;
    let path = match settings {
        Some(path) => path,
        None => default_settings_path()?,
    };
    let current = read_settings(&path)?;
    let command = if remove {
        None
    } else {
        let exe = std::env::current_exe().map_err(|e| format!("cannot locate deskloft: {e}"))?;
        Some(hook_command(&exe.to_string_lossy(), port))
    };
    let next = with_hooks(&current, command.as_deref())?;

    println!("Settings: {}", path.display());
    match &command {
        Some(command) => {
            println!("Command:  {command}");
            println!("Events:   {}", HOOK_EVENTS.join(", "));
        }
        None => println!("Action:   remove DeskLoft hooks"),
    }
    update_token(token_file.as_deref(), token.as_deref(), remove, write)?;
    if next == current {
        println!("Settings are already up to date.");
    } else if write {
        write_settings(&path, &next)?;
        println!("Written. Existing hooks were kept.");
    } else {
        println!("Dry run: nothing changed. Re-run with --write to apply.");
    }
    if write {
        remove_old_backup(&path)?;
    }
    Ok(())
}

/// Stores or removes the hub token when `write` is set. Never prints the token itself.
fn update_token(
    file: Option<&Path>,
    token: Option<&str>,
    remove: bool,
    write: bool,
) -> Result<(), String> {
    let Some(file) = file else {
        return match token {
            Some(_) if !remove => Err("cannot store the hub token: HOME is not set".into()),
            _ => Ok(()),
        };
    };
    let shown = file.display();
    match token {
        _ if remove && write => {
            if hook_token::remove(file)? {
                println!("Token:    removed {shown}");
            }
        }
        _ if remove => {
            if file.exists() {
                println!("Token:    would remove {shown}");
            }
        }
        Some(token) if write => {
            hook_token::store(file, token)?;
            println!("Token:    stored in {shown}");
        }
        Some(_) => println!("Token:    would be stored in {shown}"),
        None if file.exists() => println!("Token:    already stored in {shown}"),
        None => println!("Token:    none (pass --token if the hub requires one)"),
    }
    Ok(())
}

pub fn default_settings_path() -> Result<PathBuf, String> {
    let dir = match std::env::var_os("CLAUDE_CONFIG_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => PathBuf::from(std::env::var_os("HOME").ok_or("HOME is not set")?).join(".claude"),
    };
    Ok(dir.join("settings.json"))
}

pub fn read_settings(path: &Path) -> Result<Value, String> {
    if !path.exists() {
        return Ok(json!({}));
    }
    let raw = fs::read_to_string(path).map_err(|e| format!("cannot read settings: {e}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("settings are not valid JSON: {e}"))
}

/// Replaces the file atomically, so a failed write leaves the original untouched and needs no
/// backup. Symlinks and permissions are preserved.
fn write_settings(path: &Path, settings: &Value) -> Result<(), String> {
    let describe = |e: std::io::Error| format!("cannot write settings: {e}");
    let mut body = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    body.push('\n');

    if !path.exists() {
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir).map_err(describe)?;
        }
        return fs::write(path, body).map_err(describe);
    }
    let target = path.canonicalize().map_err(describe)?;
    let staged = target.with_extension("json.deskloft-new");
    // Copying first gives the staged file the original permissions.
    let replaced = fs::copy(&target, &staged)
        .and_then(|_| fs::write(&staged, body))
        .and_then(|()| fs::rename(&staged, &target));
    if replaced.is_err() {
        // Settings may hold secrets, so do not leave the copy behind. The write error matters more.
        let _ = fs::remove_file(&staged);
    }
    replaced.map_err(describe)
}

/// Earlier versions kept a permanent copy of the settings, which may contain secrets.
fn remove_old_backup(path: &Path) -> Result<(), String> {
    let Ok(target) = path.canonicalize() else {
        return Ok(());
    };
    let backup = target.with_extension("json.deskloft-backup");
    match fs::remove_file(&backup) {
        Ok(()) => println!("Removed old backup: {}", backup.display()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("cannot remove old backup {}: {e}", backup.display())),
    }
    Ok(())
}

/// Returns settings with DeskLoft hooks replaced by `command`, or removed when it is `None`.
pub fn with_hooks(settings: &Value, command: Option<&str>) -> Result<Value, String> {
    let root = settings.as_object().ok_or("settings must be a JSON object")?;
    let old_hooks = match root.get("hooks") {
        Some(hooks) => hooks.as_object().ok_or("`hooks` must be an object")?.clone(),
        None => Map::new(),
    };

    let mut hooks = Map::new();
    for (event, groups) in &old_hooks {
        let groups = groups
            .as_array()
            .ok_or_else(|| format!("`hooks.{event}` must be an array"))?;
        let kept: Vec<Value> = groups.iter().filter(|g| !is_deskloft_group(g)).cloned().collect();
        if !kept.is_empty() || groups.is_empty() {
            hooks.insert(event.clone(), Value::Array(kept));
        }
    }
    if let Some(command) = command {
        for event in HOOK_EVENTS {
            let group = json!({
                "hooks": [{"type": "command", "command": command, "timeout": HOOK_TIMEOUT_SECS}]
            });
            if let Some(groups) = hooks.entry(*event).or_insert_with(|| json!([])).as_array_mut() {
                groups.push(group);
            }
        }
    }

    let mut next = root.clone();
    if !hooks.is_empty() || root.contains_key("hooks") {
        next.insert("hooks".into(), Value::Object(hooks));
    }
    Ok(Value::Object(next))
}

/// Ports that the DeskLoft hooks for `event` send to.
pub fn hook_ports(settings: &Value, event: &str) -> Vec<u16> {
    let groups = settings["hooks"][event].as_array().into_iter().flatten();
    groups
        .flat_map(|group| group["hooks"].as_array().into_iter().flatten())
        .filter_map(|hook| {
            let (_, port) = hook["command"].as_str()?.split_once(COMMAND_MARKER)?;
            port.split_whitespace().next()?.parse().ok()
        })
        .collect()
}

fn is_deskloft_group(group: &Value) -> bool {
    group["hooks"].as_array().is_some_and(|hooks| {
        !hooks.is_empty()
            && hooks.iter().all(|hook| {
                hook["command"].as_str().is_some_and(|c| c.contains(COMMAND_MARKER))
            })
    })
}

/// Builds the shell command. `|| true` matters: exit code 2, which argument parsing errors
/// produce, would make Claude Code block the tool call.
pub fn hook_command(exe: &str, port: u16) -> String {
    format!("{} hook --port {port} || true", quoted(exe))
}

/// Quotes a path for the shell.
pub fn quoted(path: &str) -> String {
    format!("'{}'", path.replace('\'', r"'\''"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::claude::HOOK_EVENTS;
    use serde_json::json;

    fn existing() -> Value {
        json!({
            "model": "opus",
            "hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": "mine"}]}]}
        })
    }

    #[test]
    fn adds_all_events_and_keeps_existing_hooks() {
        let next = with_hooks(&existing(), Some(&hook_command("/bin/deskloft", 4517))).unwrap();
        assert_eq!(next["model"], "opus");
        assert_eq!(next["hooks"]["PreToolUse"][0], existing()["hooks"]["PreToolUse"][0]);
        assert_eq!(next["hooks"]["PreToolUse"].as_array().unwrap().len(), 2);
        for event in HOOK_EVENTS {
            assert!(next["hooks"][event].is_array(), "{event}");
        }
    }

    #[test]
    fn reinstall_replaces_and_remove_restores() {
        let first = with_hooks(&existing(), Some(&hook_command("/old/deskloft", 1))).unwrap();
        let command = hook_command("/new/deskloft", 2);
        let second = with_hooks(&first, Some(&command)).unwrap();
        assert_eq!(second, with_hooks(&existing(), Some(&command)).unwrap());
        assert_eq!(with_hooks(&second, None).unwrap(), existing());
        assert_eq!(with_hooks(&json!({}), None).unwrap(), json!({}));
    }

    #[test]
    fn rejects_unexpected_shapes() {
        assert!(with_hooks(&json!([]), Some("x")).is_err());
        assert!(with_hooks(&json!({"hooks": []}), Some("x")).is_err());
        assert!(with_hooks(&json!({"hooks": {"Stop": {}}}), Some("x")).is_err());
    }

    #[test]
    fn command_is_quoted_and_can_never_block_claude() {
        let command = hook_command("/a b/it's/deskloft", 4517);
        assert_eq!(command, r"'/a b/it'\''s/deskloft' hook --port 4517 || true");
    }

    fn options(dir: &Path, token: Option<&str>, remove: bool, write: bool) -> Options {
        Options {
            settings: Some(dir.join("settings.json")),
            port: 4517,
            token: token.map(String::from),
            token_file: Some(dir.join("config/hook-token-4517")),
            remove,
            write,
        }
    }

    #[test]
    fn token_is_stored_outside_the_settings_until_removed() {
        let dir = std::env::temp_dir().join(format!("deskloft-install-{}", uuid::Uuid::new_v4()));
        let token_file = dir.join("config/hook-token-4517");

        run(options(&dir, Some("t0k-secret"), false, false)).unwrap();
        let after_dry_run = token_file.exists();
        run(options(&dir, Some("t0k-secret"), false, true)).unwrap();
        run(options(&dir, None, false, true)).unwrap();
        let stored = hook_token::resolve(None, Some(&token_file));
        let settings = fs::read_to_string(dir.join("settings.json")).unwrap();
        run(options(&dir, Some("t0k-secret"), true, false)).unwrap();
        let after_dry_removal = token_file.exists();
        run(options(&dir, Some("t0k-secret"), true, true)).unwrap();
        let after_removal = token_file.exists();
        fs::remove_dir_all(&dir).unwrap();

        assert!(!after_dry_run);
        assert_eq!(stored.unwrap().as_deref(), Some("t0k-secret"));
        assert!(!settings.contains("t0k-secret"));
        assert!(after_dry_removal);
        assert!(!after_removal);
    }

    #[test]
    fn writing_leaves_no_copies_of_the_settings_behind() {
        let dir = std::env::temp_dir().join(format!("deskloft-install-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        fs::write(&path, r#"{"env":{"API_KEY":"x"}}"#).unwrap();
        // Left by an older DeskLoft version.
        fs::write(dir.join("settings.json.deskloft-backup"), "{}").unwrap();

        run(options(&dir, None, false, true)).unwrap();

        let files: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        let written = read_settings(&path).unwrap();
        fs::remove_dir_all(&dir).unwrap();
        assert_eq!(files, ["settings.json"]);
        assert_eq!(written["env"]["API_KEY"], "x");
        assert!(written["hooks"]["Stop"].is_array());
    }
}
