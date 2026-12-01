# New private relay deployment

Target: `root@47.121.193.181`, Ubuntu 22.04 x86_64. Existing frps and openclaw services are retained.

## Installed state (2026-12-01)

- Official `iroh-relay 1.4.1`, Linux musl binary in `/opt/arclink-relay/iroh-relay`.
- Archive SHA256: `75254641e3fad7fcbac6dee4d485556fbe06ef708340a9d8810469270ba626b8`.
- `/etc/systemd/system/arclink-relay.service` enabled and active, private HTTP on `127.0.0.1:3340` and public native HTTPS on `0.0.0.0:443`.
- `/etc/arclink-relay/relay.toml` is root-owned mode 0600, parent 0700. Its existing shared token was read from macOS Keychain and passed over SSH stdin, never printed or stored in the repository.
- systemd DynamicUser, LoadCredential, private state directory, restrictive filesystem/capabilities. Ubuntu systemd requires `${CREDENTIALS_DIRECTORY}` rather than the newer `%d` specifier.
- Binary/directory are root-owned; extraction uses `--no-same-owner`. Provisioning rechecks the pinned archive checksum before extraction.
- No client settings, endpoint identities, pairing records, DNS or existing services changed.

## Direct IP HTTPS (user's final choice)

Public relay: `https://47.121.193.181/`. No DNS or CDN is required. Let's Encrypt now supports IP certificates via its shortlived profile; the official March 11, 2026 Certbot guidance was fetched and verified. Certbot/acme 5.4.0 are installed in `/opt/arclink-certbot` from the official HTTPS PyPI index. Certificate/account state is isolated in `/etc/arclink-certbot`, work in `/var/lib/arclink-certbot`, logs in `/var/log/arclink-certbot`.

Initial issuance used:

```sh
/opt/arclink-certbot/bin/certbot certonly --non-interactive --agree-tos --register-unsafely-without-email --preferred-profile shortlived --standalone --ip-address 47.121.193.181 --cert-name arclink-ip --config-dir /etc/arclink-certbot --work-dir /var/lib/arclink-certbot --logs-dir /var/log/arclink-certbot
```

Certificate has critical SAN `IP Address:47.121.193.181`, issuer Let's Encrypt YE1, valid from December 1, 2026 02:39:48 UTC to December 7, 2026 18:39:47 UTC. Native iroh loads the full chain/private key through systemd LoadCredential snapshots, never by relaxing TLS verification. Keep TCP 80 reachable for standalone HTTP-01 renewal and TCP 443 reachable for clients. UDP/QAD remains disabled, matching client `RelayConfig::new(url, None)`.

From repository root:

```sh
python3 .trellis/tasks/12-01-relay-catalog-latency/deployment/install-renewal.py
python3 .trellis/tasks/12-01-relay-catalog-latency/deployment/provision.py --ip-tls
python3 .trellis/tasks/12-01-relay-catalog-latency/deployment/probe.py https://47.121.193.181/
```

`arclink-certbot-renew.timer` is enabled, checking at 00:00 and 12:00 local server time with up to one hour jitter and persistent catch-up. Its deploy hook `/opt/arclink-relay/reload-certificate` verifies IP using `openssl verify -verify_ip`, full trust chain, remaining validity, and matching public keys before `systemctl try-restart arclink-relay`. A failed issuance never invokes the deploy hook; a failed validation does not restart the relay. Running credentials remain a snapshot until restart. Successful renewal briefly reconnects relay clients when the native service restarts.

Provisioning without either TLS flag restores private loopback-only state. The unused `--tls` mode supports the previously proposed DNS hostname but is not deployed. Client URL migration is coordinated separately and must preserve paired identities/history.

## Validation

Build probe from `agent-bridge` with `cargo build -p bridge-network --example relay_probe --locked`. The wrapper supplies the current credential via stdin; no credential in command-line arguments. Probe allows HTTPS or HTTP strictly on 127.0.0.1 for an SSH tunnel, disables direct IP transports only in the probe, asserts selected path is relay, checks 65,536-byte request/echo, and requires explicit authentication denial for both missing and wrong tokens.

Loopback service tested through SSH forwarding `127.0.0.1:13340` → server `127.0.0.1:3340`:

```text
authenticated_registration_ms=551
forced_relay_echo_bytes=65536 round_trip_ms=727
missing_credential=explicitly_rejected
wrong_credential=explicitly_rejected
```

These measurements prove the server/authenticated transport through the SSH tunnel only. They do not measure native public TLS performance, the phone's cellular route, or conversation RPC latency.

Independent `trellis-check` repeated the probe successfully and checked service isolation, root ownership, configuration permissions and archive checksum. The temporary SSH forwarding session was closed after verification. `rustfmt --check`, Python syntax compilation, and focused `git diff --check` passed.

Public IP HTTPS probe then passed without an SSH tunnel or TLS bypass:

```text
authenticated_registration_ms=503
forced_relay_echo_bytes=65536 round_trip_ms=688
missing_credential=explicitly_rejected
wrong_credential=explicitly_rejected
```

Independent public probe also passed (registration 708 ms, 64 KiB echo 1576 ms). These are Mac probe measurements, not the phone's cellular conversation latency.

Automatic renewal validation passed:

- `certbot renew --dry-run --no-random-sleep-on-renew` reported all simulated renewals succeeded. Deploy hooks were not run against staging certificates.
- The production deploy hook was then invoked with the existing valid production certificate; validation passed and native relay restarted active.
- Starting `arclink-certbot-renew.service` returned `Result=success`, `ExecMainStatus=0`; the production issuer and validity remained unchanged.
- Timer remains enabled/active with persistent scheduling and systemd jitter. Certbot's additional internal random sleep is disabled to avoid stacking two delays. Manual dry-run must use the same flag for prompt verification.

## macOS client migration (2026-12-01)

User explicitly approved restart after being informed that managed tasks stop.
The desktop had already exited cleanly (`Owned host stopped` at 04:23:32 UTC),
so no process signal was sent. `migrate-mac-relay.swift` updated the existing
Keychain item with Security.framework, preserved the access key/ACL, and saved
the prior JSON in Keychain account `private-relay-v1-before-ip-20261201` under
the same service. No plaintext backup was created. Verified descriptor is
enabled=true, relay_url=https://47.121.193.181/, has_access_key=true.

Started `/Applications/ArcLink.app` (PID 62806). At 04:25:44 UTC its log recorded
the new configured relay and `Embedded host initialized`; lsof confirmed an
established TCP connection to 47.121.193.181:443. No identity, pairing, workspace,
or history files were modified. Existing iPhone configuration still needs the
same-device re-scan flow with a freshly generated Mac QR; cellular application
performance remains unmeasured.

## Rollback procedure

Before client migration, stop only the new service with `systemctl disable --now arclink-relay` and its renewal timer with `systemctl disable --now arclink-certbot-renew.timer`. Existing relay remains available. Preserve certificate/state files and credentials unless explicitly decommissioning the node. After client migration, restore the previous URL through the normal configuration boundary before decommissioning this node.
