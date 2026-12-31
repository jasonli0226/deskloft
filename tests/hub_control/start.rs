//! How the tests start a hub when another process has its port.

use std::net::TcpListener;

use super::*;

/// The other process is a hub with the same token, so its answers look right.
#[test]
fn a_hub_whose_port_is_taken_starts_on_another_port() {
    let home = Home::new();
    let other = Hub::start(&home, Some(TOKEN));
    let mut tried = Vec::new();
    let next_port = || {
        let port = if tried.is_empty() { other.port } else { free_port() };
        tried.push(port);
        port
    };

    let hub = Hub::start_on(next_port, &home, Some(TOKEN), &[]);

    assert!(tried.len() > 1, "{tried:?}");
    assert_ne!(hub.port, other.port);
    assert_eq!(hub.control_status(TOKEN).as_deref(), Some("200"));
    hub.interrupt();
}

#[test]
#[should_panic(expected = "ports were taken")]
fn a_hub_that_finds_no_free_port_fails_the_test() {
    let taken = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = taken.local_addr().unwrap().port();
    Hub::start_on(|| port, &Home::new(), Some(TOKEN), &[]);
}

#[test]
#[should_panic(expected = "the hub did not start: error: ")]
fn a_hub_that_fails_for_another_reason_is_not_started_again() {
    Hub::start(&Home::new(), Some("too-short"));
}
