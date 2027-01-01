# iPad dashboard audit: sharing, permission and large canvases

## The symptom

An iPad virtual screen did not appear on the desktop, large iPad presets could not render or answer taps, and dashboard
control could leak between screens. Independent read-only audits on 2026-12-31 also found same-origin data loss and
several persistence defects outside the new presets.

## Original causes confirmed

- Virtual screens were browser-local records under `esp-screens.virtual-screens`. Each browser appended only its own
  records, so another device could not see them.
- Browser writes generated fresh revisions and replaced whole arrays. Two editors could overwrite each other, and a
  stale tab could erase a newly created screen.
- The TypeScript canvas side limit was raised to 3072 for iPad presets, but the native renderer and Python preview
  handlers retained 2560. Native probes rejected 2732x2048 and 2752x2064, and tap reproduction returned
  `Invalid preview shape`.
- Dashboard control was not reset on an address change. A late confirmation could enable control on the new screen.
- Queued taps read permission when their turn began, not when the finger tapped, and disposal was checked only after
  the POST.
- The 6 Mi-pixel cap rejected a previously valid 2560x2560 saved screen, hiding it from inventory.
- Immediate dashboard navigation did not await the unsaved-work confirmation. Creation could happen before the answer.
- Live inventory could arrive before the full response without setting CSRF, and the dashboard could mount before the
  initial inventory had loaded.

## Fixed and verified locally on 2026-12-31, not deployed

### Shared virtual screens

- The add-on now has durable virtual metadata in `virtual-screens.json` and page documents in
  `virtual-layouts.json`, with revision-checked create, rename, delete, layout, workspace and migration APIs.
- Virtual records are included in editor inventory but excluded from physical `ScreenView.fill()`, firmware delivery,
  ESPHome profiles, hardware settings and Home Assistant device actions.
- Board-backed rendering metadata and grid bounds come from the add-on's `boards.json`, not from browser-supplied
  catalogue fields. Custom canvases retain the shared validator's bounds.
- Existing page documents are compiled before entity validation, so a second save with tiles works. Adapted source
  grids are preserved during migration when the board allows them.
- Browser-local records migrate once through a shared flight. Cleanup removes only the exact uploaded snapshot. A newer
  local edit, malformed record, or different server record remains local. Equivalent duplicates are recognized;
  permanent conflicts are not retried, while transient failures may be retried.
- Refresh and live arrivals are sequenced so an older response cannot overwrite newer inventory or mark a newer
  successful connection offline. The first inventory answer loads before legacy migration starts; conversion and upload
  have finite waits, so a stuck or failed old record cannot hold the loading page or mark the add-on offline.
  Creation keeps the current draft if the add-on refuses it. Virtual removal is serialized and rename refreshes authoritative state.
- Physical-only icon, inspection, Layoutbot, report and settings requests are guarded for virtual screens, including
  direct routes.

### Preview ownership and actions

- Editor-preview revisions include screen id, glass shape and plugin context. Physical delivery revisions are unchanged.
- Every cached preview records its owner and context. Unknown, evicted, mismatched-screen or changed-shape revisions
  are rejected instead of falling back to the latest compiled layout.
- Compile, tap and image requests carry the screen id. Every direct action still requires Home Assistant's offered-action
  validation for its target. Owner and revision checks happen before any action, so a stale or borrowed preview cannot
  select another layout or authorize an event action from it.
- Regression tests prove identical layouts on different screens get independent revisions and stale actions make no
  Home Assistant call.

### Editor and dashboard safety

- Dashboard control resets on address changes; late confirmation applies only to the same address. Tap permission is
  captured at tap time and disposed previews drop queued taps before sending.
- Workspace edits made during a layout save are preserved. Workspace 409 responses preserve local positions and enter
  the explicit reload/keep conflict flow.
- The dashboard firmware key includes saved revision, grid, board and display fields. Overlapping wake-lock requests
  keep only the latest sentinel and release stale ones.
- Previously valid large saved canvases remain readable. New and edited canvases use the shared side and area limits.
- Reported on 2027-01-01: choosing a Tessera dashboard in Home Assistant's frame opened Lovelace instead. The editor mirrored its `#/dashboard/...` route into the outer window, whose dashboard hash belongs to Home Assistant. Dashboard routes now remain in the ingress page and reload from tab storage without reading that outer hash; ordinary editor route mirroring is unchanged.
- Standalone dashboard links preserve the ingress root instead of copying Home Assistant's outer route. The dedicated
  `/dashboards/` page has its own small non-Vue entry and shows only dashboard buttons, without Home Assistant's interface
  or the editor's background work. The editor launcher copies that direct address and offers local QR codes. Virtual dashboards fill the screen with the same floating header standing back after six seconds and the same
  explicit device-control confirmation as physical dashboards. Existing and new virtual screens share the clean presentation, without a metadata migration.

## Verification completed

- Frontend: 196 files, 1,864 tests passed before the final migration-timeout edit. After that edit, the focused inventory
  and shared-store run passed 70 tests, and both vue-tsc checks passed. The final production build also passed.
- Frontend lint and both vue-tsc checks pass. Two existing `vue/one-component-per-file` warnings remain in
  `tests/components.spec.ts`.
- Focused backend run: 162 tests and 43 subtests passed across virtual registry/API, preview questions, editor live,
  page delivery, page API, layout store, app image and function length suites.
- The dashboard launcher and native-presentation change passed its focused frontend tests and both vue-tsc checks.
  No broad suite was run for this change.
- Additional focused runs covered configured-action validation, stale-action rejection, migration concurrency,
  workspace conflicts, virtual removal, dashboard revision remounts and wake-lock races.
- Native large-canvas tests cover 12 preset orientations and over-cap refusal. The final native rebuild, full native
  test script, large-canvas test, production web build, and renderer manifest freshness check all passed.
- Recovery on 2027-01-01 found no uncommitted work after the standalone asset-path commit. Its page asset regression now
  resolves and requests every script and stylesheet from /dashboards/, so the former ./-relative paths fail with 404.
  The full frontend suite passed 199 files and 1,874 tests; lint, both type checks and the production build passed, and
  the build left the committed static assets unchanged. Five page asset tests and 67 related backend tests passed in an
  isolated Python environment with current dependencies, not the pinned add-on image. Nothing was pushed, deployed or
  tested on a physical iPad.

The shared-screen commit was deployed to the test add-on, but its authenticated browser flow remains unverified.
No physical iPad or Safari test has been performed. Node heap measurements are not peak browser memory measurements and do not prove safety on an old iPad.

## Still open

### Real-device and browser validation

- Render, tap, picture and fallback-draw every advertised preset on a real iPad, especially the largest canvases and an
  older Safari. Measure actual browser memory and responsiveness. A passing native probe is not hardware acceptance.
- Reproduce a cold dashboard with delayed full inventory and early SSE in a real browser. Check dashboard chrome hit
  areas over the firmware top bar and wake-lock behavior on the target Safari version.
- Complete an end-to-end test with two real browser clients against the add-on: create on one, edit on the other,
  migrate an older local record, resolve a conflict, and restart the add-on.

### Virtual orientation

- Board-backed virtual grids are derived from the catalogue, but rotation controls are hidden for virtual screens.
  Rotation needs an atomic metadata-and-layout adaptation with revision checks before it can be offered safely.

### Separate persistence defects not addressed here

- Inbox rename migrates layouts and selected delivery state but not plugin, sound or board-step records; old-ID records
  can be orphaned and survive removal (`manager/pairing.py`).
- Retired entity validation uses a global old-ID set, allowing a retired entity to move or be duplicated contrary to
  the stated rule (`page_service.py` `Saving.check_entities()`).
- Screen removal is not linearized with in-flight delivery. Legacy delivery can write state after cleanup, and failure
  backoff is not cleared (`manager/pairing.py`, `manager/delivery.py`).
- `Manager.memory()` looks up the raw inbox rather than resolving aliases.

These require separate focused fixes and regressions. They are not claimed as fixed by the shared-screen work.

## Pointers

`web/src/stores/inventory.ts`, `web/src/stores/document.ts`, `web/src/stores/session.ts`,
`web/src/components/DashboardView.vue`, `web/src/components/FirmwarePreview.vue`,
`web/src/composables/useWalk.ts`, `web/src/model/preview.ts`, `web/wasm/firmware_preview.cpp`,
`screen_manager/app/virtual_screens.py`, `screen_manager/app/virtual_views.py`,
`screen_manager/app/routes/virtual_screens.py`, `screen_manager/app/manager/previews.py`,
`screen_manager/app/manager/grids.py`, `screen_manager/app/manager/pairing.py`,
`screen_manager/app/page_service.py`, `screen_manager/app/page_delivery.py`,
`screen_manager/app/routes/preview.py`, `screen_manager/app/preview_questions.py`,
`screen_manager/app/preview_images.py`, `screen_manager/app/face_drawer.py`.
