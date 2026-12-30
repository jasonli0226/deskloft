//! Every test uses its own tmux server, never the user's.

use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;
use std::time::Instant;

use super::test_server::{read_when_written, wait_until, words, TestServer};
use super::*;
use crate::process::is_running;

/// Writes atomically, so a reader never sees a partial file.
const SAVE_PWD: &str = r#"pwd -P > "$0.tmp" && mv "$0.tmp" "$0"; exec cat"#;
/// Reports when the trap is set. Outlives its terminal, but not the test's folder.
const IGNORE_HANGUP: &str = r#"trap '' HUP; : > "$0"; while [ -e "$0" ]; do sleep 0.1; done"#;
const SAVE_ARGS: &str = r#"printf '%s\n' "$@" > "$0.tmp" && mv "$0.tmp" "$0"; exec cat"#;

fn contains_file(dir: &Path, name: &str) -> bool {
    fs::read_dir(dir).unwrap().any(|entry| {
        let entry = entry.unwrap();
        entry.file_name() == name
            || (entry.file_type().unwrap().is_dir() && contains_file(&entry.path(), name))
    })
}

#[test]
fn launch_is_listed_with_its_metadata() {
    let Some(server) = TestServer::new() else {
        return;
    };
    let meta = server.launch(&["/bin/cat"]);

    let panes = server.panes();

    assert_eq!(panes.len(), 1);
    assert_eq!(panes[0].meta, meta);
    assert!(!panes[0].dead);
    assert_eq!(is_running(panes[0].pid), Some(true));
}

#[test]
fn keeps_the_screen_of_an_agent_that_exits_at_once() {
    let Some(server) = TestServer::new() else {
        return;
    };
    let meta = server.launch(&["/bin/sh", "-c", "echo boom; exit 3"]);

    wait_until("the pane is dead", || server.pane(&meta).dead);

    // tmux scrolls the first line into the history to make room for its "Pane is dead" line.
    let target = pane_target(meta.terminal_id);
    let screen = server.query(&["capture-pane", "-p", "-S", "-", "-t", &target]);
    assert!(screen.contains("boom"), "{screen}");
}

#[test]
fn launches_in_awkward_folders() {
    let Some(server) = TestServer::new() else {
        return;
    };
    for name in ["a b", "x;", "#(touch pwned)", "日本"] {
        let mut meta = server.meta();
        meta.workspace = server.dir.join(name);
        fs::create_dir(&meta.workspace).unwrap();

        let out = server.launch_script(&meta, SAVE_PWD, &[]);

        let folder = read_when_written(&out);
        assert_eq!(
            folder.trim_end_matches('\n'),
            meta.workspace.to_str().unwrap()
        );
        assert_eq!(server.pane(&meta).meta, meta);
    }
    assert!(!contains_file(&server.dir, "pwned"));
}

#[test]
fn passes_arguments_unchanged() {
    let Some(server) = TestServer::new() else {
        return;
    };
    let args = [
        "x;", r"x\;", ";", "a;b", "-d", "#{pid}", "$HOME", "{", "", "a b",
    ];

    let out = server.launch_script(&server.meta(), SAVE_ARGS, &args);

    let received = read_when_written(&out);
    assert_eq!(received, args.map(|arg| format!("{arg}\n")).concat());
}

#[test]
fn runs_a_program_without_arguments_directly() {
    let Some(server) = TestServer::new() else {
        return;
    };
    let program = server.dir.join("my $(touch pwned) shell;");
    symlink("/bin/sh", &program).unwrap();

    let meta = server.launch(&[program.to_str().unwrap()]);

    let pid = server.pane(&meta).pid.to_string();
    wait_until("the agent runs", || {
        let ps = Command::new("ps")
            .args(["-o", "args=", "-p", &pid])
            .output()
            .unwrap();
        String::from_utf8_lossy(&ps.stdout).trim_end() == program.to_str().unwrap()
    });
    assert!(!contains_file(&server.dir, "pwned"));
}

#[test]
fn refuses_programs_it_cannot_run_directly() {
    // These are refused before tmux runs, so tmux is not needed.
    let tmux = Tmux::new(format!("deskloft-test-{}", Uuid::new_v4()));
    let meta = TerminalMeta {
        terminal_id: Uuid::new_v4(),
        agent_kind: AgentKind::Codex,
        workspace: std::env::temp_dir(),
        launched_at: Utc::now(),
        agent_session_id: None,
        key_hash: None,
    };
    for argv in [&[][..], &["cat"], &["/a=b/cat"]] {
        let error = tmux.launch(&meta, &words(argv), None).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidInput, "{argv:?}");
    }
}

#[test]
fn resolves_env_from_path_or_reports_missing() {
    use std::os::unix::fs::PermissionsExt;

    let root = std::env::temp_dir().join(format!("deskloft-env-test-{}", Uuid::new_v4()));
    let bin = root.join("bin");
    fs::create_dir_all(&bin).unwrap();
    let env_bin = bin.join("env");
    fs::write(&env_bin, "#!/bin/sh\n").unwrap();
    fs::set_permissions(&env_bin, fs::Permissions::from_mode(0o644)).unwrap();

    // Non-executable or missing `env` fails with NotFound.
    let one_word = words(&["/bin/cat"]);
    let err = agent_command_with_path(&one_word, bin.as_os_str()).unwrap_err();
    assert_eq!(err.kind(), io::ErrorKind::NotFound);
    assert!(err.to_string().contains("env"), "{err}");
    assert_eq!(
        agent_command_with_path(&one_word, OsStr::new("")).unwrap_err().kind(),
        io::ErrorKind::NotFound
    );

    // Relative PATH entries are ignored; executable `env` in an absolute entry is used.
    fs::set_permissions(&env_bin, fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(
        agent_command_with_path(&one_word, OsStr::new("relative/bin")).unwrap_err().kind(),
        io::ErrorKind::NotFound
    );
    let resolved = agent_command_with_path(&one_word, bin.as_os_str()).unwrap();
    assert_eq!(resolved, vec![env_bin.into_os_string(), OsString::from("/bin/cat")]);

    // Multi-word commands do not need `env`.
    let two_words = words(&["/bin/cat", "-n"]);
    assert_eq!(agent_command_with_path(&two_words, OsStr::new("")).unwrap(), two_words);

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn ctrl_b_is_not_a_prefix() {
    let Some(server) = TestServer::new() else {
        return;
    };
    server.launch(&["/bin/cat"]);

    for option in ["prefix", "prefix2"] {
        assert_eq!(
            server.query(&["show-options", "-gv", option]).trim(),
            "None"
        );
    }
}

#[test]
fn kill_ends_the_agent() {
    let Some(server) = TestServer::new() else {
        return;
    };
    let meta = server.launch(&["/bin/cat"]);
    let other = server.launch(&["/bin/cat"]);
    let pid = server.pane(&meta).pid;

    let start = Instant::now();
    server.tmux.kill(meta.terminal_id).unwrap();

    assert!(start.elapsed() < EXIT_GRACE, "{:?}", start.elapsed());
    assert_eq!(is_running(pid), Some(false));
    server.tmux.kill(meta.terminal_id).unwrap();
    let left = server.panes();
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].meta, other);
    assert_eq!(is_running(left[0].pid), Some(true));
}

#[test]
fn kill_ends_an_agent_that_ignores_hangup() {
    let Some(server) = TestServer::new() else {
        return;
    };
    let meta = server.meta();
    let ready = server.launch_script(&meta, IGNORE_HANGUP, &[]);
    read_when_written(&ready);
    let pid = server.pane(&meta).pid;

    server.tmux.kill(meta.terminal_id).unwrap();

    assert_eq!(is_running(pid), Some(false));
}

#[test]
fn never_signals_the_old_pid_of_an_exited_agent() {
    let Some(server) = TestServer::new() else {
        return;
    };
    let running = server.launch(&["/bin/cat"]);
    let exited = server.launch(&["/bin/sh", "-c", "exit 3"]);
    wait_until("the pane is dead", || server.pane(&exited).dead);

    let pid = |meta: &TerminalMeta| server.tmux.running_pid(meta.terminal_id).unwrap();
    assert_eq!(pid(&running), Some(server.pane(&running).pid));
    assert_eq!(pid(&exited), None);

    server.tmux.kill(exited.terminal_id).unwrap();
    assert_eq!(server.panes().len(), 1);
}

#[test]
fn launches_while_the_previous_server_exits() {
    let Some(server) = TestServer::new() else {
        return;
    };
    // Killing the last session ends the server, which the next command may still reach.
    for _ in 0..20 {
        let meta = server.launch(&["/bin/cat"]);
        server.tmux.kill(meta.terminal_id).unwrap();
        server.tmux.kill(meta.terminal_id).unwrap();
    }
}

#[test]
fn refuses_a_second_launch_with_the_same_id() {
    let Some(server) = TestServer::new() else {
        return;
    };
    let meta = server.launch(&["/bin/cat"]);

    let error = server
        .tmux
        .launch(&meta, &words(&["/bin/cat"]), None)
        .unwrap_err();

    assert!(error.to_string().contains("duplicate session"), "{error}");
    assert!(!server.pane(&meta).dead);
}

#[test]
fn lists_only_the_panes_it_launched() {
    let Some(server) = TestServer::new() else {
        return;
    };
    let meta = server.launch(&["/bin/cat"]);
    let target = pane_target(meta.terminal_id);
    server.query(&["split-window", "-d", "-t", &target, "--", "/bin/cat", "-"]);
    server.query(&["new-session", "-d", "-s", "other", "--", "/bin/cat", "-"]);
    server.query(&["set-option", "-p", "-t", "=other:", META_OPTION, "6e6f"]);

    let panes = server.panes();

    assert_eq!(panes.len(), 1);
    assert_eq!(panes[0].meta, meta);
}

#[test]
fn reports_no_server() {
    let Some(server) = TestServer::new() else {
        return;
    };
    assert!(matches!(server.tmux.list().unwrap(), Listing::NoServer));

    let meta = server.launch(&["/bin/cat"]);
    server.tmux.kill(meta.terminal_id).unwrap();
    assert!(matches!(server.tmux.list().unwrap(), Listing::NoServer));
}

#[test]
fn only_a_clear_answer_means_no_server() {
    for reason in [
        "no server running on /tmp/tmux-1000/deskloft-4517",
        "error connecting to /tmp/tmux-1000/deskloft-4517 (No such file or directory)",
    ] {
        assert!(means_no_server(reason), "{reason}");
    }
    for reason in [
        "",
        "error connecting to /tmp/tmux-1000/deskloft-4517 (Permission denied)",
        "server exited unexpectedly",
        "can't find session: dl-1",
    ] {
        assert!(!means_no_server(reason), "{reason}");
    }
}

#[test]
fn attaches_to_the_exact_session() {
    let Some(server) = TestServer::new() else {
        return;
    };
    let tmux = Tmux::new("deskloft-1".into());
    let id = Uuid::new_v4();
    let target = format!("=dl-{id}");

    let expected = [
        "tmux",
        "-L",
        "deskloft-1",
        "-f",
        "/dev/null",
        "-u",
        "-T",
        "RGB",
        "set-option",
        "-g",
        "set-titles",
        "on",
        ";",
        "set-option",
        "-g",
        "set-titles-string",
        "#{?pane_in_mode,DeskLoft: scrolled back,DeskLoft}",
        ";",
        "attach-session",
        "-t",
    ];
    assert_eq!(
        tmux.attach_argv(id),
        [&words(&expected)[..], &words(&[&target])].concat()
    );
    assert_eq!(
        tmux.attach_hint(id),
        format!("tmux -L deskloft-1 -f /dev/null attach -t '{target}'")
    );

    // Without a terminal, tmux gets as far as opening one only if the session is found.
    let meta = server.launch(&["/bin/cat"]);
    let attach = |id: Uuid| {
        let argv = server.tmux.attach_argv(id);
        let mut command = Command::new(&argv[0]);
        command
            .args(&argv[1..])
            .env_remove("TMUX")
            .stdin(Stdio::null());
        String::from_utf8(command.output().unwrap().stderr).unwrap()
    };
    assert!(attach(meta.terminal_id).contains("open terminal failed"));
    assert!(attach(id).contains("can't find session"));
}

#[test]
fn parses_versions() {
    for version in [
        "tmux 3.2",
        "tmux 3.6a",
        "tmux next-3.7",
        "tmux 3.10\n",
        "tmux 4.0",
    ] {
        assert!(is_supported(version), "{version}");
    }
    for version in ["tmux 3.1c", "tmux 2.9", "tmux", "", "tmux x.y"] {
        assert!(!is_supported(version), "{version}");
    }
}

#[test]
fn decodes_only_valid_hex() {
    assert_eq!(
        from_hex(&to_hex(b"\x00\x7f\xff{;")).unwrap(),
        b"\x00\x7f\xff{;"
    );
    for text in ["0", "0g", "+1", "é"] {
        assert_eq!(from_hex(text), None, "{text}");
    }
}
