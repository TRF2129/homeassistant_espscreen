import { beforeEach, describe, expect, it, vi } from "vitest";
import { dashboardHref, renderScreens, type ChooserScreen } from "../src/standalone-dashboards";

const screen = (id: string, name: string): ChooserScreen => ({ id, name, virtual: true,
  page_document: { format: "pages-v2" } as ChooserScreen["page_document"] });

describe("the standalone dashboard chooser", () => {
  beforeEach(() => {
    document.body.innerHTML = "<main id=\"dashboards\"></main>";
  });

  it("builds dashboard links back to the ingress root", () => {
    expect(dashboardHref("virtual.ipad mini/1")).toBe("../#/dashboard/virtual.ipad%20mini%2F1");
  });

  it("renders only large dashboard links, without editor navigation", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    renderScreens([screen("virtual.one", "One"), screen("virtual.two", "Two")], document.querySelector<HTMLElement>("#dashboards"));
    const links = document.querySelectorAll<HTMLAnchorElement>("a.dashboard");
    expect(links).toHaveLength(2);
    expect(links[0].textContent).toContain("One");
    expect(links[0].getAttribute("href")).toBe("../#/dashboard/virtual.one");
    expect(document.querySelector("nav, aside, .sidebar")).toBeNull();
  });
});
