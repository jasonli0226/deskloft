//! Maps raw agent tool names into canonical DeskLoft activity states.

use crate::model::ActivityState;

/// Checked in order, so a tool named after several actions gets the first match.
/// Entries such as `multiedit` cover names written without a word boundary.
const STATE_KEYWORDS: &[(ActivityState, &[&str])] = &[
    (
        ActivityState::WaitingApproval,
        &["ask", "permission", "confirm", "confirmation", "approve", "approval"],
    ),
    (
        ActivityState::Coding,
        &["edit", "multiedit", "write", "patch", "replace", "diff"],
    ),
    (
        ActivityState::Terminal,
        &[
            "bash", "shell", "command", "exec", "execute", "terminal", "test", "pytest", "vitest",
            "cargo", "npm", "pnpm",
        ],
    ),
    (
        ActivityState::Browsing,
        &["web", "webfetch", "websearch", "browser", "fetch", "http", "playwright"],
    ),
    (
        ActivityState::Reading,
        &["ls", "read", "view", "grep", "ripgrep", "glob", "find", "list", "search"],
    ),
];
/// Actions that only show in a pair of words, because each word alone is too common.
const CREATE_FILE: [&str; 2] = ["create", "file"];

pub fn classify_tool(tool_name: &str) -> ActivityState {
    let words = split_words(tool_name);
    let creates_file = words.windows(2).any(|pair| pair == CREATE_FILE);

    STATE_KEYWORDS
        .iter()
        .find(|(state, keywords)| {
            (creates_file && *state == ActivityState::Coding)
                || words.iter().any(|word| is_keyword(word, keywords))
        })
        .map_or(ActivityState::Thinking, |(state, _)| *state)
}

/// Accepts the plural too, as in `run_tests`.
fn is_keyword(word: &str, keywords: &[&str]) -> bool {
    keywords.contains(&word) || word.strip_suffix('s').is_some_and(|w| keywords.contains(&w))
}

/// Splits snake_case, kebab-case and camelCase names into lowercase words.
fn split_words(name: &str) -> Vec<String> {
    let chars: Vec<char> = name.chars().collect();
    let mut words = vec![String::new()];
    for (i, &c) in chars.iter().enumerate() {
        let after_lowercase = i > 0 && !chars[i - 1].is_ascii_uppercase();
        let before_lowercase = chars.get(i + 1).is_some_and(char::is_ascii_lowercase);
        let starts_word = c.is_ascii_uppercase() && (after_lowercase || before_lowercase);
        if starts_word || !c.is_alphanumeric() {
            words.push(String::new());
        }
        if let Some(word) = words.last_mut().filter(|_| c.is_alphanumeric()) {
            word.push(c.to_ascii_lowercase());
        }
    }
    words.retain(|word| !word.is_empty());
    words
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_common_tools() {
        assert_eq!(classify_tool("edit_file"), ActivityState::Coding);
        assert_eq!(classify_tool("read_file"), ActivityState::Reading);
        assert_eq!(classify_tool("run_command"), ActivityState::Terminal);
        assert_eq!(classify_tool("search_web"), ActivityState::Browsing);
        assert_eq!(classify_tool("ask_question"), ActivityState::WaitingApproval);
    }

    #[test]
    fn task_tools_are_not_approvals() {
        assert_eq!(classify_tool("TaskCreate"), ActivityState::Thinking);
        assert_eq!(classify_tool("ls"), ActivityState::Reading);
        assert_eq!(classify_tool("AskUserQuestion"), ActivityState::WaitingApproval);
    }

    #[test]
    fn classifies_whole_words_only() {
        for name in ["create_thread", "latest_status", "spreadsheet_info", "mask_image", "blacklisted"] {
            assert_eq!(classify_tool(name), ActivityState::Thinking, "{name}");
        }
    }

    #[test]
    fn classifies_camel_case_plural_and_joined_names() {
        for (name, expected) in [
            ("MultiEdit", ActivityState::Coding),
            ("multiedit", ActivityState::Coding),
            ("NotebookEdit", ActivityState::Coding),
            ("apply_patch", ActivityState::Coding),
            ("TodoWrite", ActivityState::Coding),
            ("BashOutput", ActivityState::Terminal),
            ("run_tests", ActivityState::Terminal),
            ("local_shell_call", ActivityState::Terminal),
            ("execute_code", ActivityState::Terminal),
            ("WebFetch", ActivityState::Browsing),
            ("websearch", ActivityState::Browsing),
            ("HTTPRequest", ActivityState::Browsing),
            ("mcp__playwright__browser_click", ActivityState::Browsing),
            ("LS", ActivityState::Reading),
            ("codebase_search", ActivityState::Reading),
            ("request_permissions", ActivityState::WaitingApproval),
        ] {
            assert_eq!(classify_tool(name), expected, "{name}");
        }
    }
}
