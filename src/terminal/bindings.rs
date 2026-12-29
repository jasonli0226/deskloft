//! What the mouse and the keys do in a terminal, besides reaching the agent. tmux's defaults
//! include menus that split the pane, or kill or replace the agent, without confirmation.

use std::ffi::OsString;

const ROOT: &str = "root";
/// All that stays in the root table, so a menu that a newer tmux adds is gone too. These are
/// tmux's own defaults: focus, select with the mouse, scroll, and paste with the middle button.
/// `send-keys -M` passes the event on, to copy mode or to an agent that uses the mouse.
const ROOT_BINDINGS: [(&str, &str); 4] = [
    ("MouseDown1Pane", "select-pane -t = ; send-keys -M"),
    (
        "MouseDrag1Pane",
        "if-shell -F '#{||:#{pane_in_mode},#{mouse_any_flag}}' \
         { send-keys -M } { copy-mode -M }",
    ),
    (
        "WheelUpPane",
        // Nested, because `||` takes only two values before tmux 3.6.
        "if-shell -F '#{||:#{alternate_on},#{||:#{pane_in_mode},#{mouse_any_flag}}}' \
         { send-keys -M } { copy-mode -e }",
    ),
    (
        "MouseDown2Pane",
        "select-pane -t = ; if-shell -F '#{||:#{pane_in_mode},#{mouse_any_flag}}' \
         { send-keys -M } { paste-buffer -p }",
    ),
];
/// The keys of both copy modes that open a command prompt or use `run-shell`. tmux 3.2 has to
/// know every name here, because an unknown one is an error even with `-q`. A known key without
/// a binding is fine.
const COPY_MODE_KEYS: [(&str, &[&str]); 2] = [
    (
        "copy-mode",
        &[
            "C-r", "C-s", "C-M-r", "C-M-s", "F", "T", "f", "g", "t", "M-1", "M-2", "M-3", "M-4",
            "M-5", "M-6", "M-7", "M-8", "M-9", "DoubleClick1Pane", "TripleClick1Pane",
        ],
    ),
    (
        "copy-mode-vi",
        &[
            "/", "?", ":", "F", "T", "f", "t", "1", "2", "3", "4", "5", "6", "7", "8", "9",
            "DoubleClick1Pane", "TripleClick1Pane",
        ],
    ),
];

/// tmux commands that leave only harmless bindings, each with its separator. They can run again
/// on the same server.
pub fn restrict_bindings() -> Vec<OsString> {
    let mut args = vec!["unbind-key", "-a", "-T", ROOT, ";"];
    for (key, command) in ROOT_BINDINGS {
        args.extend(["bind-key", "-T", ROOT, key, command, ";"]);
    }
    for (table, keys) in COPY_MODE_KEYS {
        for key in keys {
            args.extend(["unbind-key", "-T", table, key, ";"]);
        }
    }
    args.into_iter().map(OsString::from).collect()
}

#[cfg(test)]
#[path = "bindings_tests.rs"]
mod tests;
