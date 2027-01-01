import { describe, expect, it } from "vitest";
import { emptyLayout } from "../src/model/pages";
import { customPreview, ipadPreviews, PREVIEW_PIXELS_MAX, PREVIEW_SIDE_MAX, previewGrids, previewShapeOf, usablePreview, validPreviewShape } from "../src/model/preview";

describe("previewShapeOf", () => {
  const shape = { width: 480, height: 480, columns: 2, rows: 3, dpi: 170, look: "standard" };
  it("takes a screen's canvas and density on the grid of its layout", () => {
    expect(previewShapeOf({ shape }, { columns: 3, rows: 3 })).toEqual({ ...shape, columns: 3, rows: 3 });
    expect(previewShapeOf({ shape })).toEqual(shape);
  });
  it("draws a density the preview has no letters for at the nearest it has, in the same look", () => {
    // An Echo Show 5 with TECHO5: "960x480 4x2 standard" says no density, so the app fills in the CYD's 143, which is
    // there in the compact look only.
    const echo = { width: 960, height: 480, columns: 4, rows: 2, look: "standard" };
    expect(previewShapeOf({ shape: { ...echo, dpi: 143 } })).toMatchObject({ ...echo, dpi: 144 });
    expect(previewShapeOf({ shape: { ...echo, dpi: 195 } })).toMatchObject({ ...echo, dpi: 189 });
  });
  it("has nothing for a screen without a density, or of a look it does not know", () => {
    expect(previewShapeOf({ shape: { ...shape, look: "unheard" } })).toBeNull();
    expect(previewShapeOf({ shape: { ...shape, dpi: undefined } })).toBeNull();
    expect(previewShapeOf({ shape: null })).toBeNull();
  });
});

describe("iPad display presets", () => {
  it("includes the first-generation iPad mini at its native resolution in both orientations", () => {
    const mini = ipadPreviews.filter((profile) => profile.name === "iPad mini 1 (7.9-inch)");
    expect(mini).toHaveLength(2);
    expect(mini.map((profile) => profile.shape)).toEqual(expect.arrayContaining([
      expect.objectContaining({ width: 1024, height: 768, dpi: 165, columns: 4, rows: 6 }),
      expect.objectContaining({ width: 768, height: 1024, dpi: 165, columns: 3, rows: 8 }),
    ]));
  });

  it("offers both orientations of every display class as valid virtual screens", () => {
    expect(ipadPreviews).toHaveLength(20);
    expect(new Set(ipadPreviews.map((profile) => profile.name)).size).toBe(10);
    for (const profile of ipadPreviews) {
      expect(profile.group).toBe("ipad");
      expect(profile.orientation).toMatch(/^(landscape|portrait)$/);
      expect(validPreviewShape(profile.shape), profile.key).toBe(true);
      expect(previewShapeOf({ shape: profile.shape }), profile.key).toMatchObject({
        width: profile.shape.width, height: profile.shape.height,
        columns: profile.shape.columns, rows: profile.shape.rows,
      });
      if (profile.orientation === "landscape") expect(profile.shape.width).toBeGreaterThan(profile.shape.height);
      else expect(profile.shape.height).toBeGreaterThan(profile.shape.width);
    }
  });

  it("keeps the newer 11-inch Pro and the 12.9/13-inch Pro resolutions distinct", () => {
    const at = (name: string) => ipadPreviews.find((profile) => profile.name === name && profile.orientation === "landscape")!.shape;
    expect(at("iPad Pro 11-inch (2018–2022)")).toMatchObject({ width: 2388, height: 1668 });
    expect(at("iPad Pro 11-inch (M4 and later)")).toMatchObject({ width: 2420, height: 1668 });
    expect(at("iPad Pro 12.9-inch and iPad Air 13-inch")).toMatchObject({ width: 2732, height: 2048 });
    expect(at("iPad Pro 13-inch (M4 and later)")).toMatchObject({ width: 2752, height: 2064 });
  });

  it("admits the largest iPad Pro canvas but bounds custom drawing buffers", () => {
    const largest = ipadPreviews.find((profile) => profile.name === "iPad Pro 13-inch (M4 and later)" && profile.orientation === "landscape")!;
    expect(largest.shape.width).toBe(2752);
    expect(largest.shape.width).toBeGreaterThan(2560);
    expect(validPreviewShape(largest.shape)).toBe(true);
    expect(PREVIEW_SIDE_MAX).toBe(3072);
    expect(validPreviewShape({ ...customPreview.shape, width: PREVIEW_SIDE_MAX + 1 })).toBe(false);
    expect(validPreviewShape({ ...customPreview.shape, width: PREVIEW_SIDE_MAX, height: PREVIEW_SIDE_MAX })).toBe(false);
    expect(PREVIEW_PIXELS_MAX).toBe(6 * 1024 * 1024);
  });
});

describe("a preview screen kept in this browser", () => {
  const way = { width: 480, height: 480, columns: 2, rows: 3, rotation: 0, min: [1, 1] as [number, number], max: [3, 5] as [number, number] };
  const stored = (more: object = {}) => ({ id: "virtual.hall-1", name: "Hall", virtual: true, shape: customPreview.shape,
    layout: { title: "Hall", tiles: [] }, page_document: { format: "pages-v2", layout: emptyLayout("Hall"), sourceGrid: { columns: 2, rows: 3 } }, ...more });
  it("takes the grids of its board, the way it was made, and none without its board's catalogue", () => {
    const shape = { ...customPreview.shape, catalog: { orientations: { landscape: way, portrait: { ...way, columns: 3, rows: 2 } } } as any };
    expect(previewGrids(shape, "portrait")).toEqual({ upright: true, landscape: { columns: 2, rows: 3, min: [1, 1], max: [3, 5] },
      portrait: { columns: 3, rows: 2, min: [1, 1], max: [3, 5] } });
    expect(previewGrids(shape, "landscape")?.upright).toBe(false);
    expect(previewGrids(customPreview.shape, "landscape")).toBeNull();
  });
  it("keeps a previously valid large saved canvas readable", () => {
    const legacy = stored({ shape: { ...customPreview.shape, width: 2560, height: 2560 } });
    expect(usablePreview(legacy)).toBe(true);
  });

  it("reads one that still reads, and leaves out one that does not, without throwing", () => {
    expect(usablePreview(stored())).toBe(true);
    expect(usablePreview(stored({ id: "hall" }))).toBe(false);
    expect(usablePreview(stored({ shape: { ...customPreview.shape, dpi: 999 } }))).toBe(false);
    expect(usablePreview(stored({ layout: {} }))).toBe(false);
    const broken = stored();
    broken.page_document.layout.homePageId = "missing";
    expect(usablePreview(broken)).toBe(false);
    expect(usablePreview(null)).toBe(false);
  });
});
