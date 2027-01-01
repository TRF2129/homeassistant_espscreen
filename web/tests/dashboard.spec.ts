// A screen as a live dashboard (DashboardView.vue, docs/PAGES.md "The dashboard"): the saved layout on the whole page,
// the firmware under a finger with taps that control Home Assistant, the chrome that stands back, and what cannot run
// said once with the way out. The firmware itself is a stand-in here; its own walk is FirmwarePreview's and useWalk's.
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick } from "vue";
import { answer, question } from "../src/composables/useConfirm";
import DashboardView from "../src/components/DashboardView.vue";
import { t } from "../src/i18n";
import { router } from "../src/router";
import { useDocumentStore } from "../src/stores/document";
import { useInventoryStore } from "../src/stores/inventory";
import { useScreenStore } from "../src/stores/screen";
import { useUiStore } from "../src/stores/ui";
import { useWhoDrawsStore } from "../src/stores/who-draws";
import type { PageLayout, Screen } from "../src/types";
import { freshPinia } from "./helpers/pinia";
import { setHidden } from "./helpers/browser";

vi.mock("../src/components/FirmwarePreview.vue", () => ({
  default: defineComponent({
    name: "FirmwarePreviewStub",
    props: { glass: { type: Object, required: true }, layout: { type: Object, required: true }, walk: { type: Object, required: true } },
    emits: ["ready", "held", "refusal", "failed", "rested", "synced", "refused"],
    setup: () => () => h("div", { class: "fw-stub" }),
  }),
}));

const SAVED: PageLayout = { title: "Hall", homePageId: "p1", pages: [
  { id: "p1", navigation: { excludeFromPagination: false }, topbar: { leading: [], title: { source: "screen" }, trailing: [] }, tiles: [] },
] } as unknown as PageLayout;
const screen = (more: Partial<Screen> = {}): Screen => ({
  id: "text.hall", name: "Hall", online: true, virtual: false,
  shape: { board: "guition", width: 480, height: 480, columns: 2, rows: 3, dpi: 170, look: "standard" },
  layout: { title: "Hall", tiles: [] },
  page_document: { format: "pages-v2", sourceGrid: { columns: 2, rows: 3 }, revision: "r1", layout: SAVED },
  ...more,
} as unknown as Screen);

function home(screens: Screen[] = [screen()]) {
  const inv = useInventoryStore();
  inv.inventory = { screens, entities: [], language: { effective: "en" } } as any;
  inv.loaded = true; inv.reachable = true;
}
const preview = (wrapper: VueWrapper) => wrapper.findComponent({ name: "FirmwarePreviewStub" });

describe("the dashboard", () => {
  it("is a route of its own, by the screen's id", async () => {
    const ui = useUiStore();
    await ui.openDashboard("text.hall");
    expect(router.currentRoute.value.fullPath).toBe("/dashboard/text.hall");
    expect([ui.route, ui.dashboardScreen]).toEqual(["#dashboard", "text.hall"]);
  });

  it("shows the saved layout on the saved grid, with taps that control, not the draft", async () => {
    home();
    // A draft of another shape and another page: the dashboard shows what is saved, not what is being edited.
    const doc = useDocumentStore();
    doc.document = { title: "Draft", homePageId: "d1", pages: [] } as unknown as PageLayout;
    await useUiStore().openDashboard("text.hall");
    const wrapper = mount(DashboardView);
    await flushPromises();
    const stub = preview(wrapper);
    expect(stub.exists()).toBe(true);
    expect(stub.props("layout")).toEqual(SAVED);
    expect(stub.props("walk")).toEqual({ control: false });
    expect(stub.props("glass")).toMatchObject({ width: 480, height: 480, columns: 2, rows: 3, board: "guition" });
    expect(wrapper.find(".dashboard-name").text()).toContain("Hall");
    expect(wrapper.find("#dashboard-fullscreen").exists()).toBe(false);
    // The glass fills the page at its own shape.
    expect(wrapper.find(".dashboard-glass").attributes("style")).toContain("480 / 480");
  });

  it("keeps the dashboard chrome and control key on an iPad dashboard, so it is never a dead end", async () => {
    home([screen({ id: "virtual.ipad", name: "iPad", virtual: true })]);
    await useUiStore().openDashboard("virtual.ipad");
    const wrapper = mount(DashboardView);
    await flushPromises();
    expect(wrapper.find(".dashboard").classes()).toContain("native");
    expect(wrapper.find(".dashboard-head").exists()).toBe(true);
    expect(wrapper.find("#dashboard-control").exists()).toBe(true);
    expect(wrapper.find("#dashboard-exit").exists()).toBe(true);
    expect(wrapper.find(".dashboard-name").text()).toContain("iPad");
    expect(wrapper.find("#dashboard-fullscreen").exists()).toBe(true);
    expect(preview(wrapper).props("walk")).toEqual({ control: false });
    // Taps can be enabled here as on any other dashboard.
    await wrapper.find("#dashboard-control").trigger("click");
    answer(true);
    await flushPromises();
    expect(preview(wrapper).props("walk")).toEqual({ control: true });
  });

  it("enters full screen on an iPad dashboard, enables device control, and reveals the controls on a double tap", async () => {
    home([screen({ id: "virtual.ipad", name: "iPad", virtual: true })]);
    await useUiStore().openDashboard("virtual.ipad");
    const wrapper = mount(DashboardView);
    await flushPromises();
    expect(preview(wrapper).props("walk")).toEqual({ control: false });
    await wrapper.find("#dashboard-fullscreen").trigger("click");
    await flushPromises();
    expect(wrapper.find(".dashboard").classes()).toContain("fullscreen");
    expect(preview(wrapper).props("walk")).toEqual({ control: true });
    expect(wrapper.find(".dashboard-name").exists()).toBe(false);
    expect(wrapper.find(".look-only").exists()).toBe(false);
    expect(wrapper.find(".dashboard-conn").exists()).toBe(false);
    expect(wrapper.find(".dashboard-head").exists()).toBe(false);
    // One tap on the glass still goes to the screen; a double tap opens the control menu.
    await wrapper.find(".dashboard-glass").trigger("click");
    expect(wrapper.find(".dashboard-head").exists()).toBe(false);
    await wrapper.find(".dashboard-glass").trigger("click");
    await flushPromises();
    expect(wrapper.find(".dashboard-head").exists()).toBe(true);
    expect(wrapper.find("#dashboard-fullscreen").attributes("aria-pressed")).toBe("true");
    expect(wrapper.find("#dashboard-control").attributes("aria-pressed")).toBe("true");
    // A single tap on the glass hides the menu again.
    await wrapper.find(".dashboard-glass").trigger("click");
    await flushPromises();
    expect(wrapper.find(".dashboard-head").exists()).toBe(false);
    // A double tap brings it back; its full-screen key leaves full screen and restores the normal header.
    await wrapper.find(".dashboard-glass").trigger("click");
    await wrapper.find(".dashboard-glass").trigger("click");
    await flushPromises();
    expect(wrapper.find(".dashboard-head").exists()).toBe(true);
    await wrapper.find("#dashboard-fullscreen").trigger("click");
    await flushPromises();
    expect(wrapper.find(".dashboard").classes()).not.toContain("fullscreen");
    expect(wrapper.find(".dashboard-name").exists()).toBe(true);
    expect(wrapper.find(".dashboard-head").exists()).toBe(true);
    expect(preview(wrapper).props("walk")).toEqual({ control: true });
  });

  it("keeps the full screen controls reachable when the firmware cannot draw", async () => {
    home([screen({ id: "virtual.ipad", name: "iPad", virtual: true })]);
    await useUiStore().openDashboard("virtual.ipad");
    const wrapper = mount(DashboardView);
    await flushPromises();
    await wrapper.find("#dashboard-fullscreen").trigger("click");
    await flushPromises();
    preview(wrapper).vm.$emit("failed", "out of memory", true);
    await flushPromises();
    expect(wrapper.find(".dashboard-panel").text()).toContain("out of memory");
    expect(wrapper.find(".dashboard-head").exists()).toBe(true);
    expect(wrapper.find("#dashboard-fullscreen").exists()).toBe(true);
    expect(wrapper.find("#dashboard-exit").exists()).toBe(true);
    await wrapper.find("#dashboard-fullscreen").trigger("click");
    await flushPromises();
    expect(wrapper.find(".dashboard").classes()).not.toContain("fullscreen");
  });

  it("starts read-only and asks before taps control devices, without keeping that choice", async () => {
    home();
    localStorage.setItem("esp-screens.dashboard-control", "1");
    await useUiStore().openDashboard("text.hall");
    const wrapper = mount(DashboardView);
    await flushPromises();
    expect(preview(wrapper).props("walk")).toEqual({ control: false });
    expect(wrapper.find(".look-only").text()).toBe(t("editor.dashboard.look_only"));
    await wrapper.find("#dashboard-control").trigger("click");
    expect(question.value?.kind).toBe("confirm");
    expect(preview(wrapper).props("walk")).toEqual({ control: false });
    answer(false);
    await flushPromises();
    expect(preview(wrapper).props("walk")).toEqual({ control: false });
    await wrapper.find("#dashboard-control").trigger("click");
    answer(true);
    await flushPromises();
    expect(preview(wrapper).props("walk")).toEqual({ control: true });
    expect(wrapper.find(".look-only").exists()).toBe(false);
    expect(localStorage.getItem("esp-screens.dashboard-control")).toBe("1");
    await wrapper.find("#dashboard-control").trigger("click");
    expect(preview(wrapper).props("walk")).toEqual({ control: false });
    // A new visit starts read-only again, even where an older version kept control on.
    wrapper.unmount();
    freshPinia();
    home();
    await useUiStore().openDashboard("text.hall");
    const again = mount(DashboardView);
    await flushPromises();
    expect(preview(again).props("walk")).toEqual({ control: false });
  });

  it("says what a held tap and a refused one mean, and goes back to the editor", async () => {
    home();
    await useUiStore().openDashboard("text.hall");
    const wrapper = mount(DashboardView);
    await flushPromises();
    preview(wrapper).vm.$emit("held");
    await nextTick();
    expect(wrapper.find(".dashboard-note").text()).toBe(t("editor.preview.held"));
    preview(wrapper).vm.$emit("refusal", "no such entity");
    await nextTick();
    expect(wrapper.find(".dashboard-note").text()).toBe(t("editor.preview.action_error", { message: "no such entity" }));
    await wrapper.find("#dashboard-exit").trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.path).toBe("/");
    expect(useUiStore().route).toBe("");
  });

  it("clears the last screen's failure and loading state when the address changes", async () => {
    home([screen(), screen({ id: "text.other", name: "Other" })]);
    await useUiStore().openDashboard("text.hall");
    const wrapper = mount(DashboardView);
    await flushPromises();
    preview(wrapper).vm.$emit("failed", "out of memory", true);
    await flushPromises();
    expect(wrapper.find(".dashboard-panel").text()).toContain("out of memory");
    await useUiStore().openDashboard("text.other");
    await flushPromises();
    expect(wrapper.find(".dashboard-panel").exists()).toBe(false);
    expect(wrapper.find(".dashboard-wait").exists()).toBe(true);
    expect(wrapper.find(".dashboard-name").text()).toContain("Other");
    expect(preview(wrapper).props("walk")).toEqual({ control: false });
  });

  it("returns to look-only when the dashboard address changes and ignores a late confirmation", async () => {
    home([screen(), screen({ id: "text.other", name: "Other" })]);
    await useUiStore().openDashboard("text.hall");
    const wrapper = mount(DashboardView);
    await flushPromises();
    await wrapper.find("#dashboard-control").trigger("click");
    answer(true);
    await flushPromises();
    expect(preview(wrapper).props("walk")).toEqual({ control: true });

    await useUiStore().openDashboard("text.other");
    await flushPromises();
    expect(preview(wrapper).props("walk")).toEqual({ control: false });

    await wrapper.find("#dashboard-control").trigger("click");
    await useUiStore().openDashboard("text.hall");
    answer(true);
    await flushPromises();
    expect(preview(wrapper).props("walk")).toEqual({ control: false });
  });

  it("releases a wake lock that arrives after the dashboard has gone", async () => {
    const release = vi.fn(() => Promise.resolve());
    let grant: ((lock: { release: () => Promise<void> }) => void) | undefined;
    const request = vi.fn(() => new Promise<{ release: () => Promise<void> }>((resolve) => { grant = resolve; }));
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
    home();
    await useUiStore().openDashboard("text.hall");
    const wrapper = mount(DashboardView);
    await flushPromises();
    expect(request).toHaveBeenCalledWith("screen");
    wrapper.unmount();
    grant!({ release });
    await flushPromises();
    expect(release).toHaveBeenCalledOnce();
    Reflect.deleteProperty(navigator, "wakeLock");
  });

  it("remounts the firmware when the saved revision or grid changes", async () => {
    const current = screen();
    home([current]);
    await useUiStore().openDashboard(current.id);
    const wrapper = mount(DashboardView);
    await flushPromises();
    const first = preview(wrapper).vm.$.vnode.key;
    const changed = screen({
      page_document: { format: "pages-v2", sourceGrid: { columns: 3, rows: 3 }, revision: "r2", layout: SAVED },
    });
    home([changed]);
    await flushPromises();
    expect(preview(wrapper).vm.$.vnode.key).not.toBe(first);
  });

  it("keeps only the latest of two overlapping wake lock requests", async () => {
    const releases: ReturnType<typeof vi.fn>[] = [];
    const grants: ((lock: { release: () => Promise<void> }) => void)[] = [];
    const request = vi.fn(() => new Promise<{ release: () => Promise<void> }>((resolve) => {
      grants.push(resolve);
    }));
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
    home();
    await useUiStore().openDashboard("text.hall");
    const wrapper = mount(DashboardView);
    await flushPromises();
    setHidden(true);
    setHidden(false);
    await flushPromises();
    expect(request).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 2; i++) {
      const release = vi.fn(() => Promise.resolve());
      releases.push(release);
      grants[i]({ release });
      await flushPromises();
    }
    expect(releases[0]).toHaveBeenCalledOnce();
    expect(releases[1]).not.toHaveBeenCalled();
    wrapper.unmount();
    expect(releases[1]).toHaveBeenCalledOnce();
    Reflect.deleteProperty(navigator, "wakeLock");
  });

  it("offers the way out when the firmware ends, and tries again", async () => {
    home();
    await useUiStore().openDashboard("text.hall");
    const wrapper = mount(DashboardView);
    await flushPromises();
    preview(wrapper).vm.$emit("failed", "out of memory", true);
    await flushPromises();
    expect(wrapper.find(".dashboard-panel").text()).toContain("out of memory");
    expect(preview(wrapper).exists()).toBe(false);
    await wrapper.find("#dashboard-retry").trigger("click");
    await flushPromises();
    expect(preview(wrapper).exists()).toBe(true);
    expect(wrapper.find(".dashboard-panel").exists()).toBe(false);
  });

  it("says when the address names no screen, and when there is no saved layout", async () => {
    home([]);
    await useUiStore().openDashboard("text.nowhere");
    const unknown = mount(DashboardView);
    await flushPromises();
    expect(unknown.find(".dashboard-panel").text()).toContain(t("editor.dashboard.unknown"));
    unknown.unmount();

    home([screen({ page_document: null })]);
    await useUiStore().openDashboard("text.hall");
    const empty = mount(DashboardView);
    await flushPromises();
    expect(empty.find(".dashboard-panel").text()).toContain(t("editor.dashboard.no_layout"));
    // The way to one: the editor opens on that screen.
    await empty.find(".dashboard-panel .btn.primary").trigger("click");
    await flushPromises();
    expect(useScreenStore().selected).toBe("text.hall");
  });

  it("offers a retry instead of spinning forever when the inventory cannot load", async () => {
    const inv = useInventoryStore();
    inv.inventory = { screens: [], entities: [] } as any;
    inv.loaded = false;
    inv.reachable = false;
    const refresh = vi.spyOn(inv, "refresh").mockResolvedValue();
    await useUiStore().openDashboard("text.hall");
    const wrapper = mount(DashboardView);
    await flushPromises();
    expect(wrapper.find(".dashboard-panel").text()).toContain(t("editor.dashboard.load_failed"));
    expect(wrapper.find(".spin").exists()).toBe(false);
    await wrapper.find("#dashboard-load-retry").trigger("click");
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("says when the browser cannot run the firmware at all", async () => {
    vi.stubGlobal("WebAssembly", undefined);
    freshPinia();
    home();
    expect(useWhoDrawsStore().able).toBe(false);
    await useUiStore().openDashboard("text.hall");
    const wrapper = mount(DashboardView);
    await flushPromises();
    expect(wrapper.find(".dashboard-panel").text()).toContain(t("editor.dashboard.no_wasm"));
    expect(preview(wrapper).exists()).toBe(false);
  });
});
