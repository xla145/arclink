//! Deployment probe. Access key arrives on stdin, never argv or logs.
//! Plain HTTP is allowed only for an SSH tunnel on loopback; TLS is never bypassed.
use iroh::{endpoint::presets, Endpoint, EndpointAddr, RelayMode, Watcher};
use iroh_relay::RelayConfig;
use std::{
    io::Read,
    time::{Duration, Instant},
};

const ALPN: &[u8] = b"arclink-relay-deployment-probe/1";

async fn endpoint(url: &str, token: Option<&str>) -> Endpoint {
    let mut relay = RelayConfig::new(url.parse().expect("relay URL"), None);
    if let Some(token) = token {
        relay = relay.with_auth_token(token.to_owned());
    }
    Endpoint::builder(presets::Minimal)
        .alpns(vec![ALPN.to_vec()])
        .relay_mode(RelayMode::Custom(relay.into()))
        .clear_ip_transports()
        .bind()
        .await
        .expect("bind probe endpoint")
}

#[tokio::main]
async fn main() {
    let url = std::env::args().nth(1).expect("relay URL argument");
    let parsed = url::Url::parse(&url).expect("URL");
    assert!(
        parsed.scheme() == "https"
            || (parsed.scheme() == "http" && parsed.host_str() == Some("127.0.0.1")),
        "HTTPS or loopback SSH tunnel required"
    );
    let mut token = String::new();
    std::io::stdin()
        .read_to_string(&mut token)
        .expect("credential stdin");
    assert!(!token.is_empty() && token.len() <= 256);
    let start = Instant::now();
    let a = endpoint(&url, Some(&token)).await;
    let b = endpoint(&url, Some(&token)).await;
    tokio::time::timeout(Duration::from_secs(30), async {
        tokio::join!(a.online(), b.online());
    })
    .await
    .expect("authenticated registration deadline");
    println!(
        "authenticated_registration_ms={}",
        start.elapsed().as_millis()
    );
    let addr = EndpointAddr::new(b.id()).with_relay_url(url.parse().unwrap());
    tokio::time::timeout(Duration::from_secs(30), async {
        let server = async {
            let conn = b.accept().await.unwrap().await.unwrap();
            let (mut send, mut recv) = conn.accept_bi().await.unwrap();
            let payload = recv.read_to_end(65536).await.unwrap();
            assert_eq!(payload, vec![0x5a; 65536]);
            send.write_all(&payload).await.unwrap();
            send.finish().unwrap();
            let _ = send.stopped().await;
        };
        let client = async {
            let start = Instant::now();
            let conn = a.connect(addr, ALPN).await.unwrap();
            let (mut send, mut recv) = conn.open_bi().await.unwrap();
            send.write_all(&vec![0x5a; 65536]).await.unwrap();
            send.finish().unwrap();
            assert_eq!(recv.read_to_end(65536).await.unwrap(), vec![0x5a; 65536]);
            assert_eq!(bridge_network::selected_path(&conn), "relay");
            println!(
                "forced_relay_echo_bytes=65536 round_trip_ms={}",
                start.elapsed().as_millis()
            );
        };
        tokio::join!(server, client);
    })
    .await
    .expect("relay exchange deadline");
    for (label, credential) in [
        ("missing", None),
        ("wrong", Some("invalid-probe-credential")),
    ] {
        let denied = endpoint(&url, credential).await;
        tokio::time::timeout(Duration::from_secs(15), async {
            loop {
                if denied
                    .home_relay_status()
                    .get()
                    .iter()
                    .any(|s| s.auth_denied_reason().is_some())
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .expect("explicit auth rejection deadline");
        println!("{label}_credential=explicitly_rejected");
        denied.close().await;
    }
    a.close().await;
    b.close().await;
}
