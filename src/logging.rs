//! Log output, controlled by `RUST_LOG`.

use tracing_subscriber::filter::{filter_fn, EnvFilter};
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;

const DEFAULT_FILTER: &str = "deskloft=info,tower_http=warn";
/// These libraries log the content of every WebSocket message at trace level, which includes
/// terminal bytes. Their errors reach us as return values.
const SILENCED: [&str; 2] = ["tungstenite", "tokio_tungstenite"];

pub fn init() {
    let filter =
        EnvFilter::try_from_default_env().unwrap_or_else(|_| DEFAULT_FILTER.into());
    tracing_subscriber::fmt()
        // stdout is for results, such as the generated control token, which no log may contain.
        .with_writer(std::io::stderr)
        .with_env_filter(filter)
        .finish()
        // Separate from `RUST_LOG`, so that no value can turn them on again.
        .with(filter_fn(|metadata| !is_silenced(metadata.target())))
        .init();
}

fn is_silenced(target: &str) -> bool {
    let library = target.split("::").next().unwrap_or_default();
    SILENCED.contains(&library)
}
