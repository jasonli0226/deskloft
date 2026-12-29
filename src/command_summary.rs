//! Reduces shell commands to safe program + subcommand summaries across chained segments.
//! Arguments are never returned: they may hold secrets that pattern redaction misses.

/// Tools whose first non-flag word is a subcommand rather than user data.
const TOOLS_WITH_SUBCOMMANDS: &[&str] = &[
    "bun", "cargo", "docker", "gh", "git", "go", "kubectl", "npm", "pnpm", "uv", "yarn",
];
/// Setup commands skipped in favor of the command that follows them.
const SETUP_COMMANDS: &[&str] = &["cd", "export", "set", "source"];
/// Maximum number of chained command segments kept in a single summary.
const MAX_CHAINED_SEGMENTS: usize = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SegmentKind {
    Chain,
    Pipe,
}

#[derive(Debug)]
struct Segment {
    kind: SegmentKind,
    words: Vec<String>,
}

/// Returns `None` when the command cannot be summarized without risking a leak.
pub fn summarize_command(command: &str) -> Option<String> {
    let mut fallback = None;
    let mut summaries: Vec<String> = Vec::new();
    let mut extra_segments = false;

    for segment in split_segments(command)? {
        // Right-hand sides of pipes (e.g. `| tail`, `| head`) are output filters, not new commands.
        if segment.kind == SegmentKind::Pipe {
            continue;
        }
        let words: Vec<&str> = segment
            .words
            .iter()
            .map(String::as_str)
            .skip_while(|w| is_assignment(w))
            .collect();
        let Some(&first) = words.first() else { continue };
        if first.starts_with('#') {
            continue;
        }
        let program = first.rsplit('/').next().filter(|p| is_plain_word(p))?;
        if SETUP_COMMANDS.contains(&program) {
            fallback.get_or_insert_with(|| program.to_string());
            continue;
        }
        let subcommand = find_subcommand(program, &words[1..]);
        let item = match subcommand {
            Some(sub) => format!("{program} {sub}"),
            None => program.to_string(),
        };
        if summaries.len() < MAX_CHAINED_SEGMENTS {
            summaries.push(item);
        } else {
            extra_segments = true;
        }
    }

    if summaries.is_empty() {
        fallback
    } else if extra_segments {
        Some(format!("{} && …", summaries.join(" && ")))
    } else {
        Some(summaries.join(" && "))
    }
}

/// Finds a tool's subcommand while skipping known leading global flags (e.g. `git -C <dir> push`).
fn find_subcommand<'a>(program: &str, rest: &[&'a str]) -> Option<&'a str> {
    if !TOOLS_WITH_SUBCOMMANDS.contains(&program) {
        return None;
    }

    let mut idx = 0;
    while idx < rest.len() {
        let word = rest[idx];
        if program == "cargo" && word.starts_with('+') && word.len() > 1 {
            idx += 1;
            continue;
        }
        if let Some(skip) = leading_flag_span(program, word) {
            idx += skip;
            continue;
        }
        return is_subcommand(word).then_some(word);
    }
    None
}

/// Returns how many argv tokens a known leading global flag consumes (`1` or `2`), or `None`.
fn leading_flag_span(program: &str, word: &str) -> Option<usize> {
    let (value_flags, bool_flags): (&[&str], &[&str]) = match program {
        "git" => (
            &["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env"],
            &["-p", "--paginate", "-P", "--no-pager", "--bare", "--no-replace-objects", "--no-optional-locks"],
        ),
        "pnpm" | "npm" | "yarn" | "bun" => (
            &["-C", "--dir", "--prefix", "--cwd", "--filter", "-F"],
            &["-s", "--silent", "-w"],
        ),
        "cargo" => (
            &["-C", "--manifest-path", "--config", "-Z"],
            &["-q", "--quiet", "-v", "--verbose", "--offline", "--frozen", "--locked"],
        ),
        "kubectl" => (
            &["-n", "--namespace", "--context", "--kubeconfig", "--cluster"],
            &[],
        ),
        "docker" => (
            &["-H", "--host", "--context", "--config"],
            &[],
        ),
        _ => return None,
    };

    if value_flags.contains(&word) {
        return Some(2);
    }
    if bool_flags.contains(&word) {
        return Some(1);
    }
    // Equals-attached value flags (e.g. `--git-dir=/tmp/repo`, `--dir=web`).
    if let Some((flag, _)) = word.split_once('=') {
        if value_flags.contains(&flag) {
            return Some(1);
        }
    }
    None
}

fn is_assignment(word: &str) -> bool {
    word.split_once('=').is_some_and(|(name, _)| {
        !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    })
}

fn is_plain_word(word: &str) -> bool {
    !word.is_empty() && word.chars().all(|c| c.is_ascii_alphanumeric() || "._+-".contains(c))
}

fn is_subcommand(word: &str) -> bool {
    word.starts_with(|c: char| c.is_ascii_lowercase())
        && word.chars().all(|c| c.is_ascii_lowercase() || c == '-')
}

/// Splits into words per command segment, honoring quotes and escapes. Returns `None` for
/// unbalanced quotes, or for a substitution inside a variable assignment.
fn split_segments(command: &str) -> Option<Vec<Segment>> {
    let mut segments = vec![Segment { kind: SegmentKind::Chain, words: Vec::new() }];
    let mut word = String::new();
    let mut quote = None;
    let mut chars = command.chars().peekable();

    while let Some(c) = chars.next() {
        let substitution = c == '`' || (c == '$' && chars.peek() == Some(&'('));
        if substitution && quote != Some('\'') && is_assignment(&word) {
            return None;
        }
        match (quote, c) {
            (Some(q), _) if c == q => quote = None,
            (Some('"') | None, '\\') => word.extend(chars.next()),
            (Some(_), _) => word.push(c),
            (None, '"' | '\'') => quote = Some(c),
            (None, '|') => {
                push_word(&mut segments, &mut word);
                let kind = if chars.peek() == Some(&'|') {
                    chars.next();
                    SegmentKind::Chain
                } else {
                    SegmentKind::Pipe
                };
                segments.push(Segment { kind, words: Vec::new() });
            }
            (None, '&') => {
                push_word(&mut segments, &mut word);
                if chars.peek() == Some(&'&') {
                    chars.next();
                }
                segments.push(Segment { kind: SegmentKind::Chain, words: Vec::new() });
            }
            (None, ';' | '\n') => {
                push_word(&mut segments, &mut word);
                segments.push(Segment { kind: SegmentKind::Chain, words: Vec::new() });
            }
            (None, _) if c.is_whitespace() => push_word(&mut segments, &mut word),
            (None, _) => word.push(c),
        }
    }
    push_word(&mut segments, &mut word);
    quote.is_none().then_some(segments)
}

fn push_word(segments: &mut [Segment], word: &mut String) {
    if !word.is_empty() {
        if let Some(segment) = segments.last_mut() {
            segment.words.push(std::mem::take(word));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_only_program_and_known_subcommand() {
        for (command, expected) in [
            ("cargo test --all", "cargo test"),
            ("cargo +nightly --offline clippy", "cargo clippy"),
            ("git push origin main", "git push"),
            ("/usr/bin/git status", "git status"),
            ("git -C /tmp/x push", "git push"),
            ("git --no-pager -C /tmp/x --git-dir=/tmp/g status", "git status"),
            ("pnpm --dir web test", "pnpm test"),
            ("kubectl -n prod get pods", "kubectl get"),
            ("echo hunter2", "echo"),
            ("mysql -phunter2 db", "mysql"),
            ("cd web && pnpm build | tail", "pnpm build"),
            ("cd web && pnpm test && pnpm build", "pnpm test && pnpm build"),
            ("git -C /repo status && cargo test --offline", "git status && cargo test"),
            ("cargo fmt && cargo clippy && cargo test && cargo build", "cargo fmt && cargo clippy && cargo test && …"),
            ("export TOKEN=hunter2; npm run dev", "npm run"),
            ("# note about hunter2\nls -la", "ls"),
            ("cd /tmp", "cd"),
        ] {
            assert_eq!(summarize_command(command).as_deref(), Some(expected), "{command}");
        }
    }

    #[test]
    fn skips_env_prefixes_without_leaking_values() {
        for command in [
            "TOKEN=hunter2 cargo run",
            "TOKEN=\"a hunter2 b\" cargo run",
            "TOKEN='a && hunter2' cargo run",
            "TOKEN=a\\ hunter2 cargo run",
        ] {
            assert_eq!(summarize_command(command).as_deref(), Some("cargo run"), "{command}");
        }
    }

    #[test]
    fn returns_none_when_unsure() {
        for command in [
            "",
            "TOKEN=$(cat hunter2 x) run",
            "TOKEN=`cat hunter2` run",
            "TOKEN=\"hunter2 run",
            "$HUNTER2 run",
        ] {
            assert_eq!(summarize_command(command), None, "{command}");
        }
    }
}
