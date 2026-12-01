# ArcLink 0.1.8 release

User explicitly requested “提交发布” after0.1.7 publication. The original working
branch contains five additional commits not merged into main:49ca154,42c0d4a,
09339c6,5ac916a,bd78ad9. Release scope includes desktop multiple conversation
tabs, relay settings UI, invitation relay credential completion, direct-IP
default relay and intentional UI/preview refinements. Generated Python bytecode,
review marker and personal Xcode UI state are excluded from the final release diff.

## Execution

Use isolated `/private/tmp/arclink-release-0.1.8`, branch
`codex/arclink-release-0.1.8`. Integrate currentmain0.1.7 safety fixes with new
features, retain user original workspace, validate, align0.1.8 metadata/notes,
merge main, annotate new tag, publish GitHub/R2 and sync website. Existing0.1.7
release and tag remain immutable. Existing release skill authorization covers
commits, pushes, release and website deployment.

## Required review

- Bind each conversation tab to its device/project/thread; never route old tabs
  through the newly selected device. Preserve tab drafts and bounded sync loops.
- Prevent callback identity changes from restarting snapshot/wait loops.
- Relay settings never expose stored keys; invitation URL and key must belong to
  the active relay endpoint. Keep TLS and authorization validation.
- Preserve0.1.7 registry transaction, pairing deadlines and update shutdown fixes.
- Check production preview exclusion, frontend build/tests, relevant Rust tests,
  release scripts/workflow, public artifacts, signatures and isolated updater.

## Verification

- Independent release checks pass: release-assets16/16, R2 mirror14/14,
  R2 CORS4/4, website Python9/9 and Node7/7, both JS syntax checks,
  actionlint1.7.12. Only workspace versions changed in Cargo.lock.
- Native verification harness built offline with locked dependencies, guard tests
  reject /Applications and symlink escapes; formal0.1.8 public validation pending.
- Initial review found blocking tab owner routing, unstable callback sync restarts,
  hidden initial-load errors, and cross-origin relay credential reuse; all fixed with
  regression coverage before tag creation. Tabs retain device/project/thread
  ownership, drafts and stable sync loops; four tabs per device reserve RPC
  capacity. Failed initial settings loads block writes; changed-origin implicit
  credential reuse returns relay_key_required and leaves stored state intact.
- No cellular performance claim or iOS distribution is implied by this macOS
  release.

- Final frontend68/68 tests, TypeScript and Vite production build pass. Production
  output excludes preview fixtures. Desktop Rust25/25, network6/6 and client21/21
  tests pass; three-package clippy passes with pre-existing warnings. Changed
  Rust formatting and diff whitespace checks pass.
- Specs updated using trellis-update-spec for tab ownership/resource limits,
  desktop manual relay configuration, write-only keys, origin binding and
  disabled-private-relay invitation behavior. No update signing requirement is
  relaxed. No real user app is stopped or updated for verification.

## Provenance

- Integration commit: `cb14c811f2b96f8a19ba57f9afd85642d8127a49`.
- PR #9 merged; main release commit:
  `bc5202bcaa0de60a1b68e5d438375cde1f63d978`.
- Clean main preflight passed; merge tree exactly matches tested release tree.
- Annotated tag `arclink-v0.1.8`, object
  `a170aea5b76c98e2fdfe4348d4683a18e5e31632`, peels to the release commit.
  Remote main/tag match verified before CI.
- Release run `46600193571`; this session's redundant main branch build
  `46600146944` cancelled, leaving the tag run active.
- Original working tree retained. Existing0.1.7 public release remains immutable.

## Publication

- CI46600193571 completed successfully: arm64/x64 builds, stable GitHub release
  and R2 mirror all passed. Public release timestamp:2026-12-01T07:58:02Z.
- Non-draft/non-prerelease0.1.8 contains all eight required attachments.
  GitHub release body exactly equals committed Chinese notes.
- Independent public audit passed37 HTTP checks: both manifests/notes and all
  seven checksum entries per source, six binary/signature cross-source digests,
  R2 root/versioned manifest equality, immutable versioned/no-store root caching,
  HEAD lengths and exact64KiB Range bytes/Content-Range. Full report:
  `/private/tmp/arclink-018-assets/audit-report.json`.
- Native updater checks both sources/platforms for0.1.8 with exact notes. Native
  production-key signatures, signed-version binding, tampered-byte and wrong-version
  rejection pass for both architectures. Native arm64 downloads from both sources
  equal audited files. Unpacked0.1.8 version/Mach-O/strict codesign passes for both.
- Real `Update::install` upgrades guarded temporary arm64 app0.1.6 to0.1.8;
  installed strict codesign passes. Original `/Applications/ArcLink.app` whole-tree
  hash is unchanged; no user app launch/stop/restart. Private0600 reports:
  `/private/tmp/arclink-018-verify/github-native-report.json` and
  `/private/tmp/arclink-018-verify/r2-native-install-report.json`.
- Website persisted downloads config/generated index now point to0.1.8. Python9/9,
  Node7/7, JS syntax and diff checks pass. Atomic release directory:
  `/var/www/arclink/releases/20261201T080211Z-v0.1.8-website`.
  Prior0.1.7 website retained for rollback. Public index bytes and all static
  files match local source; index SHA256:
  `98c47ea3a88f9966231e66d5ba2f7ae269990b0ffcb941b73b5aead42db7b9e0`.
  Public version/links, same-origin latest exact R2/no-store, HTTP301,
  missing404/no-store and both DMG lengths/cache pass.
  Report: `/private/tmp/arclink-018-website-evidence/report.json`.
- Local sequential64KiB first/repeat TTFB: GitHub2.636/4.352s;
  R2 1.408/1.131s. These are current-network observations, not cellular or
  cold-cache benchmarks, and do not establish universal speed improvement.
- All0.1.8 publication gates complete. Intel native runtime/install and normal
  user UI restart flow were not exercised; ad-hoc signing is not notarization.
  Parent relay task remains active for iPhone re-scan/cellular acceptance.
