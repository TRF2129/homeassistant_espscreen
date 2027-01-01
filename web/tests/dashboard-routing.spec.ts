// Dashboard addresses belong to Tessera's ingress page, not to Home Assistant's outer Lovelace router.
import { afterEach, describe, expect, it, vi } from "vitest";

const originalTop = Object.getOwnPropertyDescriptor(window, "top");

afterEach(() => {
  if (originalTop) Object.defineProperty(window, "top", originalTop);
});

async function framedRouter(outerHash = "") {
  vi.resetModules();
  sessionStorage.clear();
  history.replaceState(null, "", "/config/lovelace" + outerHash);
  const replaceState = vi.fn();
  const outer = {
    location: new URL(location.origin + "/config/lovelace" + outerHash),
    history: { state: { key: "home-assistant" }, replaceState },
  };
  Object.defineProperty(window, "top", { configurable: true, value: outer });
  const module = await import("../src/router");
  await module.router.replace("/");
  return { ...module, outer, replaceState };
}

describe("dashboard routes inside Home Assistant", () => {
  it("does not write a Tessera dashboard into the outer Lovelace address", async () => {
    const { router, outer, replaceState } = await framedRouter();
    replaceState.mockClear();
    await router.push("/dashboard/virtual.ipad");
    expect(router.currentRoute.value.name).toBe("dashboard");
    expect(location.hash).toBe("#/dashboard/virtual.ipad");
    expect(replaceState).not.toHaveBeenCalled();
    expect(outer.location.hash).toBe("");
    expect(sessionStorage.getItem("esp-screens.route")).toBe("/dashboard/virtual.ipad");
  });

  it("restores a saved Tessera dashboard instead of an outer Lovelace dashboard hash", async () => {
    const { router, restoreKeptRoute } = await framedRouter("#/dashboard/lovelace-home");
    sessionStorage.setItem("esp-screens.route", "/dashboard/virtual.ipad");
    await restoreKeptRoute();
    expect(router.currentRoute.value.fullPath).toBe("/dashboard/virtual.ipad");
  });

  it("does not restore a Lovelace dashboard hash as a Tessera route", async () => {
    const { router, restoreKeptRoute } = await framedRouter("#/dashboard/lovelace-home");
    sessionStorage.removeItem("esp-screens.route");
    await restoreKeptRoute();
    expect(router.currentRoute.value.fullPath).toBe("/");
  });

  it("keeps mirroring ordinary editor routes for reloads", async () => {
    const { router, replaceState } = await framedRouter();
    replaceState.mockClear();
    await router.push("/screens/text.hall");
    expect(replaceState).toHaveBeenCalledOnce();
    expect(replaceState.mock.calls[0][2]).toContain("#/screens/text.hall");
  });
});
