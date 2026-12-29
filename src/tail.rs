//! Incremental reader for append-only JSONL files.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::PathBuf;

pub struct JsonlTail {
    path: PathBuf,
    offset: u64,
    /// Set when starting mid-file, where the first line may be cut.
    skip_first_line: bool,
}

impl JsonlTail {
    /// Starts at most `backfill` bytes before the end, on a line boundary.
    pub fn open(path: PathBuf, backfill: u64) -> io::Result<Self> {
        let start = path.metadata()?.len().saturating_sub(backfill);
        Ok(Self {
            path,
            // One byte earlier, so a line starting exactly at `start` is kept.
            offset: start.saturating_sub(1),
            skip_first_line: start > 0,
        })
    }

    /// Whether the next line is the first one of the file.
    pub fn is_at_start(&self) -> bool {
        self.offset == 0 && !self.skip_first_line
    }

    /// Returns the complete lines added since the last call.
    pub fn read_new(&mut self) -> io::Result<Vec<String>> {
        let mut file = File::open(&self.path)?;
        let length = file.metadata()?.len();
        if length < self.offset {
            self.offset = 0;
            self.skip_first_line = false;
        }
        if length == self.offset {
            return Ok(Vec::new());
        }
        file.seek(SeekFrom::Start(self.offset))?;
        let mut bytes = Vec::new();
        file.take(length - self.offset).read_to_end(&mut bytes)?;

        let Some(end) = bytes.iter().rposition(|byte| *byte == b'\n') else {
            return Ok(Vec::new());
        };
        self.offset += end as u64 + 1;
        let text = String::from_utf8_lossy(&bytes[..end]);
        let skip = usize::from(std::mem::take(&mut self.skip_first_line));
        Ok(text.split('\n').skip(skip).map(str::to_string).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, OpenOptions};
    use std::io::Write;

    fn append(path: &PathBuf, text: &str) {
        let mut file = OpenOptions::new().create(true).append(true).open(path).unwrap();
        file.write_all(text.as_bytes()).unwrap();
    }

    #[test]
    fn returns_only_new_complete_lines() {
        let path = std::env::temp_dir().join(format!("deskloft-{}.jsonl", uuid::Uuid::new_v4()));
        append(&path, "one\ntwo\npart");
        let mut tail = JsonlTail::open(path.clone(), 1000).unwrap();
        assert_eq!(tail.read_new().unwrap(), ["one", "two"]);
        assert!(tail.read_new().unwrap().is_empty());
        append(&path, "ial é\n");
        assert_eq!(tail.read_new().unwrap(), ["partial é"]);

        // A rewritten, shorter file is read from the start.
        fs::write(&path, "new\n").unwrap();
        assert_eq!(tail.read_new().unwrap(), ["new"]);
        fs::remove_file(&path).unwrap();
    }

    #[test]
    fn backfill_skips_the_cut_line() {
        let path = std::env::temp_dir().join(format!("deskloft-{}.jsonl", uuid::Uuid::new_v4()));
        append(&path, "first\nsecond\nthird\n");
        let mut tail = JsonlTail::open(path.clone(), 9).unwrap();
        assert_eq!(tail.read_new().unwrap(), ["third"]);
        let mut exact = JsonlTail::open(path.clone(), 6).unwrap();
        assert_eq!(exact.read_new().unwrap(), ["third"]);
        fs::remove_file(&path).unwrap();
    }
}
