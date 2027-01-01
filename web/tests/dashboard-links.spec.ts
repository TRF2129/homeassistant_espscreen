import { describe, expect, it } from "vitest";
import { addonBase, dashboardIndexLink, dashboardLink, editorBase } from "../src/model/dashboard-links";
import { qrMatrix, qrPath } from "../src/model/qr";

describe("direct dashboard links", () => {
  it("keeps the ingress path and drops the outer Home Assistant route, query and hash", () => {
    const base = "https://ha.example/api/hassio_ingress/abc123/";
    expect(dashboardLink({ id: "virtual.ipad mini/1" }, base)).toBe(`${base}#/dashboard/virtual.ipad%20mini%2F1`);
    expect(dashboardIndexLink(base)).toBe(`${base}#/dashboards`);
    expect(addonBase("https://ha.example/api/hassio_ingress/abc123/index.html?x=1#/screens/a")).toBe(base);
  });

  it("uses the add-on script rather than an outer config page", () => {
    const doc = document.implementation.createHTMLDocument("");
    const script = doc.createElement("script");
    script.type = "module";
    script.src = "https://ha.example/api/hassio_ingress/abc123/assets/index-CayQG0mg.js";
    doc.body.append(script);
    Object.defineProperty(window, "top", { configurable: true, value: window });
    expect(editorBase(doc, "https://ha.example/config/dashboard")).toBe("https://ha.example/api/hassio_ingress/abc123/");
  });
});

describe("local dashboard QR codes", () => {
  it("makes a bounded matrix with a quiet zone and one SVG path", () => {
    const link = "https://ha.example/api/hassio_ingress/abc123/#/dashboard/virtual.ipad";
    const matrix = qrMatrix(link);
    expect(matrix.size).toBeGreaterThanOrEqual(29);
    expect(matrix.dark).toHaveLength(matrix.size * matrix.size);
    expect(matrix.dark.slice(0, matrix.size).every((cell) => !cell)).toBe(true);
    const svg = qrPath(link);
    expect(svg.size).toBe(matrix.size);
    expect(svg.path).toMatch(/^M\d+ \d+h1v1h-1z/);
    expect(qrPath(link).path).toBe(svg.path);
  });
});
