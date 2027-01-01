<script setup lang="ts">
// A screen as a live dashboard in this browser (docs/PAGES.md "The dashboard"): its saved layout on the whole page, the
// firmware's own drawing (FirmwarePreview `walk`), every tap, hold and swipe doing what it does on the glass, and what a
// tap asks of Home Assistant done for real only after "Taps control devices" is explicitly switched on. Made for a tablet, an iPad
// above all: the address (#/dashboard/<id>) can be kept, opened in a tab without the editor around it, and added to the
// Home Screen. The editor keeps its place and its draft: this is the layout as it is saved, not as it is being edited.
import { useDocumentVisibility, useTimeoutFn } from "@vueuse/core";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { askConfirm } from "../composables/useConfirm";
import { glassOf } from "../composables/useScreenGlass";
import { t } from "../i18n";
import { glassColours } from "../model/glass-colours";
import { dashboardLink } from "../model/dashboard-links";
import { useInventoryStore } from "../stores/inventory";
import { useSessionStore } from "../stores/session";
import { useUiStore } from "../stores/ui";
import { useWhoDrawsStore } from "../stores/who-draws";
import ConnectionBar from "./ConnectionBar.vue";
import FirmwarePreview from "./FirmwarePreview.vue";
import Icon from "./ui/Icon.vue";

const ui = useUiStore(), inv = useInventoryStore(), session = useSessionStore(), who = useWhoDrawsStore();
const screen = computed(() => inv.inventory.screens.find((s) => s.id === ui.dashboardScreen));
// The layout as it is saved, on the grid it was saved with: the dashboard shows the screen, not the draft.
const document = computed(() => (screen.value?.page_document?.format === "pages-v2" ? screen.value.page_document : null));
const glass = computed(() => (screen.value && document.value ? glassOf(screen.value, document.value.sourceGrid) : null));
// Nothing at home changes until the person asks for it here, as in the Preview. It is off on every visit, and is not
// kept in the browser: a kept address opened by somebody else must not inherit a choice to control devices. Entering
// full screen on the tablet is that ask: it turns control on for this visit.
const control = ref(false);
async function toggleControl() {
  if (control.value) { control.value = false; stir(); return; }
  const addressed = ui.dashboardScreen;
  const yes = await askConfirm(t("editor.dashboard.control_question"), {
    confirm: t("editor.dashboard.control_enable"), detail: t("editor.dashboard.control_detail"),
  });
  // The address may change while the confirmation is open. Permission belongs to the screen it was given for,
  // never to whichever dashboard happens to be open when the answer arrives.
  if (addressed === ui.dashboardScreen) control.value = yes;
  stir();
}
const native = computed(() => screen.value?.virtual === true);
// A virtual screen is a browser canvas, but it is still a dashboard: taps can control Home Assistant when enabled.
const walk = computed(() => ({ control: control.value }));

// Full screen on an iPad dashboard: the browser's Fullscreen API when it has one, otherwise the same full-page mode
// without browser chrome. Entering it is the tablet's "this is my display" gesture, so it enables device control and
// hides the floating controls; a double tap brings the control menu back. The connection bar and the screen's own name,
// "Virtual preview" and "Look only" labels stay out of the way.
const dashboard = ref<HTMLElement | null>(null), fullscreen = ref(false), apiFullscreen = ref(false), menuOpen = ref(false);
type FullscreenDocument = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => Promise<void> | void };
type FullscreenElement = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
const fullscreenElement = () => (window.document as FullscreenDocument).fullscreenElement ?? (window.document as FullscreenDocument).webkitFullscreenElement ?? null;
let lastTapAt = 0, lastTapX = 0, lastTapY = 0;
function enterFullscreenState() { fullscreen.value = true; menuOpen.value = false; control.value = true; lastTapAt = 0; }
function leaveFullscreenState() { fullscreen.value = false; apiFullscreen.value = false; menuOpen.value = false; lastTapAt = 0; }
function syncFullscreen() {
  if (dashboard.value && fullscreenElement() === dashboard.value) { enterFullscreenState(); apiFullscreen.value = true; }
  else if (apiFullscreen.value) leaveFullscreenState();
}
async function toggleFullscreen() {
  stir();
  if (fullscreen.value) {
    leaveFullscreenState();
    try {
      const doc = window.document as FullscreenDocument;
      if (doc.fullscreenElement && doc.exitFullscreen) await doc.exitFullscreen();
      else if (doc.webkitFullscreenElement) await doc.webkitExitFullscreen?.();
    } catch { /* the page already left full screen */ }
    return;
  }
  enterFullscreenState();
  const element = dashboard.value as FullscreenElement | null;
  const request = element?.requestFullscreen ?? element?.webkitRequestFullscreen;
  if (!request) return;
  try {
    await request.call(element);
    apiFullscreen.value = fullscreenElement() === element;
  } catch { apiFullscreen.value = false; /* no element full screen here: the CSS full-page mode still stands */ }
}
function dashboardTap(event: MouseEvent) {
  stir();
  if (!fullscreen.value) return;
  const target = event.target as Element | null;
  if (target?.closest?.(".dashboard-head")) return;
  if (menuOpen.value) { menuOpen.value = false; lastTapAt = 0; return; }
  if (!target?.closest?.(".dashboard-glass")) return;
  const now = Date.now(), near = Math.abs(event.clientX - lastTapX) <= 24 && Math.abs(event.clientY - lastTapY) <= 24;
  if (now - lastTapAt <= 350 && near) { menuOpen.value = true; lastTapAt = 0; }
  else { lastTapAt = now; lastTapX = event.clientX; lastTapY = event.clientY; }
}
function closeMenu(event: KeyboardEvent) { if (event.key === "Escape" && fullscreen.value && menuOpen.value) { event.stopImmediatePropagation(); menuOpen.value = false; } }
function escapeFullscreen(event: KeyboardEvent) { if (event.key === "Escape" && fullscreen.value) void toggleFullscreen(); }
const ready = ref(false), failed = ref(""), round = ref(0);
// Another screen in the same component starts with a clean slate, not the last screen's error or first frame.
watch(() => ui.dashboardScreen, () => { control.value = fullscreen.value; menuOpen.value = false; ready.value = false; failed.value = ""; note.value = ""; round.value += 1; });
// Its own pixels where the page has room for them, whole where it has not: the glass fills the page, letterboxed.
const width = computed(() => {
  if (!glass.value) return "";
  if (fullscreen.value) return `min(100vw, calc(100dvh * ${glass.value.width / glass.value.height}))`;
  if (native.value) {
    const ratio = glass.value.width / glass.value.height;
    return `min(calc(100vw - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px)), calc((100dvh - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px)) * ${ratio}))`;
  }
  return `min(100vw, calc(100dvh * ${glass.value.width / glass.value.height}))`;
});
const colours = computed(() => (glass.value ? glassColours(glass.value.dark, glass.value.inks) : {}));
// In a frame (Home Assistant's ingress): a tab of its own gives the dashboard the whole glass, and the Home Screen keeps it.
const framed = (() => { try { return window.top !== window; } catch { return true; } })();
const openOwn = () => { if (screen.value) window.open(dashboardLink(screen.value), "_blank", "noopener"); };
const leave = () => { void ui.go(""); };
const openEditor = () => { if (screen.value) void session.select(screen.value.id); };
function retry() { failed.value = ""; ready.value = false; round.value += 1; }

// What is said of the last tap, for as long as it takes to read.
const note = ref(""), quiet = useTimeoutFn(() => { note.value = ""; }, 5000, { immediate: false });
function say(text: string) { note.value = text; quiet.start(); }

// The chrome stands back while nobody touches the page: a dashboard left on a wall shows the glass alone. Any touch
// brings it back; it never goes so far that its keys cannot be pressed.
const lively = ref(true), fade = useTimeoutFn(() => { lively.value = false; }, 6000, { immediate: false });
function stir() { lively.value = true; fade.start(); }

// A dashboard stays awake while it is looked at (the Screen Wake Lock API, Safari 16.4+): a browser without it, or one
// that refuses, keeps the dashboard as it is. The lock lets go by itself when the page hides, and is asked again on return.
type Sentinel = { release(): Promise<void> };
let lock: Sentinel | null = null, lockWanted = false, lockFlight = 0;
const seen = useDocumentVisibility();
async function keepAwake() {
  const wakeLock = (navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<Sentinel> } }).wakeLock;
  if (!wakeLock || seen.value === "hidden") return;
  const flight = ++lockFlight;
  lockWanted = true;
  try {
    const next = await wakeLock.request("screen");
    if (lockWanted && flight === lockFlight) {
      const previous = lock;
      lock = next;
      if (previous && previous !== next) await previous.release().catch(() => {});
    } else await next.release();
  } catch { if (flight === lockFlight) { lock = null; lockWanted = false; } }
}
watch(seen, (now) => {
  if (now === "hidden") { lockWanted = false; lockFlight++; void lock?.release().catch(() => {}); lock = null; }
  else void keepAwake();
});
onMounted(() => {
  stir(); void keepAwake();
  window.document.addEventListener("fullscreenchange", syncFullscreen);
  window.document.addEventListener("webkitfullscreenchange", syncFullscreen);
  window.document.addEventListener("keydown", closeMenu, true);
  window.document.addEventListener("keydown", escapeFullscreen);
});
onBeforeUnmount(() => {
  lockWanted = false; lockFlight++; void lock?.release().catch(() => {}); lock = null;
  window.document.removeEventListener("fullscreenchange", syncFullscreen);
  window.document.removeEventListener("webkitfullscreenchange", syncFullscreen);
  window.document.removeEventListener("keydown", closeMenu, true);
  window.document.removeEventListener("keydown", escapeFullscreen);
  if (fullscreen.value) void toggleFullscreen();
});
</script>

<template>
  <div ref="dashboard" class="dashboard" :class="{ native: native, fullscreen: fullscreen }" :style="colours" @pointerdown="stir" @click="dashboardTap">
    <ConnectionBar v-if="!fullscreen" class="dashboard-conn" />
    <!-- The glass itself, as the screen's own firmware draws it, under a finger as on the panel. -->
    <template v-if="inv.loaded && screen && document && glass && who.able && !failed">
      <div class="dashboard-glass" :style="{ width, aspectRatio: `${glass.width} / ${glass.height}` }">
        <FirmwarePreview :key="`${screen.id}:${document.revision}:${glass.width}x${glass.height}:${glass.columns}x${glass.rows}:${glass.board}:${glass.inks}:${glass.dark}:${round}`"
          :glass="glass" :layout="document.layout" :walk="walk"
          @ready="ready = true" @held="say(t('editor.preview.held'))" @refusal="(message) => say(t('editor.preview.action_error', { message }))"
          @failed="(message, final) => { if (final) failed = message; else say(message); }" />
        <span v-if="!ready" class="dashboard-wait" role="status"><span class="spin" aria-hidden="true"></span>{{ t("editor.preview.drawing") }}</span>
      </div>
      <p v-if="note" class="dashboard-note" role="status">{{ note }}</p>
    </template>
    <!-- What cannot run: said once, with the way out. -->
    <div v-else class="dashboard-panel" role="status">
      <template v-if="!inv.loaded">
        <span v-if="inv.reachable" class="spin" aria-hidden="true"></span>
        <Icon v-else name="wifi-off" />
        <p>{{ t(inv.reachable ? "editor.dashboard.loading" : "editor.dashboard.load_failed") }}</p>
        <button type="button" class="btn primary" id="dashboard-load-retry" @click="void inv.refresh()">{{ t("editor.dashboard.retry") }}</button>
      </template>
      <template v-else-if="!screen">
        <Icon name="alert-circle-outline" /><p>{{ t("editor.dashboard.unknown") }}</p>
        <button type="button" class="btn" @click="leave">{{ t("editor.dashboard.back") }}</button>
      </template>
      <template v-else-if="!document">
        <Icon name="information-outline" /><p>{{ t("editor.dashboard.no_layout") }}</p>
        <span class="dashboard-panel-keys">
          <button type="button" class="btn primary" @click="openEditor">{{ t("editor.dashboard.open_editor") }}</button>
          <button type="button" class="btn" @click="leave">{{ t("editor.dashboard.back") }}</button>
        </span>
      </template>
      <template v-else-if="!who.able">
        <Icon name="alert-circle-outline" /><p>{{ t("editor.dashboard.no_wasm") }}</p>
        <button type="button" class="btn" @click="leave">{{ t("editor.dashboard.back") }}</button>
      </template>
      <template v-else-if="!glass">
        <Icon name="alert-circle-outline" /><p>{{ t("editor.dashboard.no_glass") }}</p>
        <button type="button" class="btn" @click="leave">{{ t("editor.dashboard.back") }}</button>
      </template>
      <template v-else>
        <Icon name="alert-circle-outline" /><p><b>{{ t("editor.preview.loading.failed") }}</b> {{ failed }}</p>
        <span class="dashboard-panel-keys">
          <button type="button" class="btn primary" id="dashboard-retry" @click="retry">{{ t("editor.dashboard.retry") }}</button>
          <button type="button" class="btn" @click="leave">{{ t("editor.dashboard.back") }}</button>
        </span>
      </template>
    </div>
    <!-- The controls stay reachable in full screen when nothing can be drawn either, so it is never a trap. -->
    <header v-if="inv.loaded && screen && (!fullscreen || menuOpen || failed || !document || !glass || !who.able)" class="dashboard-head" :class="{ idle: !lively, alone: fullscreen }" @pointerenter="stir">
      <span v-if="!fullscreen" class="dashboard-name">{{ screen.name }}<small v-if="screen.virtual">{{ t("editor.preview.virtual") }}</small><small v-if="!control" class="look-only">{{ t("editor.dashboard.look_only") }}</small></span>
      <span class="dashboard-keys">
        <button v-if="native" type="button" class="dashboard-key" :class="{ on: fullscreen }" id="dashboard-fullscreen" :aria-pressed="fullscreen"
          :title="t(fullscreen ? 'editor.dashboard.exit_fullscreen' : 'editor.dashboard.fullscreen')" :aria-label="t(fullscreen ? 'editor.dashboard.exit_fullscreen' : 'editor.dashboard.fullscreen')" @click="void toggleFullscreen()"><Icon name="resize" /></button>
        <button type="button" class="dashboard-key" :class="{ on: control }" id="dashboard-control" :aria-pressed="control"
          :title="t('editor.preview.control')" :aria-label="t('editor.preview.control')" @click="void toggleControl()"><Icon name="gesture-tap" /></button>
        <button v-if="framed" type="button" class="dashboard-key" id="dashboard-own-tab" :title="t('editor.dashboard.own_tab')" :aria-label="t('editor.dashboard.own_tab')" @click="openOwn"><Icon name="open-in-new" /></button>
        <button type="button" class="dashboard-key" id="dashboard-exit" :title="t('editor.dashboard.exit')" :aria-label="t('editor.dashboard.exit')" @click="leave"><Icon name="close" /></button>
      </span>
    </header>
  </div>
</template>

<style scoped>
/* The whole page is the glass's ground: nothing scrolls, nothing is selected, and a swipe belongs to the screen. */
.dashboard { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; overflow: hidden;
  background: var(--glass-page); overscroll-behavior: none; touch-action: manipulation; user-select: none; -webkit-user-select: none; }
.dashboard-conn { position: absolute; top: 0; left: 0; right: 0; z-index: 3; }
.dashboard-glass { position: relative; line-height: 0; }
.dashboard-glass :deep(canvas) { display: block; width: 100%; height: auto; }
.dashboard-glass :deep(.firmware-preview) { border-radius: 0; }
.dashboard-wait { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 10px; color: var(--glass-ink); background: var(--glass-page); font-size: 14px; line-height: 1.4; }
/* The chrome: small, in the corners, out of the glass's way; it stands back while nobody touches the page. */
.dashboard-head { position: absolute; top: 0; left: 0; right: 0; z-index: 2; display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: calc(8px + env(safe-area-inset-top, 0px)) calc(10px + env(safe-area-inset-right, 0px)) 8px calc(12px + env(safe-area-inset-left, 0px));
  transition: opacity 0.6s ease; pointer-events: none; }
.dashboard-head.idle { opacity: 0.12; }
.dashboard-head > * { pointer-events: auto; }
.dashboard-name { display: flex; align-items: baseline; gap: 8px; min-width: 0; font-size: 13px; font-weight: 600; color: var(--glass-ink);
  text-shadow: 0 1px 3px var(--shadow); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.dashboard-name small { font-size: 11.5px; font-weight: 400; color: var(--glass-ink-soft); }
.dashboard-name .look-only { color: var(--warn); }
.dashboard-keys { display: flex; gap: 6px; flex: none; }
.dashboard-key { display: grid; place-items: center; width: 34px; height: 34px; border: none; border-radius: 50%; cursor: pointer;
  background: var(--dim); color: var(--glass-ink); font-size: 17px; }
.dashboard-key:hover { background: var(--line-strong); }
.dashboard-key.on { background: var(--accent); color: var(--accent-ink); }
.dashboard-note { position: absolute; bottom: calc(12px + env(safe-area-inset-bottom, 0px)); left: 50%; translate: -50% 0; z-index: 2; margin: 0;
  max-width: min(92vw, 560px); padding: 8px 14px; border-radius: 10px; background: var(--surface); color: var(--ink); font-size: 13px; line-height: 1.4; text-align: center; }
.dashboard-panel { display: grid; justify-items: center; gap: 14px; max-width: 460px; margin: 24px; padding: 28px; border-radius: 16px;
  background: var(--surface); color: var(--ink); font-size: 14px; line-height: 1.5; text-align: center; box-shadow: var(--shadow); }
.dashboard-panel .ui-icon { font-size: 28px; color: var(--muted); }
.dashboard-panel p { margin: 0; }
.dashboard-panel-keys { display: flex; gap: 10px; flex-wrap: wrap; justify-content: center; }
.dashboard.native { padding: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px); }
.dashboard.native .dashboard-glass { max-width: 100%; max-height: 100%; }
.dashboard.native .dashboard-glass :deep(canvas) { max-width: 100%; max-height: 100%; }
.dashboard.fullscreen { padding: 0; }
.dashboard.fullscreen .dashboard-glass { max-width: 100vw; max-height: 100dvh; }
.dashboard-head.alone { justify-content: flex-end; }
@media (prefers-reduced-motion: reduce) { .dashboard-head { transition: none; } }
</style>
