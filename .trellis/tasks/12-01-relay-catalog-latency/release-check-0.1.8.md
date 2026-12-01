# ArcLink 0.1.8 release review

Worktree: `/private/tmp/arclink-release-0.1.8`. Source frozen after the checks below. Reviewer made no commits and did not modify original `/Users/mac/mac-dev` sources or running applications.

## Findings fixed

- Console tabs now own device, project and thread IDs. Browsing another Mac does not retarget an existing tab's snapshot, history, send, stop or approval operations. Device removal closes only its tabs. Project reads are fenced against the previous device's selected project.
- ConsoleChat publishes title/status through current callback refs, so parent updates do not restart synchronization or erase drafts. Hidden tabs stay mounted, retain drafts/pending outcomes and continue independent synchronization. Each device permits at most four open tabs; existing tabs remain selectable at capacity, and closing one frees capacity.
- Initial snapshot errors are visible with retry. Late history and operation failures are generation-fenced. Late subscription cleanup from 0.1.7 remains intact; subscription rejection now displays an error.
- Pairing no longer attaches a disabled private relay's saved key to an advertised home relay. Enabled configuration remains authoritative for URL and key; disabled fallback advertises only the actual home URL without credentials.
- Network updates canonicalize origins. A saved credential may be retained with `access_key: null` only at its original origin. Changing origin while implicitly retaining a saved key returns `relay_key_required` before persistence. Explicit new keys remain accepted; the existing administrative empty-string clear behavior remains accepted. When no prior key exists, changing to a keyless public relay remains allowed.
- Relay settings show read progress and read failures, disable saving until successful load, permit explicit read retry, freeze editable controls during saving, and clear the typed key after success. Keys are never returned to the UI or logged. Existing live apply preserves endpoint identity and does not restart the app or agents.
- Notes now describe the four-tab limit and same-origin key retention. Original default candidate IP, manual relay UI and development preview additions remain; 0.1.7 persistence, pairing deadlines and update cleanup fixes are retained.

## Verification

- Frontend: 68 tests passed across 11 files, including owner isolation, draft retention, stable sync count, stop/approval targeting, history/error isolation, tab capacity and relay read/save behavior.
- TypeScript and Vite production build: pass.
- Rust desktop library: 25 tests passed, including two new invitation/origin credential regressions.
- Shared Rust client library: 21 tests passed. Exact count confirmed from the compiled test executable listing.
- Bridge network library: 6 tests passed.
- Clippy for desktop/client/network libraries: pass with existing nonblocking warnings.
- Changed Rust files rustfmt check and git diff --check: pass.
- Production output contains no preview chunk or controller preview fixture identifiers/text; preview remains behind `import.meta.env.DEV` and preview mutations reject.

## Findings not fixed / verification limits

- Existing unused controller members and preexisting agentd/lib style warnings remain; no unrelated cleanup.
- Release scripts/workflow verification is owned by main; public 0.1.8 artifact signatures, distribution and native installation require post-publication verification.
- Unit/build results do not establish real iPhone cellular performance or interactive native UI acceptance.

No remaining release-blocking finding in the reviewed changes.
