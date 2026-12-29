//! Reads conversation metadata from Antigravity's summary database, read-only.

use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, Row};

const BUSY_TIMEOUT: Duration = Duration::from_millis(100);

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Summary {
    pub parent_id: Option<String>,
    pub agent_name: Option<String>,
    pub workspace: Option<String>,
    pub running: bool,
}

/// Returns recent conversations by id.
pub fn load_summaries(database: &Path) -> Result<HashMap<String, Summary>, rusqlite::Error> {
    let db = Connection::open_with_flags(database, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(BUSY_TIMEOUT)?;
    let mut statement = db.prepare(
        "select conversation_id, parent_conversation_id, agent_name, workspace_uris, not_fully_idle
         from conversation_summaries order by last_modified_time desc limit 100",
    )?;
    let rows = statement.query_map([], read_row)?;
    rows.collect()
}

fn read_row(row: &Row) -> rusqlite::Result<(String, Summary)> {
    let text = |index| -> rusqlite::Result<Option<String>> {
        Ok(row.get::<_, Option<String>>(index)?.filter(|value| !value.is_empty()))
    };
    let summary = Summary {
        parent_id: text(1)?,
        agent_name: text(2)?,
        workspace: text(3)?.as_deref().and_then(first_workspace),
        running: row.get::<_, Option<i64>>(4)?.unwrap_or(0) != 0,
    };
    Ok((row.get(0)?, summary))
}

fn first_workspace(uris: &str) -> Option<String> {
    let uris: Vec<String> = serde_json::from_str(uris).ok()?;
    percent_decode(uris.first()?.strip_prefix("file://")?)
}

fn percent_decode(text: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(text.len());
    let mut rest = text.as_bytes();
    while let Some((&byte, tail)) = rest.split_first() {
        if byte == b'%' {
            let digits = std::str::from_utf8(tail.get(..2)?).ok()?;
            bytes.push(u8::from_str_radix(digits, 16).ok()?);
            rest = &tail[2..];
        } else {
            bytes.push(byte);
            rest = tail;
        }
    }
    String::from_utf8(bytes).ok()
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn create_database(path: &Path, rows: &str) {
        let db = rusqlite::Connection::open(path).unwrap();
        db.execute_batch(&format!(
            "create table conversation_summaries (conversation_id text, workspace_uris text,
             agent_name text, parent_conversation_id text, not_fully_idle numeric,
             last_modified_time datetime);
             insert into conversation_summaries values {rows};"
        ))
        .unwrap();
    }

    #[test]
    fn loads_parent_workspace_and_running_flag() {
        let path = std::env::temp_dir().join(format!("deskloft-{}.db", uuid::Uuid::new_v4()));
        create_database(
            &path,
            "('p', '[\"file:///w/my%20app\"]', '', '', 1, '2026'), ('c', '', 'browser', 'p', 0, '2026')",
        );
        let summaries = load_summaries(&path).unwrap();
        assert_eq!(
            summaries["p"],
            Summary { workspace: Some("/w/my app".into()), running: true, ..Default::default() }
        );
        assert_eq!(
            summaries["c"],
            Summary {
                parent_id: Some("p".into()),
                agent_name: Some("browser".into()),
                ..Default::default()
            }
        );
        std::fs::remove_file(&path).unwrap();
        assert!(load_summaries(&path).is_err());
        assert!(!path.exists());
    }
}
