use std::path::Path;
use std::sync::OnceLock;

use regex::Regex;

use crate::model::AgentEvent;

const MAX_TARGET_LEN: usize = 120;
const MAX_DESCRIPTION_LEN: usize = 180;
const MAX_DETAIL_LEN: usize = 320;
const MAX_ERROR_LEN: usize = 400;
/// Share of a long error message taken from its start; the rest comes from its end.
const ERROR_HEAD_LEN: usize = 140;
/// Parts of a very long error message that are looked at, in bytes. The last one is large enough
/// that a private key cut by it ends long before the text that is kept.
const ERROR_HEAD_WINDOW: usize = 4 * 1024;
const ERROR_TAIL_WINDOW: usize = 32 * 1024;

fn terminal_escape_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"\x1b\[[0-9;?]*[A-Za-z]").expect("valid static terminal escape regex")
    })
}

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
            r#"(?i)((?:--?(?:token|password|passwd|secret|api[-_]?key|auth[-_]?token|access[-_]?token)\s+))(?:"(?:\\.|[^"\\])*"?|'[^']*'?|[^\s'"]+)"#,
        )
        .expect("valid static cli flag secret regex")
    })
}

/// Matches `-u`, `--user` and longer flags such as `--proxy-user`, but only with a value that
/// contains a `:`. The flag may follow any character, such as the quote in `OPTS="-u name:pass"`.
fn cli_user_credentials_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(
            r#"(?xi)
            ( (?: -user | -u ) (?: \s+ | = ) )
            (?:
                # The colon is inside quotes: "name:pass" (closing quote optional).
                (?: "(?:\\.|[^"\\:])*:(?:\\.|[^"\\])*"? | '[^':]*:[^']*'? ) [^\s'"]*
                # name:pass, "name":pass, name:"pass" and name:
                | (?: (?: "(?:\\.|[^"\\:])*" | '[^':]*' ) [^\s'":]* | [^\s'":]+ )
                  : (?: "(?:\\.|[^"\\])*"? | '[^']*'? )? [^\s'"]*
                # :pass
                | : (?: "(?:\\.|[^"\\])*"? | '[^']*'? | [^\s'"] ) [^\s'"]*
            )"#,
        )
        .expect("valid static cli user credentials regex")
    })
}

/// Passwords after `-p` of the MySQL tools and of `sshpass`. Elsewhere `-p` is often a port or a
/// folder, so the program must come first in the same command.
fn cli_password_patterns() -> &'static [Regex] {
    static PATTERNS: OnceLock<Vec<Regex>> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        let quoted = r#""(?:\\.|[^"\\])*"?|'[^']*'?"#;
        let value = format!(r#"(?:{quoted}|\\.|[^\s'"\\;|&<>()])+"#);
        [
            // `-p` and the password are one word. In `mysql -p name`, the name is a database.
            format!(r#"(\b(?:mysql|mariadb)[a-z_-]*\s(?:(?:{quoted}|[^|;&'"])*?\s)?-p){value}"#),
            format!(r"(\bsshpass(?:\s+-(?:[ehVv]+|[fdP]\s*{value}))*\s+-[ehVv]*p\s*){value}"),
        ]
        .into_iter()
        .map(|p| Regex::new(&p).expect("valid static cli password regex"))
        .collect()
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
            r"\bgithub_pat_[a-zA-Z0-9_]{20,}\b",
            // GitLab tokens: personal, project, deploy, runner, CI job and others.
            r"\bgl[a-z]{2,8}-[a-zA-Z0-9_\-.]{12,}",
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
    sanitized = cli_user_credentials_pattern()
        .replace_all(&sanitized, "$1[REDACTED]")
        .into_owned();
    for pattern in cli_password_patterns() {
        sanitized = pattern.replace_all(&sanitized, "$1[REDACTED]").into_owned();
    }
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

/// The path as `redact_text` shows it, or `None` if it does more than shorten the home folder.
/// Then other paths can look the same.
pub fn exact_path_text(path: &Path) -> Option<String> {
    let path = path.to_str()?;
    let whole = match home_dir_prefix() {
        Some(home) => path.replace(&home, "~"),
        None => path.to_string(),
    };
    (redact_text(path) == whole).then_some(whole)
}

fn redact_non_empty(input: &str, max_len: usize) -> Option<String> {
    let cleaned = redact_text_with_limit(input, max_len);
    (!cleaned.is_empty()).then_some(cleaned)
}

/// Reduces an error message to one short line. Command errors often explain themselves at the end,
/// so a long message keeps its start and its end. Secrets are scrubbed before anything is cut.
fn redact_error(input: &str) -> Option<String> {
    let plain = terminal_escape_pattern().replace_all(&error_window(input), "").into_owned();
    let one_line = plain
        .split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let cleaned = redact_non_empty(&one_line, usize::MAX)?;

    let length = cleaned.chars().count();
    if length <= MAX_ERROR_LEN {
        return Some(cleaned);
    }
    let separator = " … ";
    let tail_len = MAX_ERROR_LEN - ERROR_HEAD_LEN - separator.chars().count();
    let head: String = cleaned.chars().take(ERROR_HEAD_LEN).collect();
    let tail: String = cleaned.chars().skip(length - tail_len).collect();
    Some(format!("{}{separator}{}", head.trim_end(), tail.trim_start()))
}

/// Drops the middle of very long text, so that the hook stays fast.
fn error_window(input: &str) -> String {
    if input.len() <= ERROR_HEAD_WINDOW + ERROR_TAIL_WINDOW {
        return input.to_string();
    }
    let boundary = |from: usize| (from..=input.len()).find(|i| input.is_char_boundary(*i));
    let head = boundary(ERROR_HEAD_WINDOW).unwrap_or(0);
    let tail = boundary(input.len() - ERROR_TAIL_WINDOW).unwrap_or(input.len());
    format!("{} {}", &input[..head], &input[tail..])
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
    next.payload.error_message = next.payload.error_message.as_deref().and_then(redact_error);
    next.payload.workspace_path = next.payload.workspace_path.as_deref().map(redact_text);
    next.payload.session_folder = next.payload.session_folder.as_deref().map(redact_text);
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

    #[test]
    fn restricts_user_flag_redaction_to_colon_credentials() {
        for benign in [
            "sort -u input.txt",
            "ps -u jason aux",
            "git push -u origin main",
            "systemctl --user status deskloft",
            r#"cmd -u "benign" foo:bar"#,
            "cmd -u 'benign' foo:bar",
            "cmd -u : foo",
            r#"OPTS="-u jason" run foo:bar"#,
        ] {
            assert_eq!(redact_text(benign), benign, "{benign}");
        }

        for (raw, expected) in [
            ("curl -u admin:hunter2 https://x/api", "curl -u [REDACTED] https://x/api"),
            ("curl --user admin:hunter2 https://x/api", "curl --user [REDACTED] https://x/api"),
            ("curl --user=admin:hunter2 https://x/api", "curl --user=[REDACTED] https://x/api"),
            (r#"curl -u "admin:p w" https://x/api"#, "curl -u [REDACTED] https://x/api"),
            ("curl -u 'admin:p w' https://x/api", "curl -u [REDACTED] https://x/api"),
            ("curl -u :hunter2 https://x/api", "curl -u [REDACTED] https://x/api"),
            ("curl -u token: https://x/api", "curl -u [REDACTED] https://x/api"),
            ("curl --proxy-user admin:hunter2 https://x", "curl --proxy-user [REDACTED] https://x"),
            (r#"CURL_OPTS="-u admin:hunter2" ./run.sh"#, r#"CURL_OPTS="-u [REDACTED]" ./run.sh"#),
            ("OPTS='--user admin:hunter2' ./run.sh", "OPTS='--user [REDACTED]' ./run.sh"),
            ("`curl -u admin:hunter2`", "`curl -u [REDACTED]"),
            ("`-u admin:hunter2`", "`-u [REDACTED]"),
            (r#"curl -u "$U":hunter2 https://x"#, "curl -u [REDACTED] https://x"),
            (r#"curl -u "$U":"p w" https://x"#, "curl -u [REDACTED] https://x"),
            (r#"curl -u admin:"p w" https://x"#, "curl -u [REDACTED] https://x"),
            ("curl -u admin:'p w' https://x", "curl -u [REDACTED] https://x"),
            (r#"curl -u "admin:"hunter2 https://x"#, "curl -u [REDACTED] https://x"),
            (r#"curl -u "admin:p w"#, "curl -u [REDACTED]"),
            (
                "sort -u input.txt && curl -u admin:hunter2 https://x/api",
                "sort -u input.txt && curl -u [REDACTED] https://x/api",
            ),
        ] {
            assert_eq!(redact_text(raw), expected, "{raw}");
        }
    }

    #[test]
    fn redacts_passwords_after_p_of_mysql_and_sshpass() {
        for (raw, expected) in [
            ("mysql -phunter2 db", "mysql -p[REDACTED] db"),
            ("mysql -u root -phunter2 db", "mysql -u root -p[REDACTED] db"),
            ("/usr/bin/mysqldump -h x -p'p w' db", "/usr/bin/mysqldump -h x -p[REDACTED] db"),
            (r#"mysql -p"p w"tail db"#, "mysql -p[REDACTED] db"),
            (r"mysql -pp\ w db", "mysql -p[REDACTED] db"),
            (r#"mysql -e "a; b" -phunter2"#, r#"mysql -e "a; b" -p[REDACTED]"#),
            ("docker exec db mariadb-dump -phunter2", "docker exec db mariadb-dump -p[REDACTED]"),
            ("sshpass -p hunter2 ssh -p 22 host", "sshpass -p [REDACTED] ssh -p 22 host"),
            ("sshpass -phunter2 ssh host", "sshpass -p[REDACTED] ssh host"),
            ("sshpass -v -P word: -p 'p w' ssh host", "sshpass -v -P word: -p [REDACTED] ssh host"),
            ("sshpass -vp hunter2 ssh host", "sshpass -vp [REDACTED] ssh host"),
        ] {
            assert_eq!(redact_text(raw), expected, "{raw}");
            assert_eq!(redact_text(expected), expected, "a second pass changes nothing");
        }
        for benign in [
            "mysql -p db",
            "mysql -P3306 -h x",
            "mysql --protocol=tcp --port 3306",
            "mysql -p; mkdir -p /tmp/x",
            "mysql -h x | tee -pfoo",
            "sshpass -e ssh -p 22 host",
            "sshpass -f file ssh -p 22 host",
            "mkdir -p a/b && ssh -p22 host",
        ] {
            assert_eq!(redact_text(benign), benign, "{benign}");
        }
    }

    #[test]
    fn redacts_gitlab_and_fine_grained_github_tokens() {
        let body = "a1B2_c3D4-e5F6g7H8i9";
        for prefix in ["glpat-", "gldt-", "glrt-", "glptt-", "glcbt-"] {
            assert_eq!(redact_text(&format!("push {prefix}{body} now")), "push [REDACTED] now");
        }
        let github = format!("github_pat_{}", "a1B2_".repeat(8));
        assert_eq!(redact_text(&format!("use {github}")), "use [REDACTED]");
        assert_eq!(redact_text("cat glob-patterns.md glossary.md"), "cat glob-patterns.md glossary.md");
    }

    fn redacted_error(raw: &str) -> Option<String> {
        let event: AgentEvent = serde_json::from_value(serde_json::json!({
            "eventId": "e", "sessionId": "s", "hostId": "h", "agentKind": "custom",
            "timestamp": "2026-01-01T00:00:00Z", "type": "error",
            "payload": { "errorMessage": raw },
        }))
        .unwrap();
        let once = redact_event(&event);
        // Hook events are redacted by the hook and again by the hub.
        assert_eq!(redact_event(&once).payload.error_message, once.payload.error_message);
        once.payload.error_message
    }

    #[test]
    fn error_messages_are_flattened_and_scrubbed() {
        let raw = "\u{1b}[31merror\u{1b}[0m: no access\n    TOKEN=hunter2\r\n  at main\u{7}\n";
        assert_eq!(
            redacted_error(raw).as_deref(),
            Some("error: no access [REDACTED] at main")
        );
        assert_eq!(redacted_error(" \n "), None);
    }

    #[test]
    fn long_error_messages_keep_the_start_and_the_end() {
        let raw = format!("first line\n{}\nlast line", "x ".repeat(100_000));
        let cleaned = redacted_error(&raw).unwrap();
        assert!(cleaned.starts_with("first line"), "{cleaned}");
        assert!(cleaned.ends_with("last line"), "{cleaned}");
        let length = cleaned.chars().count();
        assert!((MAX_ERROR_LEN - 2..=MAX_ERROR_LEN).contains(&length), "{length}");
    }

    #[test]
    fn error_messages_are_scrubbed_before_they_are_cut() {
        for padding in 0..MAX_ERROR_LEN {
            for raw in [
                format!("PASSWORD=hunter2hunter2hunter2 {}", "y".repeat(padding)),
                format!("{} PASSWORD=hunter2hunter2hunter2 {}", "x".repeat(padding), "y".repeat(600)),
                format!("{} PASSWORD=hunter2hunter2hunter2 {}", "x".repeat(600), "y".repeat(padding)),
            ] {
                assert!(!redacted_error(&raw).unwrap().contains("hunter"), "{padding}");
            }
        }
        let key = format!(
            "{} -----BEGIN PRIVATE KEY-----\n{}\n-----END PRIVATE KEY----- end",
            "x".repeat(600),
            "SECRETKEY\n".repeat(300)
        );
        assert!(!redacted_error(&key).unwrap().contains("SECRETKEY"));
    }
}
