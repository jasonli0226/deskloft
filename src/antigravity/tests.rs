use super::*;
use crate::model::{ActivityState, EventKind};
use chrono::Duration;
use std::fs::{self, OpenOptions};
use std::io::Write;

struct Fixture {
    root: PathBuf,
    repo: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        Self::of_program("antigravity-cli")
    }

    /// `name` is the data folder of the app, the CLI or the IDE.
    fn of_program(name: &str) -> Self {
        let base = std::env::temp_dir().join(format!("deskloft-{}", uuid::Uuid::new_v4()));
        let fixture = Self { root: base.join(name), repo: base.join("repo") };
        fs::create_dir_all(fixture.root.join("brain")).unwrap();
        fs::create_dir_all(fixture.repo.join(".git")).unwrap();
        fs::write(fixture.repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        fixture
    }

    fn write(&self, id: &str, kind: &str, extra: &str) {
        let dir = self.root.join("brain").join(id).join(".system_generated/logs");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("transcript.jsonl");
        let mut file = OpenOptions::new().create(true).append(true).open(path).unwrap();
        writeln!(
            file,
            r#"{{"type":"{kind}","status":"DONE","created_at":"2026-01-01T00:00:00Z"{extra}}}"#
        )
        .unwrap();
    }

    fn summaries(&self, rows: &str) {
        let database = self.root.join("conversation_summaries.db");
        let _ = fs::remove_file(&database);
        index::tests::create_database(&database, rows);
    }

    fn watcher(&self) -> Watcher {
        Watcher::new(self.root.clone(), "h1".into())
    }

    fn read_call(&self) -> String {
        let path = self.repo.join("src/a.rs").display().to_string();
        format!(r#","tool_calls":[{{"name":"read_file","args":{{"Path":"{path}"}}}}]"#)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(self.root.parent().unwrap());
    }
}

#[test]
fn reports_backfill_with_old_times_and_live_steps_with_current_time() {
    let fixture = Fixture::new();
    fixture.write("c1", "PLANNER_RESPONSE", &fixture.read_call());
    let mut watcher = Watcher::new(fixture.root.clone(), "h1".into());
    let now = Utc::now();

    let first = watcher.poll(now);
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].session_id, "c1");
    assert_eq!(first[0].host_id, "h1");
    assert!(first[0].timestamp < now);
    assert_eq!(first[0].payload.target.as_deref(), Some("src/a.rs"));
    assert_eq!(first[0].payload.git_branch.as_deref(), Some("main"));
    assert!(first[0].payload.workspace_path.as_deref().unwrap().ends_with("/repo"));

    assert!(watcher.poll(now).is_empty());
    fixture.write("c1", "GENERIC", "");
    let live = watcher.poll(now);
    assert_eq!(live[0].kind, EventKind::ToolEnd);
    assert_eq!(live[0].timestamp, now);
    assert!(live[0].payload.workspace_path.is_some());
}

#[test]
fn reports_the_start_time() {
    let started = |fixture: &Fixture| {
        let mut watcher = Watcher::new(fixture.root.clone(), "h1".into());
        let mut events = watcher.poll(Utc::now());
        fixture.write("c1", "USER_INPUT", "");
        events.extend(watcher.poll(Utc::now()));
        assert!(events.len() >= 2);
        let first = events[0].payload.session_started_at;
        assert!(events.iter().all(|e| e.payload.session_started_at == first));
        first
    };
    let fixture = Fixture::new();
    // The first step sends no event, but it is the start.
    fixture.write("c1", "CONVERSATION_HISTORY", "");
    let path = fixture.root.join("brain/c1").join(TRANSCRIPT);
    let earlier = fs::read_to_string(&path).unwrap().replace("2026-01-01", "2025-12-31");
    fs::write(&path, earlier).unwrap();
    fixture.write("c1", "USER_INPUT", "");
    assert_eq!(started(&fixture), Some("2025-12-31T00:00:00Z".parse().unwrap()));

    // A first line that cannot be read hides the start.
    let fixture = Fixture::new();
    fixture.write("c1", "USER_INPUT", "");
    let broken = format!("oops\n{}", fs::read_to_string(fixture.root.join("brain/c1").join(TRANSCRIPT)).unwrap());
    fs::write(fixture.root.join("brain/c1").join(TRANSCRIPT), broken).unwrap();
    assert_eq!(started(&fixture), None);

    // So does a transcript that is too long to be read from its beginning.
    let fixture = Fixture::new();
    let padding = format!(r#","padding":"{}""#, "x".repeat(BACKFILL_BYTES as usize));
    fixture.write("c1", "USER_INPUT", &padding);
    fixture.write("c1", "USER_INPUT", "");
    assert_eq!(started(&fixture), None);
}

#[test]
fn skips_conversations_that_are_not_recent() {
    let fixture = Fixture::new();
    fixture.write("c1", "USER_INPUT", "");
    let mut watcher = Watcher::new(fixture.root.clone(), "h1".into());
    assert!(watcher.poll(Utc::now() + Duration::hours(1)).is_empty());
}

#[test]
fn links_subagents_to_their_parent() {
    let fixture = Fixture::new();
    index::tests::create_database(
        &fixture.root.join("conversation_summaries.db"),
        "('c1', '', 'browser', 'p1', 0, '2026')",
    );
    fixture.write("c1", "USER_INPUT", "");
    let events = Watcher::new(fixture.root.clone(), "h1".into()).poll(Utc::now());
    assert_eq!(events[0].payload.parent_session_id.as_deref(), Some("p1"));
    assert_eq!(events[0].payload.display_name.as_deref(), Some("browser"));
}

#[test]
fn sends_heartbeats_during_long_steps_only_while_running() {
    for (running, expected) in [(1, 1), (0, 0)] {
        let fixture = Fixture::new();
        index::tests::create_database(
            &fixture.root.join("conversation_summaries.db"),
            &format!("('c1', '', '', '', {running}, '2026')"),
        );
        fixture.write("c1", "USER_INPUT", "");
        let mut watcher = Watcher::new(fixture.root.clone(), "h1".into());
        let now = Utc::now();
        watcher.poll(now);
        assert!(watcher.poll(now + Duration::seconds(5)).is_empty());
        let beats = watcher.poll(now + Duration::seconds(20));
        assert_eq!(beats.len(), expected);
        if let Some(beat) = beats.first() {
            assert_eq!(beat.kind, EventKind::StateChange);
            assert_eq!(beat.payload.state, None::<ActivityState>);
        }
        // The running flag can be stale after a crash, so heartbeats stop eventually.
        assert!(watcher.poll(now + Duration::hours(1)).is_empty());
    }
}

#[test]
fn only_conversations_of_the_cli_report_a_start() {
    for (program, expected) in
        [("antigravity-cli", true), ("antigravity", false), ("antigravity-ide", false)]
    {
        let fixture = Fixture::of_program(program);
        fixture.write("c1", "USER_INPUT", "");
        let events = fixture.watcher().poll(Utc::now());
        assert_eq!(events[0].payload.session_started_at.is_some(), expected, "{program}");
    }
}

#[test]
fn the_session_folder_comes_from_the_summary_not_from_touched_files() {
    let fixture = Fixture::new();
    fixture.write("c1", "PLANNER_RESPONSE", &fixture.read_call());
    let without_row = fixture.watcher().poll(Utc::now());
    assert!(without_row[0].payload.workspace_path.as_deref().unwrap().ends_with("/repo"));
    assert_eq!(without_row[0].payload.session_folder, None);

    fixture.summaries(r#"('c1', '["file:///launch"]', '', '', 0, '2026')"#);
    let payload = &fixture.watcher().poll(Utc::now())[0].payload;
    assert!(payload.workspace_path.as_deref().unwrap().ends_with("/repo"));
    assert_eq!(payload.session_folder.as_deref(), Some("/launch"));
}

#[test]
fn a_late_summary_is_reported_once_even_if_the_agent_is_quiet() {
    let fixture = Fixture::new();
    fixture.write("c1", "USER_INPUT", "");
    let mut watcher = fixture.watcher();
    let now = Utc::now();
    assert_eq!(watcher.poll(now)[0].payload.parent_session_id, None);
    fixture.summaries(r#"('c1', '["file:///launch"]', '', 'p1', 0, '2026')"#);
    assert!(watcher.poll(now + Duration::seconds(5)).is_empty());

    let events = watcher.poll(now + Duration::seconds(11));

    assert_eq!(events.len(), 1);
    assert_eq!((events[0].kind, events[0].payload.state), (EventKind::StateChange, None));
    assert_eq!(events[0].payload.parent_session_id.as_deref(), Some("p1"));
    assert_eq!(events[0].payload.session_folder.as_deref(), Some("/launch"));
    assert_eq!(events[0].payload.logged_at, None);
    assert!(watcher.poll(now + Duration::seconds(22)).is_empty());
}

#[test]
fn an_empty_summary_row_does_not_emit_a_heartbeat_or_hide_a_later_folder() {
    let fixture = Fixture::new();
    fixture.write("c1", "USER_INPUT", "");
    let mut watcher = fixture.watcher();
    let now = Utc::now();
    assert_eq!(watcher.poll(now).len(), 1);

    // Summary row exists, but folder and parent are still missing.
    fixture.summaries("('c1', '', '', '', 0, '2026')");
    assert!(watcher.poll(now + Duration::seconds(11)).is_empty());

    // Once the folder arrives, one heartbeat reports it.
    fixture.summaries(r#"('c1', '["file:///launch"]', '', '', 0, '2026')"#);
    let events = watcher.poll(now + Duration::seconds(22));
    assert_eq!(events.len(), 1);
    assert_eq!((events[0].kind, events[0].payload.state), (EventKind::StateChange, None));
    assert_eq!(events[0].payload.session_folder.as_deref(), Some("/launch"));
    assert!(watcher.poll(now + Duration::seconds(33)).is_empty());
}

#[test]
fn live_steps_keep_the_time_of_their_log_line() {
    let fixture = Fixture::new();
    let mut watcher = fixture.watcher();
    for _ in 0..2 {
        fixture.write("c1", "USER_INPUT", "");
        let events = watcher.poll(Utc::now());
        let expected = "2026-01-01T00:00:00Z".parse().unwrap();
        assert_eq!(events[0].payload.logged_at, Some(expected));
    }
}
