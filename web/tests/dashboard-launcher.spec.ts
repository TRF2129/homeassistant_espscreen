import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import DashboardLauncher from "../src/components/DashboardLauncher.vue";
import { dashboardLink } from "../src/model/dashboard-links";
import type { PageLayout, Screen } from "../src/types";
import { useInventoryStore } from "../src/stores/inventory";
import { clipboardText } from "./helpers/browser";

const layout = { title: "iPad", homePageId: "p1", pages: [{ id: "p1", navigation: {}, topbar: { leading: [], title: { source: "screen" }, trailing: [] }, tiles: [] }] } as unknown as PageLayout;
const screen = { id: "virtual.ipad", name: "Wall iPad", virtual: true, online: false,
  page_document: { format: "pages-v2", revision: "r1", sourceGrid: { columns: 4, rows: 6 }, layout } } as unknown as Screen;

describe("the lightweight dashboard launcher", () => {
  it("lists direct dashboard links and copies one without opening the editor", async () => {
    vi.stubGlobal("isSecureContext", true);
    const inv = useInventoryStore();
    inv.inventory = { screens: [screen], entities: [] } as any;
    inv.loaded = true;
    inv.reachable = true;
    const wrapper = mount(DashboardLauncher);
    await flushPromises();
    const open = wrapper.find(".launcher-open");
    expect(open.text()).toContain("Wall iPad");
    expect(open.attributes("href")).toBe(dashboardLink(screen));
    expect(wrapper.find(".home-grid").exists()).toBe(false);
    const buttons = wrapper.findAll(".launcher-actions button");
    await buttons[0].trigger("click");
    await flushPromises();
    expect(clipboardText()).toBe(dashboardLink(screen));
    await buttons[1].trigger("click");
    await flushPromises();
    expect(wrapper.find(".launcher-qr svg").exists()).toBe(true);
    expect(wrapper.find(".launcher-qr code").text()).toBe(dashboardLink(screen));
  });

  it("offers retry when the shared inventory cannot load", async () => {
    const inv = useInventoryStore();
    inv.inventory = { screens: [], entities: [] } as any;
    inv.loaded = false;
    inv.reachable = false;
    const refresh = vi.spyOn(inv, "refresh").mockResolvedValue();
    const wrapper = mount(DashboardLauncher);
    await flushPromises();
    expect(wrapper.text()).toContain("could not be loaded");
    await wrapper.find("button.btn.primary").trigger("click");
    expect(refresh).toHaveBeenCalledOnce();
  });
});
