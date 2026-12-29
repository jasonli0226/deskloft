use std::sync::OnceLock;

use regex::Regex;

use crate::model::AgentEvent;

const MAX_TARGET_LEN: usize = 120;
const MAX_DESCRIPTION_LEN: usize = 180;
const MAX_DETAIL_LEN: usize = 320;

fn url_userinfo_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"://[^\s/@:]+:[^\s/@]*@").expect("valid static userinfo regex")
    })
}

fn cli_secret_flag_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(
            r#"(?i)((?:--?(?:token|password|passwd|secret|api[-_]?key|auth[-_]?token|access[-_]?token|user)\s+|-u\s+))(?:"(?:\\.|[^"\\])*"?|'[^']*'?|[^\s'"]+)"#,
        )
        .expect("valid static cli flag secret regex")
    })
}

fn header_secret_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(
            r#"(?i)((?:authorization|proxy-authorization|cookie|x-api-key|api-key|x-auth-token)\s*:\s*)(?:[^'"\r\n]+)"#,
        )
        .expect("valid static header secret regex")
    })
}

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
    redact_text_with_limit(input, MAX_TARGET_LEN)
}

/// Scrubs credentials and home-directory prefixes, truncating to `max_len` characters.
pub fn redact_text_with_limit(input: &str, max_len: usize) -> String {
    let mut sanitized = input.replace(['\r', '\n'], " ");

    if let Some(home) = home_dir_prefix() {
        sanitized = sanitized.replace(&home, "~");
    }

    sanitized = url_userinfo_pattern()
        .replace_all(&sanitized, "://[REDACTED]@")
        .into_owned();

    for pattern in secret_patterns() {
        sanitized = pattern.replace_all(&sanitized, "[REDACTED]").into_owned();
    }

    sanitized = cli_secret_flag_pattern()
        .replace_all(&sanitized, "$1[REDACTED]")
        .into_owned();
    sanitized = header_secret_pattern()
        .replace_all(&sanitized, "$1[REDACTED]")
        .into_owned();

    let trimmed = sanitized.trim();
    if trimmed.chars().count() > max_len {
        let truncated: String = trimmed.chars().take(max_len.saturating_sub(1)).collect();
        format!("{truncated}…")
    } else {
        trimmed.to_string()
    }
}

fn redact_non_empty(input: &str, max_len: usize) -> Option<String> {
    let cleaned = redact_text_with_limit(input, max_len);
    (!cleaned.is_empty()).then_some(cleaned)
}

/// Returns a new event with all user-facing string fields redacted.
pub fn redact_event(event: &AgentEvent) -> AgentEvent {
    let mut next = event.clone();
    next.payload.display_name = next.payload.display_name.as_deref().map(redact_text);
    next.payload.git_branch = next.payload.git_branch.as_deref().map(redact_text);
    next.payload.target = next.payload.target.as_deref().map(redact_text);
    next.payload.description = next
        .payload
        .description
        .as_deref()
        .and_then(|s| redact_non_empty(s, MAX_DESCRIPTION_LEN));
    next.payload.detail = next
        .payload
        .detail
        .as_deref()
        .and_then(|s| redact_non_empty(s, MAX_DETAIL_LEN));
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

    #[test]
    fn redacts_url_userinfo_cli_flags_and_event_description_detail() {
        assert_eq!(
            redact_text("git push https://alice:hunter2@github.com/org/repo.git"),
            "git push https://[REDACTED]@github.com/org/repo.git"
        );
        assert_eq!(
            redact_text("deskloft hub --token hunter2 --lan"),
            "deskloft hub --token [REDACTED] --lan"
        );
        assert_eq!(
            redact_text("curl -u admin:hunter2 https://internal.example/api"),
            "curl -u [REDACTED] https://internal.example/api"
        );
        assert_eq!(
            redact_text("curl -H 'X-Api-Key: hunter2' https://internal.example/api"),
            "curl -H 'X-Api-Key: [REDACTED]' https://internal.example/api"
        );
        let cli_flags = redact_text(r#"cli --api-key="sk-secret-123" --password='p w'"#);
        assert!(!cli_flags.contains("sk-secret-123"), "{cli_flags}");
        assert!(!cli_flags.contains("p w"), "{cli_flags}");
        assert!(cli_flags.contains("[REDACTED]"), "{cli_flags}");

        let event: AgentEvent = serde_json::from_value(serde_json::json!({
            "eventId": "e2",
            "sessionId": "s1",
            "hostId": "h1",
            "agentKind": "custom",
            "timestamp": "2026-01-01T00:00:00Z",
            "type": "tool_start",
            "payload": {
                "description": "Push with TOKEN=hunter2",
                "detail": "curl -H 'Authorization: Bearer secretvalue123' https://u:pass@example.com",
            },
        }))
        .unwrap();
        let payload = redact_event(&event).payload;
        assert_eq!(payload.description.as_deref(), Some("Push with [REDACTED]"));
        let detail = payload.detail.unwrap();
        assert!(!detail.contains("secretvalue123"), "{detail}");
        assert!(!detail.contains("pass"), "{detail}");
        assert!(detail.contains("[REDACTED]"), "{detail}");
    }
}
