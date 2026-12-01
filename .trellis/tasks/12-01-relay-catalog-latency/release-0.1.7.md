# ArcLink 0.1.7 release

User explicitly invoked arclink-release on 2026-12-01, authorizing the complete
commit, main merge, tag, GitHub publication, R2 mirror and website rollout.

## Scope and isolation

Release preparation uses `/private/tmp/arclink-release-0.1.7` on
`codex/arclink-release-0.1.7`, based on committed feature HEAD 98e7682.
The original workspace remains intact: Xcode UI state, locally regenerated iOS
static libraries and unrelated temporary files are not included. The previously
untracked authenticated relay probe is included to complete deployment tooling.
Remote latest and highest occupied ArcLink version were 0.1.6; next patch is0.1.7.

## Changes and validation

- Desktop remote controller/console and temporary short-code pairing.
- Read-only relay RPC preparation optimization and website manifest proxy fix.
- Release review fixes transactional device persistence, credential staging,
  duplicate pairing safety, approval deadlines and stale UI action results.
- Short-code service gains bounded requests/storage and HTTPS-only public access.
- Package/Tauri/workspace versions align; third-party lock dependencies unchanged.
- Frontend: 54/54 tests and production build pass.
- Rust shared client: 21/21 pass, including the formerly timing-out pairing test.
- Release assets:16/16; R2 mirror:14/14; R2 CORS:4/4; website download:7/7;
  short-code service:9/9 pass. actionlint1.7.12 passes current workflow.
- Native updater verification harness is outside published source at
  `/private/tmp/arclink-017-verify`; guard tests and current production endpoint
  checks pass. Formal new-version artifact verification awaits publication.

## Final pre-publication checks

Final Rust desktop updater/controller lifecycle tests pass23/23. Clippy passes
with existing non-blocking warnings. Update installation cleanup now shuts down
controller connections as Quit does. One non-blocking UI observation remains:
an old action failure may show an error after selecting a different device;
returned device data is isolated and cannot overwrite the new selection.

## Publication and production verification

- PR #7 merged to main; release commit: `feab85a7d4e5115955dbcdcd9f4d4ead0a4f7dd3`.
- Annotated `arclink-v0.1.7` tag peels to that exact main commit; tag object
  `0e00e41cade636c47b732e863d183ebe5c03c24a`.
- GitHub Actions run `46591609167` passed both architecture builds, publication
  and R2 mirror. Public stable release published 2026-12-01T06:52:44Z with all
  eight attachments. Release body exactly matches committed Chinese notes.
- Independent GitHub and R2 full downloads pass manifest, notes and SHA256
  validation; six binary/signature files are identical across sources.
  R2 root latest is byte-identical to versioned latest. Public HEAD/GET/Range
  and cache checks pass; see `release-public-audit-0.1.7.md`.
- Production short-code service deployed to website server 89.45.45.158;
  nginx and pair-relay active, nginx config valid. Public synthetic invitation
  POST201/GET200/second GET404 passes, no-store and 120-second expiry verified.
  HTTP redirects to HTTPS. Backup:
  `/var/backups/arclink-release/0.1.7-20261201T062937Z`.
- Actual tauri-plugin-updater checks both public sources and both platforms:
  0.1.7 and full committed notes match. Both archives verify against production
  public key with signed-version binding; altered bytes and mismatched declared
  version are rejected. Native host downloads from both sources match audited files.
- Unpacked arm64/x64 app versions, Mach-O architectures and deep strict codesign
  pass. Real `Update::install` upgrades a guarded temporary 0.1.6 app copy to
  0.1.7 on arm64; installed codesign passes. Whole-tree hash of the original
  `/Applications/ArcLink.app` is unchanged. No application launch/restart occurs.
- Private verification reports (mode0600):
  `/private/tmp/arclink-017-verify/github-native-report.json` and
  `/private/tmp/arclink-017-verify/r2-native-install-report.json`.
- Limitations: Intel actual runtime is not exercised; app is ad-hoc signed, not
  Apple notarized. No phone/cellular speed measurement is claimed.
- Website persisted `downloads.json` and generated `index.html` updated to0.1.7.
  Python website tests9/9, Node download tests7/7 and JS syntax checks pass.
  Atomic production target:
  `/var/www/arclink/releases/20261201T065703Z-v0.1.7-website`.
  Previous release retained for rollback. All public static bytes match local files;
  index SHA256 `6fc9b1bf0642a740634f535c46126aea45a4ce58979a2c741528d19e7db504ad`.
  Public same-origin latest equals R2 manifest and is no-store; HTTP301,
  missing asset404/no-store, both DMG HEAD200 and lengths/cache validated.
  Evidence: `/private/tmp/arclink-017-website-evidence/report.json`.
- GitHub publication, R2 mirroring, website deployment and native verification
  are complete. Original iPhone pairing/cellular acceptance remains a separate
  manual follow-up; this macOS release does not distribute a new iOS app.
