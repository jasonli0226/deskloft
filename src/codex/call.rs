//! Tool calls in Codex rollouts, reduced to what is safe to show.

use serde_json::Value;

use crate::command_summary::summarize_command;

const PATCH_FILE_HEADERS: &[&str] = &["*** Update File: ", "*** Add File: ", "*** Delete File: "];
const EXIT_CODE_HEADERS: &[&str] = &["Process exited with code ", "Exit code: "];
/// Everything after this line was printed by the command itself.
const OUTPUT_MARKER: &str = "Output:";
const QUESTION_TOOLS: &[&str] = &["request_user_input", "request_permissions"];
const ESCALATIONS: &[&str] = &["require_escalated", "with_additional_permissions"];

#[derive(Debug, PartialEq)]
pub struct Call {
    pub id: String,
    pub tool: String,
    pub target: Option<String>,
    pub description: Option<String>,
    pub detail: Option<String>,
    /// The call itself is a question to the user.
    pub is_question: bool,
    /// The model asked to run this with more permissions than the sandbox gives.
    pub escalated: bool,
}

impl Call {
    /// Returns `None` for response items that are not tool calls with a later output.
    pub fn parse(item: &Value) -> Option<Self> {
        let field = |name: &str| item.get(name).and_then(Value::as_str);
        let (tool, target, description, detail, escalated) = match field("type")? {
            "function_call" => {
                let tool = field("name")?;
                // Arguments are a string that holds JSON.
                let arguments = field("arguments").and_then(|text| serde_json::from_str(text).ok());
                let arguments: Value = arguments.unwrap_or_default();
                let permissions = arguments.get("sandbox_permissions").and_then(Value::as_str);
                let escalated = permissions.is_some_and(|value| ESCALATIONS.contains(&value));
                let description = safe_description(tool, &arguments);
                let detail = command_detail(tool, &arguments);
                (tool, safe_target(tool, &arguments), description, detail, escalated)
            }
            "custom_tool_call" => {
                let tool = field("name")?;
                let input = field("input").filter(|_| tool == "apply_patch");
                (tool, input.and_then(patched_file), None, None, false)
            }
            "local_shell_call" => {
                let command = item.pointer("/action/command");
                (
                    "local_shell",
                    command.and_then(summarize_argv),
                    None,
                    command.and_then(argv_preview),
                    false,
                )
            }
            _ => return None,
        };
        Some(Self {
            id: field("call_id")?.to_string(),
            tool: tool.to_string(),
            target,
            description,
            detail,
            is_question: QUESTION_TOOLS.contains(&tool),
            escalated,
        })
    }
}

/// Allowlist of displayable arguments; anything unknown yields `None`.
fn safe_target(tool: &str, arguments: &Value) -> Option<String> {
    let arg = |name: &str| arguments.get(name).and_then(Value::as_str);
    match tool {
        "exec_command" => summarize_command(arg("cmd")?),
        "shell_command" => summarize_command(arg("command")?),
        "shell" => summarize_argv(arguments.get("command")?),
        "view_image" => arg("path").map(str::to_string),
        _ => None,
    }
}

fn safe_description(tool: &str, arguments: &Value) -> Option<String> {
    let arg = |name: &str| {
        arguments
            .get(name)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
    };
    match tool {
        "exec_command" | "shell_command" | "shell" => arg("justification").map(str::to_string),
        _ => None,
    }
}

fn command_detail(tool: &str, arguments: &Value) -> Option<String> {
    let arg = |name: &str| {
        arguments
            .get(name)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
    };
    match tool {
        "exec_command" => arg("cmd").map(str::to_string),
        "shell_command" => arg("command").map(str::to_string),
        "shell" => argv_preview(arguments.get("command")?),
        _ => None,
    }
}

fn argv_preview(argv: &Value) -> Option<String> {
    let words: Vec<&str> = argv.as_array()?.iter().filter_map(Value::as_str).collect();
    let preview = match words.as_slice() {
        [_, "-c" | "-lc", script, ..] => script.trim().to_string(),
        words => words.join(" ").trim().to_string(),
    };
    (!preview.is_empty()).then_some(preview)
}

/// Summarizes `["bash", "-lc", "<script>"]` by its script, and other commands directly.
fn summarize_argv(argv: &Value) -> Option<String> {
    let words: Vec<&str> = argv.as_array()?.iter().filter_map(Value::as_str).collect();
    match words.as_slice() {
        [_, "-c" | "-lc", script, ..] => summarize_command(script),
        words => summarize_command(&words.join(" ")),
    }
}

fn patched_file(patch: &str) -> Option<String> {
    let mut paths = patch.lines().filter_map(|line| {
        PATCH_FILE_HEADERS.iter().find_map(|header| line.strip_prefix(header))
    });
    paths.next().map(|path| path.trim().to_string())
}

fn output_text(output: &Value) -> Option<&str> {
    output.as_str().or_else(|| output.pointer("/0/text")?.as_str())
}

/// Splits Codex tool output into its header and body at the `Output:` marker line.
fn split_output(output: &Value) -> Option<(&str, &str)> {
    let text = output_text(output)?;
    let mut offset = 0;
    for line in text.split_inclusive('\n') {
        let bare = line.strip_suffix('\n').unwrap_or(line);
        let bare = bare.strip_suffix('\r').unwrap_or(bare);
        if bare == OUTPUT_MARKER {
            return Some((&text[..offset], &text[offset + line.len()..]));
        }
        offset += line.len();
    }
    None
}

fn exit_code_header(output: &Value) -> Option<&str> {
    // Without the marker there is no header, only text from the tool.
    let (header, _) = split_output(output)?;
    header.lines().find_map(|line| {
        EXIT_CODE_HEADERS
            .iter()
            .find_map(|prefix| line.strip_prefix(prefix))
            .map(str::trim)
    })
}

/// Extracts the numeric exit code from the Codex output header, when present.
pub fn exit_code(output: &Value) -> Option<i64> {
    exit_code_header(output)?.parse::<i64>().ok()
}

/// What the command printed, which explains a failure.
pub fn printed_output(output: &Value) -> Option<String> {
    let (_, printed) = split_output(output)?;
    (!printed.is_empty()).then(|| printed.to_string())
}

/// Whether the header Codex puts above command output reports a non-zero exit code.
pub fn has_failed(output: &Value) -> bool {
    exit_code_header(output).is_some_and(|code| code != "0")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn function(name: &str, arguments: Value) -> Call {
        let item = json!({"type": "function_call", "call_id": "a", "name": name,
                          "arguments": arguments.to_string()});
        Call::parse(&item).unwrap()
    }

    #[test]
    fn only_safe_targets_are_exposed() {
        for (tool, arguments, target) in [
            ("exec_command", json!({"cmd": "cargo test hunter2"}), Some("cargo test")),
            ("shell_command", json!({"command": "git push hunter2"}), Some("git push")),
            ("shell", json!({"command": ["bash", "-lc", "npm run hunter2"]}), Some("npm run")),
            ("shell", json!({"command": ["ls", "hunter2"]}), Some("ls")),
            ("view_image", json!({"path": "/w/a.png"}), Some("/w/a.png")),
            ("write_stdin", json!({"chars": "hunter2"}), None),
            ("spawn_agent", json!({"message": "hunter2"}), None),
            ("my_mcp_tool", json!({"path": "hunter2", "cmd": "hunter2"}), None),
        ] {
            let call = function(tool, arguments);
            assert_eq!(call.tool, tool);
            assert_eq!(call.target.as_deref(), target, "{tool}");
        }
    }

    #[test]
    fn patches_show_only_the_first_file() {
        let patch = "*** Begin Patch\n*** Update File: src/a.rs\n@@\n-hunter2\n+hunter2\n\
                     *** Add File: src/b.rs\n+hunter2\n*** End Patch";
        let parse = |name: &str, input: &str| {
            let item = json!({"type": "custom_tool_call", "call_id": "a", "name": name, "input": input});
            Call::parse(&item).unwrap()
        };
        assert_eq!(parse("apply_patch", patch).target.as_deref(), Some("src/a.rs"));
        assert_eq!(parse("apply_patch", "hunter2").target, None);
        assert_eq!(parse("exec", patch).target, None);
    }

    #[test]
    fn reads_local_shell_calls() {
        let item = json!({"type": "local_shell_call", "call_id": "a", "status": "completed",
                          "action": {"type": "exec", "command": ["bash", "-lc", "cargo test hunter2"]}});
        let call = Call::parse(&item).unwrap();
        assert_eq!((call.tool.as_str(), call.target.as_deref()), ("local_shell", Some("cargo test")));
    }

    #[test]
    fn recognizes_calls_that_ask_the_user() {
        assert!(function("request_user_input", json!({"questions": []})).is_question);
        assert!(!function("exec_command", json!({"cmd": "ls"})).is_question);
        for (permissions, escalated) in [
            ("require_escalated", true),
            ("with_additional_permissions", true),
            ("use_default", false),
        ] {
            let arguments = json!({"cmd": "ls", "sandbox_permissions": permissions});
            assert_eq!(function("exec_command", arguments).escalated, escalated, "{permissions}");
        }
    }

    #[test]
    fn malformed_arguments_have_no_target() {
        let item = json!({"type": "function_call", "call_id": "a", "name": "shell", "arguments": "{hunter2"});
        assert_eq!(Call::parse(&item).unwrap().target, None);
        assert_eq!(Call::parse(&json!({"type": "message", "role": "user"})), None);
    }

    #[test]
    fn failure_is_read_from_the_output_header_only() {
        for (output, failed) in [
            (json!("Chunk ID: a\nWall time: 1.0 seconds\nProcess exited with code 1\nOutput:\nx"), true),
            (json!("Wall time: 1.0 seconds\nProcess exited with code 0\nOutput:\nx"), false),
            (json!("Exit code: 101\nWall time: 1 seconds\nOutput:\nx"), true),
            (json!("Exit code: SIGKILL\nWall time: 1 seconds\nOutput:\nx"), true),
            (json!("Exit code: 0\nOutput:\nExit code: 1"), false),
            (json!("Process running with session ID 5\nOutput:\n"), false),
            (json!([{"type": "input_text", "text": "Exit code: 2\nOutput:\n"}]), true),
            (json!("plain text"), false),
            (json!("a file that says\nExit code: 1\nwithout a header"), false),
            (json!(null), false),
        ] {
            assert_eq!(has_failed(&output), failed, "{output}");
        }
        assert_eq!(
            exit_code(&json!("Exit code: 101\nWall time: 1 seconds\nOutput:\nx")),
            Some(101)
        );
        assert_eq!(
            exit_code(&json!("Process exited with code 0\nOutput:\nx")),
            Some(0)
        );
        assert_eq!(
            exit_code(&json!("Exit code: SIGKILL\nOutput:\nx")),
            None
        );
    }

    #[test]
    fn extracts_printed_output_for_lf_and_crlf() {
        assert_eq!(
            printed_output(&json!("Exit code: 1\nOutput:\nno such file")).as_deref(),
            Some("no such file")
        );
        assert_eq!(
            printed_output(&json!("Exit code: 1\r\nOutput:\r\nno such file\r\n")).as_deref(),
            Some("no such file\r\n")
        );
        assert_eq!(
            printed_output(&json!([{"type": "input_text", "text": "Exit code: 2\r\nOutput:\r\nboom"}]))
                .as_deref(),
            Some("boom")
        );
        assert!(has_failed(&json!("Exit code: 1\r\nOutput:\r\nno such file")));
        assert_eq!(exit_code(&json!("Exit code: 1\r\nOutput:\r\nno such file")), Some(1));
        assert_eq!(printed_output(&json!("Exit code: 1\r\nOutput:\r\n")), None);
        assert_eq!(printed_output(&json!("Exit code: 1\nOutput:")), None);
        assert_eq!(printed_output(&json!("Exit code: 1\nMyOutput:\nignored")), None);
        assert_eq!(printed_output(&json!("plain text")), None);
    }

    #[test]
    fn extracts_justification_and_command_detail() {
        let call = function(
            "exec_command",
            json!({"cmd": "cargo test --offline", "justification": "Run offline test suite"}),
        );
        assert_eq!(call.description.as_deref(), Some("Run offline test suite"));
        assert_eq!(call.detail.as_deref(), Some("cargo test --offline"));
    }
}
