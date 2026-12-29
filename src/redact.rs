use std::sync::OnceLock;

use regex::Regex;

use crate::model::AgentEvent;

const MAX_TARGET_LEN: usize = 120;

fn secret_patterns() -> &'static [Regex] {
    static PATTERNS: OnceLock<Vec<Regex>> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        [
            r"(?i)(bearer\s+)[a-z0-9._\-]{8,}",
            r"\bsk-[a-zA-Z0-9_\-]{12,}\b",
            r"\bgh[pousr]_[a-zA-Z0-9]{20,}\b",
            r"\bAKIA[0-9A-Z]{16}\b",
            // Assignments: NAME=value, NAME="value", NAME='value' (closing quote optional).
            r#"(?i)\b[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)[A-Z0-9_]*\s*=\s*(?:"(?:\\.|[^"\\])*"?|'[^']*'?|[^\s'"]+)"#,
            // JSON string fields: "name": "value".
            r#"(?i)"[A-Z0-9_\-]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)[A-Z0-9_\-]*"\s*:\s*"(?:\\.|[^"\\])*"?"#,
            // Private keys, including the body; a missing END marker redacts to the end.
            r"-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----.*?(?:-----END (?:[A-Z ]+ )?PRIVATE KEY-----|$)",
        ]
        .into_iter()
        .map(|p| Regex::new(p).expect("valid static secret regex"))
        .collect()
    })
}

fn home_dir_prefix() -> Option<String> {
    std::env::var("HOME").ok().filter(|h| !h.is_empty())
}

/// Scrubs credentials, home-directory prefixes, and excessive lengths before an event enters state.
pub fn redact_text(input: &str) -> String {
    let mut sanitized = input.replace(['\r', '\n'], " ");

    if let Some(home) = home_dir_prefix() {
        sanitized = sanitized.replace(&home, "~");
    }

    for pattern in secret_patterns() {
        sanitized = pattern.replace_all(&sanitized, "[REDACTED]").into_owned();
    }

    let trimmed = sanitized.trim();
    if trimmed.chars().count() > MAX_TARGET_LEN {
        let truncated: String = trimmed.chars().take(MAX_TARGET_LEN - 1).collect();
        format!("{truncated}…")
    } else {
        trimmed.to_string()
    }
}

/// Returns a new event with all user-facing string fields redacted.
pub fn redact_event(event: &AgentEvent) -> AgentEvent {
    let mut next = event.clone();
    next.payload.display_name = next.payload.display_name.as_deref().map(redact_text);
    next.payload.git_branch = next.payload.git_branch.as_deref().map(redact_text);
    next.payload.target = next.payload.target.as_deref().map(redact_text);
    next.payload.workspace_path = next.payload.workspace_path.as_deref().map(redact_text);
    next.payload.tool_name = next.payload.tool_name.as_deref().map(redact_text);
    next
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrubs_api_keys_and_env_secrets() {
        let raw = "ANTHROPIC_API_KEY=sk-ant-1234567890abcdef curl -H 'Authorization: Bearer supersecrettoken123'";
        let cleaned = redact_text(raw);
        assert!(!cleaned.contains("sk-ant-1234567890abcdef"));
        assert!(!cleaned.contains("supersecrettoken123"));
        assert!(cleaned.contains("[REDACTED]"));
    }

    #[test]
    fn truncates_long_targets_cleanly() {
        let raw = "a".repeat(200);
        let cleaned = redact_text(&raw);
        assert_eq!(cleaned.chars().count(), MAX_TARGET_LEN);
        assert!(cleaned.ends_with('…'));
    }

    #[test]
    fn scrubs_quoted_and_json_secrets() {
        for raw in [
            r#"export TOKEN="hunter2 with spaces" && run"#,
            "DB_PASSWORD='hunter2' run",
            r#"curl -d '{"password": "hunter2"}' run"#,
            r#"SECRET="hunter2"#,
        ] {
            let cleaned = redact_text(raw);
            assert!(!cleaned.contains("hunter2"), "{cleaned}");
            assert!(!cleaned.contains("with spaces"), "{cleaned}");
        }
    }

    #[test]
    fn scrubs_private_key_header_and_body() {
        for label in ["", "RSA ", "OPENSSH "] {
            let raw = format!(
                "a -----BEGIN {label}PRIVATE KEY-----\nMIIabc\n-----END {label}PRIVATE KEY----- b"
            );
            assert_eq!(redact_text(&raw), "a [REDACTED] b");
        }
        assert_eq!(redact_text("-----BEGIN PRIVATE KEY-----\nMIIabc"), "[REDACTED]");
    }

    #[test]
    fn redacts_display_name_and_branch() {
        let event: AgentEvent = serde_json::from_value(serde_json::json!({
            "eventId": "e1",
            "sessionId": "s1",
            "hostId": "h1",
            "agentKind": "custom",
            "timestamp": "2026-01-01T00:00:00Z",
            "type": "session_start",
            "payload": { "displayName": "TOKEN=hunter2", "gitBranch": "TOKEN=hunter2" },
        }))
        .unwrap();
        let payload = redact_event(&event).payload;
        assert_eq!(payload.display_name.as_deref(), Some("[REDACTED]"));
        assert_eq!(payload.git_branch.as_deref(), Some("[REDACTED]"));
    }
}
