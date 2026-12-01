# Independent relay deployment check — 2026-12-01

Scope: isolated iroh-relay 1.4.1 on root@47.121.193.181. No production client or DNS changes performed by this reviewer.

## Findings resolved during review

- The release archive initially preserved an unknown numeric executable owner. Implementer added `tar --no-same-owner` and `chown root:root`; independent remote `stat` now confirms root:root mode 0755.
- Provisioning initially relied on a prior archive checksum verification. Implementer added the pinned SHA256 check to the rerunnable script before extraction. Independent remote hash matches `75254641e3fad7fcbac6dee4d485556fbe06ef708340a9d8810469270ba626b8`.

## Independent evidence

- Official v1.4.1 upstream `iroh-relay/src/main.rs` matches the cached source and supports native shared-token authentication. Missing/empty token configuration fails closed in that code path.
- `arclink-relay.service` is active and enabled. Its only listener is 127.0.0.1:3340 at this stage.
- DynamicUser, NoNewPrivileges, ProtectSystem=strict and ProtectHome are active; capability scope is CAP_NET_BIND_SERVICE. Root configuration directory is 0700 and credential configuration file is 0600; service receives it via systemd LoadCredential.
- `systemd-analyze verify` passed for the new unit, with an unrelated existing snapd.service unknown RestartMode warning.
- Existing FRP and OpenClaw listeners/PIDs remained present and unchanged from the initial inspection.
- An in-process remote audit compared the configured token against the complete service journal without printing either: `credential_in_journal=False`, `shared_token_count=1`.
- Independently ran `deployment/probe.py` through the SSH loopback tunnel. Authenticated registration: 615 ms. 65536-byte request and matching echo: 1358 ms including connection setup. Probe disables direct IP transports on its disposable endpoints and asserts selected path is `relay`.
- Missing token and wrong token each reached explicit authentication rejection, not a generic timeout.
- Rust example formatting check passed. Both deployment Python scripts parse successfully. Rust example was compiled by implementer and its resulting executable independently exercised by reviewer. No application source or interface changes are introduced by this deployment probe.

## Pending / limits

Public DNS for iroh-cn.classktv.com, HTTPS certificate issuance/verification, direct public authenticated relay exchange and actual phone cellular checks are pending. The SSH-tunnel numbers above do not establish public HTTPS latency or cellular improvement. Do not switch clients before public TLS and authenticated forwarding pass. No further deployment blocker was found for the completed loopback stage.

## Direct IP deployment follow-up

User subsequently requested direct IP access instead of a domain. The former DNS/HTTPS blockers above are superseded by the following independent evidence:

- `https://47.121.193.181/` returned HTTP 200 with TLS verification result 0, without certificate bypass and without the SSH tunnel. The leaf certificate is issued by Let's Encrypt YE1, has IP SAN 47.121.193.181, and expires 2026-12-07 18:39:47 UTC.
- Independently reran the real iroh probe against the public IP HTTPS URL: authenticated registration 708 ms, forced-relay 65536-byte echo 1576 ms including connection setup; missing and wrong credentials explicitly rejected. This is public relay transport evidence from this Mac, not phone cellular evidence.
- Found and resolved a real renewal validation bug: the server's `openssl x509 -checkip` prints a mismatch but exits 0. Independently demonstrated that `openssl verify -verify_ip` rejects the wrong IP with exit 2; implementer added that authoritative check to the deployment hook.
- Reviewed the renewal hook: verifies IP/chain, remaining lifetime and key pair before restarting the relay. Failed certificate issuance does not trigger the deploy hook, and systemd credential snapshots leave the running service's existing certificate intact.
- Certbot is 5.4.0 in an isolated environment. Renewal timer is enabled, active/waiting and persistent, scheduled twice daily with randomized delay. Independently observed its next trigger at 2026-12-01 12:47:36 CST.
- Private-key target is root:root 0600; live/archive directories are root:root 0700. Native relay now listens on 0.0.0.0:443; previous services remain unchanged.
- Updated Python deployment scripts pass syntax parsing; systemd unit verification has only the same unrelated snapd warning.

Renewal rehearsal completed: independently confirmed Certbot's log entry `all simulated renewals succeeded` at 2026-12-01 11:42:09 CST. Implementer ran the deploy hook separately against the production certificate, then started the renewal unit. Independent follow-up confirms the renewal unit Result=success/ExecMainStatus=0, relay active, unchanged production YE1 issuer/expiry, and public HTTPS 200 with verification result 0. Staging certificates were not installed into the live relay.

Server deployment gate passes for public IP HTTPS and authenticated forwarding. Client migration and actual phone cellular acceptance remain outside this independent server verification.

## Mac migration follow-up — 2026-12-01

After explicit user approval of restart, main migrated the Mac's Keychain relay descriptor and launched the installed ArcLink application. This reviewer performed read-only verification and did not restart or manipulate the app.

- PID 62806 runs `/Applications/ArcLink.app/Contents/MacOS/agent-bridge-desktop`.
- `ArcLink.log` records the previous owned host stopping at 04:23:32 UTC, then `Configured relay: https://47.121.193.181/` and `Embedded host initialized` at 04:25:44 UTC.
- Independently observed PID 62806 with an established TCP connection to 47.121.193.181:443. Another established Fake-IP connection was also present; the evidence proves connection to the new relay, not that every socket or every phone RPC uses it.
- Reviewed `deployment/migrate-mac-relay.swift`: credentials remain in Keychain/process memory; source/output contains no credential value. It retains the existing access key, backs up the previous descriptor in a separate Keychain account, verifies the saved descriptor and prints only public descriptor/boolean results. No ordinary backup file is created. Independent Swift type-check passed; the script was not rerun during this review.

Mac runtime migration is verified. iPhone re-scan and actual cellular session/message performance still require the user's manual device action; no phone migration or performance claim follows from these Mac observations.
