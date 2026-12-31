//! Creates the fake programs that tests run. Also included by `tests/hub_control.rs`.

use std::path::Path;
use std::process::Command;

const WRITE_AND_ALLOW_RUNNING: &str = r#"printf %s "$2" > "$1" && chmod 755 "$1""#;

/// Writes an executable script from a process of its own, and waits for its end.
///
/// Do not replace this with `fs::write`. Linux refuses to run a file that is open for writing
/// ("Text file busy"), and a process that another test starts during the write holds a copy of
/// the write handle until it calls `exec`. Here the test program never has such a handle.
pub(crate) fn write_stub(path: &Path, script: &str) {
    let status = Command::new("/bin/sh")
        .args(["-c", WRITE_AND_ALLOW_RUNNING, "sh"])
        .arg(path)
        .arg(script)
        .status()
        .unwrap();
    assert!(status.success(), "cannot write {}: {status}", path.display());
}
