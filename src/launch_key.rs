//! Proof that a hook runs inside an agent that DeskLoft launched. A PID or a session ID is no
//! proof, because every telemetry client can read and send both.
//!
//! The agent gets a random key in its environment, and `deskloft hook` sends it along. tmux
//! keeps only the hash, which a restarted hub reads again.

use axum::http::HeaderMap;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

/// Must not reach the agents of a hub that runs inside a launched agent.
pub const VARIABLE: &str = "DESKLOFT_LAUNCH_KEY";
pub const HEADER: &str = "x-deskloft-launch-key";

/// Has no `Debug`, so that it cannot end up in a log.
pub struct LaunchKey(String);

/// The SHA-256 of a key, in hex. Not a secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct KeyHash(String);

impl LaunchKey {
    pub fn generate() -> Self {
        Self([Uuid::new_v4(), Uuid::new_v4()].map(|id| id.simple().to_string()).concat())
    }

    /// The key of the agent that runs this process, if DeskLoft launched it.
    pub fn from_env() -> Option<Self> {
        Self::parse(&std::env::var(VARIABLE).ok()?)
    }

    pub fn from_headers(headers: &HeaderMap) -> Option<Self> {
        Self::parse(headers.get(HEADER)?.to_str().ok()?)
    }

    /// Other characters could add a header to the request of the hook.
    fn parse(text: &str) -> Option<Self> {
        let is_valid = !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_hexdigit());
        is_valid.then(|| Self(text.to_string()))
    }

    pub fn reveal(&self) -> &str {
        &self.0
    }

    pub fn hash(&self) -> KeyHash {
        let digest = Sha256::digest(self.0.as_bytes());
        KeyHash(digest.iter().map(|byte| format!("{byte:02x}")).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_differ_and_survive_a_header() {
        let (key, other) = (LaunchKey::generate(), LaunchKey::generate());
        let headers = HeaderMap::from_iter([(
            axum::http::HeaderName::from_static(HEADER),
            key.reveal().parse().unwrap(),
        )]);

        assert!(LaunchKey::from_headers(&headers).unwrap().hash() == key.hash());
        assert_ne!(key.hash(), other.hash());
        assert!(!serde_json::to_string(&key.hash()).unwrap().contains(key.reveal()));
    }

    #[test]
    fn refuses_text_that_is_no_key() {
        for text in ["", "abc\r\nX-Evil: 1", "not hex"] {
            assert!(LaunchKey::parse(text).is_none(), "{text:?}");
        }
        assert!(LaunchKey::from_headers(&HeaderMap::new()).is_none());
    }
}
