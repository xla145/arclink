# Research: release 0.1.7 verification and website deployment

- Query: Locate reusable native updater verification and exact static website rollout procedure.
- Scope: internal/local primary-source research; no remote mutations or credential reads.
- Date: 2026-12-01

## Findings

### Existing tooling and evidence

- `/Users/mac/.codex/skills/arclink-release/scripts/release_audit.py`: existing preflight/manifest/checksum auditor; does not verify cryptographic signatures or installation.
- `/Users/mac/.codex/skills/arclink-release/references/verification.md`: exact required native check, download, signature/version rejection and isolated-install boundaries.
- `agent-bridge/desktop/src-tauri/src/updater_endpoint_tests.rs:110`: reusable real-plugin MockRuntime setup. It reads shipped updater config, changes mock package version, inserts config into `tauri::test::mock_context`, initializes plugin, and calls `updater_builder().target(...).build()?.check().await`.
- `agent-bridge/desktop/src-tauri/tauri.conf.json:57`: committed public key and HTTPS endpoints, `requireSignedVersion: true`. Load the entire updater object rather than copying or relaxing trust settings.
- `agent-bridge/Cargo.lock:6489`: locked `tauri-plugin-updater` 2.14.1.
- `.trellis/tasks/archive/2026-11/11-05-arclink-download-acceleration/verification.md:40`: prior 0.1.3 real-plugin check/download/verify/install results, strict codesign and tamper/version mismatch rejection. Prior harness/report directories `/tmp/arclink-r2-live-validation`, `/tmp/arclink-updater-verify`, `/tmp/arclink-r2-public-validation`, `/tmp/arclink-r2-website-deploy` are no longer present in current `/private/tmp` inventory.
- `/private/tmp/arclink-0.1.6-github` exists but is empty; not usable as old-version asset evidence.

### Proposed native harness (implement agent must create it)

Use a standalone temporary Rust crate (not released source) with exact locked Tauri/plugin versions and `tauri` feature `test`. The existing endpoint test provides compile-ready MockRuntime shape. Pin via existing lock/dependency versions; don't load app's normal library/init and don't start user Agents.

Primary local source is `/Users/mac/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/tauri-plugin-updater-2.14.1/src/updater.rs`:

- `UpdaterBuilder::target` line 262 accepts exact platform keys `darwin-aarch64` and `darwin-x86_64`.
- `UpdaterBuilder::endpoints` line 278 supports an explicit single HTTPS source; run independently for R2/GitHub if proving each source. Avoid fallback masking R2 failure.
- `UpdaterBuilder::executable_path` line 290 chooses isolated destination executable. Build with path `<temporary-root>/ArcLink.app/Contents/MacOS/agent-bridge-desktop`; macOS `extract_path_from_executable` at line 1793 resolves app bundle three levels up.
- `Update` is Clone and exposes `version` line 785, so clone and set a different announced version for negative signed-version tests.
- `Update::download` line 819 verifies bytes before returning them. Use this actual method at least for host arch from production endpoint; write resulting bytes only to disposable artifacts folder.
- `Update::verify` line 901 performs cryptographic signature and signed-version binding. Verify both downloaded architecture archives; flip one byte in an in-memory copy and require an error, then change cloned `Update.version` and require an error.
- `Update::install` line 921 re-verifies before native install; do not invoke app restart.

Before allowing installation, canonicalize both temporary root and app/executable path; reject `/Applications`, any path outside exact allowed temporary root and symlink escapes. Assert updater's derived destination equals guarded app path. Copy a genuine old-version app (download/extract previous 0.1.6 archive, or current `/Applications/ArcLink.app` only after recording its actual version) into that root. Hash the real installed app tree before/after and require equality; never install over it. After isolated install inspect Info.plist version, `file`/`lipo -archs` executable, and `codesign --verify --deep --strict` app. Don't claim x64 runtime execution from arm64 host merely verifying x64 bytes.

Useful external provenance (local primary-source copies, no web needed): installed registry source above; official plugin code corresponding to locked 2.14.1. No private key is needed for verification.

### Public artifact audit commands

After GitHub Release and mirror are published, download the eight assets separately into `github` and `r2` directories with bounded curl retry/timeouts or `gh release download`. Asset names:

`ArcLink-macos-arm64.dmg`, `ArcLink-macos-x64.dmg`, `ArcLink-macos-arm64.app.tar.gz`, `ArcLink-macos-x64.app.tar.gz`, their two `.sig`, `latest.json`, `SHA256SUMS.txt`.

```sh
python3 /Users/mac/.codex/skills/arclink-release/scripts/release_audit.py manifest --file <github>/latest.json --version 0.1.7 --notes-file doc/releases/arclink-v0.1.7.md --checksums <github>/SHA256SUMS.txt --assets-dir <github>
python3 /Users/mac/.codex/skills/arclink-release/scripts/release_audit.py manifest --file <r2>/latest.json --version 0.1.7 --public-base-url https://download.classktv.com --notes-file doc/releases/arclink-v0.1.7.md --checksums <r2>/SHA256SUMS.txt --assets-dir <r2>
```

Compare six binary/signature digests across sources (manifest digests intentionally differ). R2 root `latest.json` must equal versioned R2 manifest. HEAD/GET/Range checks need both architectures, expected cache policy (versioned immutable, root no-store), TLS validation, and matching bytes. For comparative speed use identical file/range and report only actual local network conditions.

### Website deployment location and sequence

- `agent-bridge/website/README.md:42`: host **89.45.45.158**, domain `arclink.classktv.com`; this is distinct from new relay IP47.121.193.181.
- Credential file location exists: `/Users/mac/mac-dev/agent-bridge/vps.md`. Contents were **not read or printed**. Main must use secure process-memory handling if authentication details are necessary; never publish it.
- Current SSH config only includes Colima and supplies no website alias. SSH username/port must come from existing secure deployment credential file or server access evidence, not guesses.
- Static root `/var/www/arclink/current` symlink, immutable release directories `/var/www/arclink/releases/<release-id>/`, independent ACME `/var/www/arclink/acme`.
- `agent-bridge/website/deploy/nginx-https.conf:33` fixed same-origin `/latest.json` proxy to R2 uses upstream TLS validation, strips Authorization/Cookie, disables caching. Existing 35f3824 commit added it. Verify live config/path before assuming present; avoid overwriting other vhosts.

After R2 checks succeed:

```sh
python3 agent-bridge/website/prepare.py --release-manifest <r2>/latest.json --write-config
python3 -m unittest discover -s agent-bridge/website -p 'test_*.py'
node --test agent-bridge/website/test-release-downloads.mjs
node --check agent-bridge/website/main.js
```

Upload only allowlisted `index.html`, `styles.css`, `main.js`, `release-downloads.js`, `assets/` (and prepared local `downloads/` only if used; R2 config needs no binaries). Do not upload source config, docs, credentials or whole repository. Create new timestamped remote release; verify uploaded SHA256 against local files before switch. Save previous current target. Create sibling temporary symlink to new absolute release path, then `mv -Tf` it over `/var/www/arclink/current` atomically. Preserve previous release for rollback. `nginx -t` before any config reload; don't reload merely for symlink switch if config unchanged.

Verify public HTTPS index bytes equal generated file, static version0.1.7 and both DMG URLs without JS, both DMGs match already-verified release digests, `/latest.json` body matches R2 root, HTTP redirects, missing asset404, HTML no-cache. Persist generated `downloads.json`/index change in repository after R2 ready. Existing runtime manifest refresh is useful but does not replace committed fallback sync.

## Related specs

- `.trellis/spec/frontend/arclink-updater.md`: native state, signatures, main/tag provenance and test boundaries.
- `.trellis/spec/frontend/arclink-r2-distribution.md` and `doc/release-r2.md`: immutable mirror and metadata promotion.
- `.trellis/spec/frontend/arclink-website.md`: static whitelist, sync and production rollout.

## Caveats / Not Found

- Worktree has a `.codegraph` directory but `codegraph explore` reports no usable index. Fell back to normal scoped source reads without indexing.
- No reusable native harness executable/source or website deployment script survived in current tmp inventory. Prior reports prove past runs only, not new release verification.
- No live remote website inventory or deployment performed in this research. Credential file was located by pathname only.
- Research writes are confined to this file; implementation, build, publication and final validation belong to main/implement agents.
