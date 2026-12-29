//! Reduces shell commands to a program name, plus a subcommand for well-known tools.
//! Arguments are never returned: they may hold secrets that pattern redaction misses.

/// Tools whose second word is a subcommand rather than user data.
const TOOLS_WITH_SUBCOMMANDS: &[&str] = &[
    "bun", "cargo", "docker", "gh", "git", "go", "kubectl", "npm", "pnpm", "uv", "yarn",
];
/// Setup commands skipped in favor of the command that follows them.
const SETUP_COMMANDS: &[&str] = &["cd", "export", "set", "source"];

/// Returns `None` when the command cannot be summarized without risking a leak.
pub fn summarize_command(command: &str) -> Option<String> {
    let mut fallback = None;
    for words in split_segments(command)? {
        let mut words = words.iter().map(String::as_str).skip_while(|w| is_assignment(w));
        let Some(first) = words.next() else { continue };
        if first.starts_with('#') {
            continue;
        }
        let program = first.rsplit('/').next().filter(|p| is_plain_word(p))?;
        if SETUP_COMMANDS.contains(&program) {
            fallback.get_or_insert_with(|| program.to_string());
            continue;
        }
        let subcommand = words
            .next()
            .filter(|w| TOOLS_WITH_SUBCOMMANDS.contains(&program) && is_subcommand(w));
        return Some(match subcommand {
            Some(sub) => format!("{program} {sub}"),
            None => program.to_string(),
        });
    }
    fallback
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
/// unbalanced quotes, or for a substitution before any program was found.
fn split_segments(command: &str) -> Option<Vec<Vec<String>>> {
    let mut segments = vec![Vec::new()];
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
            (None, ';' | '&' | '|' | '\n') => {
                push_word(&mut segments, &mut word);
                segments.push(Vec::new());
            }
            (None, _) if c.is_whitespace() => push_word(&mut segments, &mut word),
            (None, _) => word.push(c),
        }
    }
    push_word(&mut segments, &mut word);
    quote.is_none().then_some(segments)
}

fn push_word(segments: &mut [Vec<String>], word: &mut String) {
    if !word.is_empty() {
        if let Some(segment) = segments.last_mut() {
            segment.push(std::mem::take(word));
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
            ("git push origin main", "git push"),
            ("/usr/bin/git status", "git status"),
            ("git -C /tmp/x push", "git"),
            ("echo hunter2", "echo"),
            ("mysql -phunter2 db", "mysql"),
            ("cd web && pnpm build | tail", "pnpm build"),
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
