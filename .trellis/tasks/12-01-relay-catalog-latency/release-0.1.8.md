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
