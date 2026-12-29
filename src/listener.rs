//! The listener of the hub.

use std::io;
use std::net::SocketAddr;

use axum::serve::{Listener, ListenerExt};
use tokio::net::{TcpListener, TcpStream};
use tracing::debug;

/// Listens on `addr`. Accepted connections send small writes at once, so that typing in a
/// terminal feels direct.
pub async fn listen(
    addr: SocketAddr,
) -> io::Result<impl Listener<Io = TcpStream, Addr = SocketAddr>> {
    let listener = TcpListener::bind(addr).await?;
    Ok(listener.tap_io(|connection| {
        // The connection works without it, too.
        if let Err(error) = connection.set_nodelay(true) {
            debug!(%error, "cannot set TCP_NODELAY");
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn accepted_connections_send_small_writes_at_once() {
        let mut listener = listen(([127, 0, 0, 1], 0).into()).await.unwrap();
        let addr = listener.local_addr().unwrap();
        for _ in 0..2 {
            let _client = TcpStream::connect(addr).await.unwrap();
            let (connection, _) = listener.accept().await;
            assert!(connection.nodelay().unwrap());
        }
    }
}
