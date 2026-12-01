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

## Pending at preparation

Final Rust desktop updater/controller lifecycle tests pass23/23. Clippy passes
with existing non-blocking warnings. Update installation cleanup now shuts down
controller connections as Quit does. One non-blocking UI observation remains:
an old action failure may show an error after selecting a different device;
returned device data is isolated and cannot overwrite the new selection.

Server rollout checks, main/tag publication, public artifact/native installation
verification and website version sync remain pending. This document is updated
as gates complete.
