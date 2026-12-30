//! What tmux, the agents and the viewers must not inherit from the hub.

use std::ffi::OsString;

use crate::launch_key;

/// `DESKLOFT_TOKEN` is not listed, because agent hooks need it to report to the hub.
const ALWAYS_REMOVED: [&str; 5] =
    ["DESKLOFT_CONTROL_TOKEN", launch_key::VARIABLE, "TMUX", "TMUX_PANE", "CLAUDECODE"];
/// Set by cargo for each program that it runs, so it shows that `cargo run` started the hub.
const CARGO_MARKER: &str = "CARGO_MANIFEST_DIR";
/// Describe DeskLoft's own build. `RUSTUP_TOOLCHAIN` would even override the toolchain file of
/// the agent's project.
const SET_BY_CARGO: [&str; 4] =
    ["CARGO", "RUSTUP_TOOLCHAIN", "RUSTUP_TOOLCHAIN_SOURCE", "RUST_RECURSION_COUNT"];
const SET_BY_CARGO_PREFIXES: [&str; 2] = ["CARGO_MANIFEST_", "CARGO_PKG_"];

/// The variables to remove. Those of cargo stay if cargo did not start the hub, because then
/// the user has set them.
pub fn removed_variables() -> Vec<OsString> {
    let mut removed: Vec<_> = ALWAYS_REMOVED.map(OsString::from).into();
    if std::env::var_os(CARGO_MARKER).is_some() {
        removed.extend(std::env::vars_os().map(|(name, _)| name).filter(is_set_by_cargo));
    }
    removed
}

fn is_set_by_cargo(name: &OsString) -> bool {
    name.to_str().is_some_and(|name| {
        SET_BY_CARGO.contains(&name)
            || SET_BY_CARGO_PREFIXES.iter().any(|prefix| name.starts_with(prefix))
    })
}
