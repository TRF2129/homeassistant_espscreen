// What the add-on says: its inventory of screens, Home Assistant's entities and the catalogues the editor draws with
// (api/inventory), read in full and polled light, and followed over the live stream (api/events); whether the add-on can
// be reached and Home Assistant is connected; the editor's features it turns on; and the preview screens this browser
// keeps beside the add-on's screens. What follows from a new inventory is not this store's to say: whoever follows it
// (onArrival, the session) is told, so the inventory never reaches into the draft, the builds or the settings.
import { useEventListener } from "@vueuse/core";
import { defineStore } from "pinia";
import { computed, effectScope, onScopeDispose, ref } from "vue";
import { ApiError, getJson, send, setCsrf } from "../api";
import { editorLanguage, t } from "../i18n";
import { previewGrids, usablePreview, validPreviewShape, type PreviewProfile } from "../model/preview";
import { answered } from "../model/within";
import { sizesOn } from "../model/sizes";
import { slug } from "../model/slug";
import { readStored, writeStored } from "../storage";
import renderer from "../wasm/renderer.json";
import type { BuildServerView, Inventory, PageDocument, Screen, ScreenShape } from "../types";
import { lookups } from "./lookup";
import { useUiStore } from "./ui";

const VIRTUAL_SCREENS_KEY = "esp-screens.virtual-screens";
const MIGRATION_ATTEMPTS_KEY = "esp-screens.virtual-screens.migration-attempts";
// The browser opens a broken stream again by itself, but one it gave up on (CLOSED: ingress answered 502 while the add-on
// restarted) stays closed: a new stream is opened instead, a little later each time, and the polls stand in meanwhile; a
// stream that opens starts the count again.
export const RECONNECT_MS = [1000, 2000, 5000, 10000, 30000];
// The whole catalogue again every five minutes; a light poll carries only the screens and the update status.
export const FULL_REFRESH_MS = 300000;
// How often the inventory is polled: rarely while the stream is open and the add-on answers, every three seconds while
// something builds (or the add-on updates), every ten otherwise.
export const POLL_MS = { live: 60000, busy: 3000, down: 10000 };
// The add-on says something on the stream every three seconds, a ping when nothing changed (routes/inventory.py events): a stream
// that spoke and has been silent this long is dead though the browser still counts it open, as one a phone kept through
// hours in the background, and a new one is opened in its place.
export const SILENT_MS = 20000;
// An old record is optional startup work. Its legacy conversion and upload get a finite wait each, so one stuck
// request cannot occupy the migration path forever or hold a browser connection open behind the editor.
export const MIGRATION_WAIT = 30000;

export type Live = { busy?: () => boolean };

export const useInventoryStore = defineStore("inventory", () => {
  const ui = useUiStore();

  const inventory = ref<Inventory>({ screens: [], entities: [] } as Inventory);
  // Whether the add-on answered the last request for its inventory, and whether it is connected to Home Assistant.
  const reachable = ref(true);
  // Whether the inventory has been read once (refresh): the live stream can bring screens before that answer, which also
  // brings the token every write needs (api.ts setCsrf), so what opens a screen at the start waits for this.
  const loaded = ref(false);
  const connected = computed(() => Boolean(inventory.value.connected));
  // The editor's features the add-on turns on (UI experiments, opt-in; saved documents and device support stay independent).
  const tallerTilesEnabled = computed(() => inventory.value.editor_features?.tall_tiles === true);
  // Plugins are on in the dev app (editor_features.plugins, docs/PLUGINS.md) and in `npm run dev`: a person with a released
  // add-on never sees the page or the tab. The add-on takes plugin tiles and items only then.
  const pluginsEnabled = computed(() => import.meta.env.DEV || inventory.value.editor_features?.plugins === true);
  // An entity by its id, the first one of that id as the list has it: a card asks for its own many times as it is drawn,
  // where looking through the whole list each time took long on a page of many tiles.
  const entityIndex = computed(() => {
    const index = new Map<string, Inventory["entities"][number]>();
    for (const entity of inventory.value.entities) if (!index.has(entity.id)) index.set(entity.id, entity);
    return index;
  });
  const entityOf = (id: string) => entityIndex.value.get(id);

  // ---- Shared virtual screens: server inventory is authoritative; local records remain only until migration ----
  let migrationFlight: Promise<Screen[]> | null = null;
  let migrationAttempts = new Set<string>();
  // A fingerprint is the id, the name and the document revision, never the whole layout: attempts live in localStorage.
  const fingerprint = (screen: Screen) => {
    const document = screen.page_document;
    return `${screen.id}:${screen.name || ""}:${document?.format === "pages-v2" ? document.revision : ""}:${JSON.stringify(screen.shape || {})}`;
  };
  try {
    const kept = JSON.parse(readStored(MIGRATION_ATTEMPTS_KEY) || "[]");
    if (Array.isArray(kept)) migrationAttempts = new Set(kept.filter((id) => typeof id === "string"));
  } catch { /* a blocked store simply starts without remembered attempts */ }
  function rememberAttempt(id: string) {
    migrationAttempts.add(id);
    const live = new Set(storedVirtualScreens().map((screen) => screen.id));
    for (const value of migrationAttempts) {
      const screenId = value.split(":", 1)[0];
      if (screenId && !live.has(screenId)) migrationAttempts.delete(value);
    }
    // Keep the stored list bounded even for a browser that somehow accumulated many attempts.
    const kept = [...migrationAttempts].slice(-200);
    migrationAttempts = new Set(kept);
    writeStored(MIGRATION_ATTEMPTS_KEY, JSON.stringify(kept));
  }
  function migrationCandidates() {
    const stored = storedVirtualScreens();
    const usable = stored.filter((screen) => usablePreview(screen, pluginsEnabled.value));
    const skipped = stored.filter((screen) => !usable.includes(screen) && !migrationAttempts.has(fingerprint(screen)))
      .map((screen) => screen.name || "?");
    const screens = usable.filter((screen) => !migrationAttempts.has(fingerprint(screen))).map((screen): Screen => ({
      ...screen, firmware: renderer.firmware, firmware_known: renderer.firmware,
      tile_sizes: sizesOn(screen.shape!), grids: previewGrids(screen.shape!, screen.orientation), page_capability: 'ready' }));
    return { screens, skipped };
  }
  function storedVirtualScreens(): Screen[] {
    try {
      const stored = JSON.parse(readStored(VIRTUAL_SCREENS_KEY) || "[]");
      return Array.isArray(stored) ? stored.filter((screen) => screen?.virtual && typeof screen.id === "string") : [];
    } catch { return []; }
  }
  function durableShape(shape: ScreenShape) {
    // An allowlist, not a denylist: board orientations also carry camera boxes, rotations and grid bounds which are
    // derived again by the add-on and are not durable metadata.
    return { width: shape.width, height: shape.height, columns: shape.columns, rows: shape.rows,
      ...(shape.dpi !== undefined ? { dpi: shape.dpi } : {}), ...(shape.look !== undefined ? { look: shape.look } : {}),
      ...(shape.board !== undefined ? { board: shape.board } : {}) };
  }
  function metadataOf(screen: Screen) {
    if (!screen.shape) throw new Error(t("editor.preview.invalid_shape"));
    const shape = durableShape(screen.shape);
    return { id: screen.id, name: screen.name, shape, board: screen.board || shape.board || "virtual720",
      orientation: screen.orientation || "landscape" };
  }
  function virtualMetadata(name: string, profile: PreviewProfile) {
    if (!name.trim() || !validPreviewShape(profile.shape)) throw new Error(t("editor.preview.invalid_shape"));
    const shape = durableShape(JSON.parse(JSON.stringify(profile.shape)));
    const random = new Uint32Array(2);
    crypto.getRandomValues(random);
    const id = "virtual." + (slug(name) || "preview") + "-" + Date.now().toString(36) + "-" +
      Array.from(random, (part) => part.toString(36)).join("-");
    return { id, name: name.trim(), shape, board: profile.board, orientation: profile.orientation };
  }
  async function createVirtualScreen(name: string, profile: PreviewProfile) {
    const metadata = virtualMetadata(name, profile);
    const created = await send<Screen>("virtual-screens", "POST", { metadata });
    inventory.value.screens.push(created);
    return created;
  }
  function migrateVirtualScreens(): Promise<Screen[]> {
    if (migrationFlight) return migrationFlight;
    migrationFlight = (async () => {
      const { screens: local, skipped } = migrationCandidates();
      const migrated: Screen[] = [];
      const uploaded = new Map<string, string>();
      for (const screen of local) {
        const snapshot = JSON.stringify(storedVirtualScreens().find((stored) => stored.id === screen.id) ?? screen);
        let submitted: Screen["page_document"] = screen.page_document;
        try {
          if (submitted?.format !== 'pages-v2') {
            const sourceGrid = { columns: screen.shape!.columns, rows: screen.shape!.rows };
            submitted = await answered(MIGRATION_WAIT, (signal) =>
              send<PageDocument>('firmware-preview/import', 'POST', { document: screen.layout, sourceGrid }, { signal }));
          }
          const created = await answered(MIGRATION_WAIT, (signal) =>
            send<Screen>('virtual-screens/migrate', 'POST', { metadata: metadataOf(screen), document: submitted }, { signal }));
          migrated.push(created);
          uploaded.set(screen.id, snapshot);
        } catch (error: any) {
          // A duplicate can be another tab's successful upload of this same record. Read it before deciding whether the
          // local copy is complete; a different server record remains a conflict and is never overwritten or retried.
          if (error instanceof ApiError && error.status === 409) {
            try {
              const existing = await getJson<Screen>(`virtual-screens/${encodeURIComponent(screen.id)}`, MIGRATION_WAIT);
              const current = existing.page_document;
              // The server projects the saved source grid into shape.columns/rows. Compare both records on that same
              // grid so an adapted local preview is not mistaken for a different server screen.
              const comparable = (record: Screen, page: Screen["page_document"]) => {
                const metadata = metadataOf(record);
                if (page?.format === 'pages-v2' && metadata.shape) {
                  metadata.shape = { ...metadata.shape, columns: page.sourceGrid.columns, rows: page.sourceGrid.rows };
                }
                return metadata;
              };
              const sameMetadata = JSON.stringify(comparable(existing, current)) === JSON.stringify(comparable(screen, submitted));
              const sameDocument = current?.format === 'pages-v2' && submitted?.format === 'pages-v2' &&
                JSON.stringify(current.layout) === JSON.stringify(submitted.layout) &&
                JSON.stringify(current.sourceGrid) === JSON.stringify(submitted.sourceGrid);
              if (sameMetadata && sameDocument) {
                migrated.push(existing);
                uploaded.set(screen.id, snapshot);
                continue;
              }
            } catch { /* the original conflict below is the useful answer */ }
          }
          // A rejected snapshot is not retried unchanged. Timeouts, rate limits and server failures may clear, so those
          // can be tried again on the next refresh rather than stranding the record for the browser session.
          if (error instanceof ApiError && error.status >= 400 && error.status < 500 &&
              ![408, 425, 429].includes(error.status)) {
            rememberAttempt(fingerprint(storedVirtualScreens().find((stored) => stored.id === screen.id) ?? screen));
          }
          ui.toast(error.message);
        }
      }
      if (skipped.length) {
        for (const screen of storedVirtualScreens()) {
          if (!usablePreview(screen, pluginsEnabled.value)) rememberAttempt(fingerprint(screen));
        }
        ui.toast(t("editor.preview.skipped", { names: skipped.join(", ") }));
      }
      if (uploaded.size) {
        // Remove only the exact snapshots uploaded. A newer local edit of the same id, or a record another tab added,
        // remains for explicit reconciliation. The backup is written before the remaining list is changed.
        const original = readStored(VIRTUAL_SCREENS_KEY) || "[]";
        let records: any[] = [];
        try { const parsed = JSON.parse(original); records = Array.isArray(parsed) ? parsed : []; } catch { /* kept in backup */ }
        const remaining = records.filter((screen) => uploaded.get(screen?.id) !== JSON.stringify(screen));
        if (!writeStored(VIRTUAL_SCREENS_KEY + '.pre-server', original) ||
            !writeStored(VIRTUAL_SCREENS_KEY, JSON.stringify(remaining))) ui.toast(t("editor.preview.not_kept"));
      }
      return migrated;
    })().finally(() => { migrationFlight = null; });
    return migrationFlight;
  }

  // Migration is not allowed to hold up the editor: a malformed or unreachable old record must not leave the whole
  // inventory on its loading page. The first full answer is applied first; migration then refreshes the authoritative
  // list itself. A later poll shares the same flight rather than starting another upload.
  function migrateInBackground() {
    if (migrationFlight) return;
    void migrateVirtualScreens().then(async (migrated) => {
      if (migrated.length) await refresh(false);
    }).catch((error: any) => {
      // Keep an unexpected migration failure local to migration. A later full refresh may retry it.
      ui.toast(error?.message || t("editor.api.failed"));
    });
  }

  // ---- A new inventory, and who follows it ----
  // Whoever follows it (the session) is told once each inventory has arrived, in full, light or from the stream.
  const followers = new Set<() => void>();
  function onArrival(follower: () => void) {
    followers.add(follower);
    return () => { followers.delete(follower); };
  }
  const arrived = () => { for (const follower of followers) follower(); };
  // Keep the existing object for a screen whose serialized view did not change, so dependents (previews, dashboards) do
  // not see a new screen identity on every live inventory or poll.
  function keepScreens(next: Screen[], previous: Screen[]): Screen[] {
    if (!previous.length) return next;
    const old = new Map(previous.map((screen) => [screen.id, screen]));
    return next.map((screen) => {
      const before = old.get(screen.id);
      if (!before) return screen;
      try { return JSON.stringify(before) === JSON.stringify(screen) ? before : screen; }
      catch { return screen; }
    });
  }
  // Two orderings, apart on purpose: `refreshSeq` orders full/light requests among themselves, `answerMark` counts every
  // inventory that arrived (a refresh answer or a live message) so an older failure cannot mark a newer connection
  // offline. A live message never cancels a full load of the catalogue: the full answer still lands, keeping the live
  // screens it overlapped.
  let fullSeq = 0, lightSeq = 0, answerMark = 0, pendingFull: number | undefined;
  async function refresh(full = true) {
    const asked = full ? ++fullSeq : ++lightSeq, before = answerMark, previousScreens = inventory.value.screens;
    try {
      const data = await getJson(full ? "inventory" : "inventory?light=1");
      // A full load is superseded only by another full load, never by a light poll; a light answer is dropped if
      // anything newer arrived while it was on its way (it carries no catalogue).
      if (full ? asked !== fullSeq : asked !== lightSeq || before !== answerMark) return;
      if (data.csrf) setCsrf(data.csrf);
      // A full answer that overlapped a live message keeps the live screens while taking the catalogue from the full answer.
      const liveScreens = full && before !== answerMark ? [...inventory.value.screens] : null;
      inventory.value = full ? data : { ...inventory.value, ...data };
      inventory.value.build_server = newerServer(data.build_server);
      inventory.value.screens = keepScreens(liveScreens ?? [...data.screens || []], previousScreens);
      reachable.value = true;
      answerMark++;
      if (full) {
        loaded.value = true;
        migrateInBackground();
      }
      arrived();
    } catch {
      if ((full ? asked === fullSeq : asked === lightSeq) && before === answerMark) reachable.value = false;
      // A full load that could not land gets another chance soon instead of waiting a poll interval.
      if (full && !loaded.value && !pendingFull) {
        pendingFull = window.setTimeout(() => { pendingFull = undefined; if (!loaded.value) void refresh(true); }, 1000);
      }
    }
  }
  function applyLive(data: Partial<Inventory>) {
    answerMark++;
    if (data.csrf) setCsrf(data.csrf);
    const previousScreens = inventory.value.screens;
    inventory.value = { ...inventory.value, ...data, build_server: newerServer(data.build_server) } as Inventory;
    inventory.value.screens = keepScreens([...(data.screens || previousScreens)], previousScreens);
    arrived();
  }

  // The build server's state goes by its own number (build_server/ `rev`): an answer that left the add-on before a live
  // message never puts an older state back over a newer one, and the stream would not send that state again.
  function newerServer(next: BuildServerView | undefined) {
    const now = inventory.value.build_server;
    return next && (!now || next.rev >= now.rev) ? next : now;
  }
  /** The build server as an action's own answer says it, unless the page already has a newer state. */
  function takeBuildServer(next: BuildServerView) {
    inventory.value = { ...inventory.value, build_server: newerServer(next) } as Inventory;
  }

  // ---- The live stream, and the polls that stand in for it ----
  // Live updates arrive over server-sent events; polling is the fallback while the stream is down, plus a full catalogue
  // refresh every five minutes. Nothing is polled while the tab is hidden, and its stream is let go of until the tab is shown,
  // when everything is read in full again: a hidden tab would keep the add-on busy, and it would keep the browser busy. A
  // browser has six connections to one host over HTTP/1.1, which is what Home Assistant speaks, for all its tabs together,
  // and a stream holds one for as long as it is open: three tabs of the editor had all six, and in none of them did anything
  // load any more (2026-12-14). A stream that
  // opens proves the add-on is there again; one that opens after it could not be reached reads what changed meanwhile at
  // once, rather than at the next full refresh. A message on a stream open all along proves nothing of the kind: the
  // add-on still speaks on it while ingress refuses every new request, as when Home Assistant's ingress session ran out
  // while a phone kept the page in the background for hours. So while the add-on cannot be reached the polls go on, open
  // stream or not, until one is answered, and that answer is read in full.
  let following = false, live = false, stream: EventSource | null = null, busy: () => boolean = () => false;
  let pollTimer = 0, reconnectTimer = 0, reconnects = 0, lastFull = 0, heard = 0;
  function listen() {
    if (stream || !following || typeof EventSource === "undefined" || document.hidden) return;
    // An EventSource sends no headers of its own: the editor's language goes along in the address (app 0.2.90).
    const source = (stream = new EventSource(`api/events?language=${encodeURIComponent(editorLanguage())}`));
    heard = 0;
    source.onopen = () => {
      live = true; reconnects = 0;
      if (!reachable.value) void refresh(false);
      poll();
    };
    source.onmessage = (e) => { heard = Date.now(); if (!document.hidden) applyLive(JSON.parse(e.data)); };
    source.addEventListener("ping", () => { heard = Date.now(); });
    source.onerror = () => {
      live = false;
      poll();
      if (stream !== source || source.readyState !== EventSource.CLOSED) return;
      stream = null;
      clearTimeout(reconnectTimer);
      reconnectTimer = window.setTimeout(listen, RECONNECT_MS[Math.min(reconnects++, RECONNECT_MS.length - 1)]);
    };
  }
  // The tab is hidden, or the editor stops: the connection is for who is looked at.
  function silence() { clearTimeout(reconnectTimer); stream?.close(); stream = null; live = false; reconnects = 0; }
  // A stream that spoke and fell silent is closed, and a new one opened at once.
  function revive() {
    if (!stream || !live || !heard || Date.now() - heard < SILENT_MS) return;
    stream.close(); stream = null; live = false;
    listen();
  }
  function poll() {
    clearTimeout(pollTimer);
    if (!following) return;
    const wait = live && reachable.value ? POLL_MS.live : busy() || inventory.value.updates?.busy ? POLL_MS.busy : POLL_MS.down;
    pollTimer = window.setTimeout(async () => {
      if (!document.hidden) {
        revive();
        // Until the inventory has been read once every poll asks for all of it: a light answer has no entities and no
        // catalogues, and an editor that started on one stood without its library for five minutes.
        const full = !loaded.value || !reachable.value || Date.now() - lastFull >= FULL_REFRESH_MS;
        if (full) lastFull = Date.now();
        if (full || !live) await refresh(full);
      }
      poll();
    }, wait);
  }

  // ---- Started once the page is on the screen (stores/session.ts start); the returned function stops it ----
  // The inventory, the live stream and the polls that stand in for it, and a full refresh when the tab is shown again.
  // `busy`: whether something builds, which the polls follow more closely (the builds store's, handed in by the session).
  let running: (() => void) | null = null;
  function start(options: Live = {}) {
    if (running) return running;
    const scope = effectScope(true);
    busy = options.busy || (() => false);
    scope.run(() => {
      following = true;
      lastFull = Date.now();
      refresh();
      listen();
      poll();
      useEventListener(document, "visibilitychange", async () => {
        if (document.hidden) { silence(); return; }
        lastFull = Date.now();
        listen();
        await refresh();
        poll();
      });
      onScopeDispose(() => {
        following = false;
        clearTimeout(pollTimer);
        silence();
      });
    });
    running = () => { running = null; scope.stop(); };
    return running;
  }
  onScopeDispose(() => running?.());

  // ---- The Tessera skill for Claude Code in Home Assistant (Settings), which the add-on writes ----
  async function installClaudeSkill() {
    try {
      inventory.value.claude_skill = await send("claude-skill", "POST");
      ui.toast(t(inventory.value.claude_skill?.restart ? "editor.settings.claude.installed_restart" : "editor.settings.claude.installed"));
    } catch (e: any) {
      ui.toast(e.message);
    }
  }

  // ---- Video in Home Assistant (Settings): the tessera_video integration, which the add-on writes on request ----
  async function installVideo() {
    try {
      inventory.value.video = await send("video", "POST");
      ui.toast(t("editor.settings.video.installed"));
    } catch (e: any) {
      ui.toast(e.message);
    }
  }
  async function restartForVideo() {
    try {
      await send("video/restart", "POST");
      ui.toast(t("editor.settings.video.restarting"));
    } catch (e: any) {
      ui.toast(e.message);
    }
  }

  return {
    inventory, reachable, loaded, connected, tallerTilesEnabled, pluginsEnabled,
    ...lookups({ entityOf }),
    storedVirtualScreens, virtualMetadata, createVirtualScreen, migrateVirtualScreens, onArrival, refresh, applyLive, takeBuildServer, installClaudeSkill, installVideo, restartForVideo, start,
  };
});
