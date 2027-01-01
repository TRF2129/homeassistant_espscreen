import { boardList } from "./boards";
import { validatePages } from "./pages";
import type { BoardChoice, GridWay, Orientation, PageGrid, Screen, ScreenGrids, ScreenShape } from "../types";
import renderer from "../wasm/renderer.json";

export type PreviewProfile = { key: string; board: string; name: string; orientation: Orientation; shape: ScreenShape; group?: "ipad" };

/** The least a virtual glass may have for one side and for the whole canvas. The largest iPads are wider than the
 * old 2560-pixel side limit; 3072 still bounds a custom canvas and its RGBA drawing buffers. */
export const PREVIEW_SIDE_MAX = 3072;
export const PREVIEW_PIXELS_MAX = 6 * 1024 * 1024;
export const PREVIEW_LEGACY_SIDE_MAX = 2560;

/** Apple iPad displays as virtual design canvases, not physical Tessera boards. Each display class has both ways up.
 * Names list the models that share the panel. Density is the nearest font profile the renderer carries; the physical
 * grids were proposed from each panel's own PPI. Grids follow tools/propose_grid.py at the standard look's tile size. */
export const ipadPreviews: PreviewProfile[] = [
  { key: "ipad-mini-1", name: "iPad mini 1 (7.9-inch)", width: 1024, height: 768, dpi: 165, landscape: [4, 6], portrait: [3, 8] },
  { key: "ipad-9-7", name: "iPad, iPad Air and Air 2 (9.7-inch)", width: 2048, height: 1536, dpi: 255, landscape: [6, 7], portrait: [4, 8] },
  { key: "ipad-mini-retina", name: "iPad mini 2–5 (7.9-inch Retina)", width: 2048, height: 1536, dpi: 294, landscape: [4, 6], portrait: [3, 8] },
  { key: "ipad-10-5", name: "iPad Air 3 and iPad Pro (10.5-inch)", width: 2224, height: 1668, dpi: 255, landscape: [6, 8], portrait: [4, 8] },
  { key: "ipad-10-9", name: "iPad 10th gen and iPad Air (10.9/11-inch)", width: 2360, height: 1640, dpi: 255, landscape: [7, 8], portrait: [4, 8] },
  { key: "ipad-mini-6", name: "iPad mini 6 and later (8.3-inch)", width: 2266, height: 1488, dpi: 294, landscape: [5, 5], portrait: [3, 8] },
  { key: "ipad-pro-11", name: "iPad Pro 11-inch (2018–2022)", width: 2388, height: 1668, dpi: 255, landscape: [7, 8], portrait: [4, 8] },
  { key: "ipad-pro-11-m4", name: "iPad Pro 11-inch (M4 and later)", width: 2420, height: 1668, dpi: 255, landscape: [7, 8], portrait: [4, 8] },
  { key: "ipad-pro-12-9", name: "iPad Pro 12.9-inch and iPad Air 13-inch", width: 2732, height: 2048, dpi: 255, landscape: [8, 8], portrait: [6, 8] },
  { key: "ipad-pro-13", name: "iPad Pro 13-inch (M4 and later)", width: 2752, height: 2064, dpi: 255, landscape: [8, 8], portrait: [6, 8] },
].flatMap(({ key, name, width, height, dpi, landscape, portrait }) => (["landscape", "portrait"] as Orientation[]).map(orientation => {
  const upright = orientation === "portrait";
  const [columns, rows] = upright ? portrait : landscape;
  return {
    key: "ipad-" + key + "-" + orientation,
    board: "virtual720", name, orientation, group: "ipad" as const,
    shape: { width: upright ? height : width, height: upright ? width : height, columns, rows, dpi, look: "standard" },
  };
}));

// This display is available for design before a physical firmware profile exists.
export const customPreview: PreviewProfile = {
  key: "virtual720", board: "virtual720", name: "Waveshare ESP32-P4-WIFI6-Touch-LCD-4B", orientation: "landscape",
  shape: { width: 720, height: 720, columns: 2, rows: 3, dpi: 254, look: "standard" },
};

export function previewProfiles(boards: Record<string, BoardChoice>): PreviewProfile[] {
  return [...ipadPreviews, ...boardList(boards).flatMap(board => Object.entries(board.orientations)
    .filter(([orientation]) => !board.square || orientation === "landscape")
    .map(([orientation, shape]) => ({
      key: `${board.key}-${orientation}`, board: board.key, name: `${board.name} ${board.model}`,
      orientation: orientation as Orientation,
      // A board someone added may have a density the preview has no letters for: the nearest, as previewShapeOf.
      shape: { ...shape!, board: board.key, dpi: nearestDpi(board.dpi, board.look || "standard") ?? board.dpi, look: board.look || "standard", ...(board.fonts ? { fonts: board.fonts } : {}),
        ...(board.spacing?.margin !== undefined ? { spacing: board.spacing } : {}), ...(board.inks ? { inks: board.inks } : {}), catalog: board },
    }))), customPreview];
}

/** What the preview draws a glass with (web/wasm/preview_profiles.py): the profile of its board, or of the board that
 * stands for its density and look where it has none of its own. Undefined for a glass this build does not know. */
export type GlassKind = Pick<ScreenShape, "board" | "dpi" | "look">;
export const profileOf = ({ board, dpi, look }: GlassKind) => {
  const fitting = renderer.profiles.filter((profile) => profile.dpi === dpi && profile.look === (look || "standard"));
  return fitting.find((profile) => (profile.boards as string[]).includes(board ?? "")) ?? fitting[0];
};

function validPreviewDimensions(shape: ScreenShape, pixelCap: number): boolean {
  return [shape.width, shape.height].every(n => Number.isInteger(n) && n >= 160 && n <= PREVIEW_SIDE_MAX)
    && [shape.columns, shape.rows].every(n => Number.isInteger(n) && n >= 1 && n <= 8)
    && shape.columns * shape.rows <= 64
    && shape.width * shape.height <= pixelCap
    && !!profileOf(shape);
}

export function validPreviewShape(shape: ScreenShape): boolean {
  return validPreviewDimensions(shape, PREVIEW_PIXELS_MAX);
}

// A canvas saved before the area cap still gets read. New and edited canvases use validPreviewShape above; dropping an
// old screen here would hide its layout and a later whole-list write could erase it.
export function usablePreviewShape(shape: ScreenShape): boolean {
  return validPreviewDimensions(shape, PREVIEW_PIXELS_MAX) ||
    ([shape.width, shape.height].every(n => Number.isInteger(n) && n >= 160 && n <= PREVIEW_LEGACY_SIDE_MAX)
    && [shape.columns, shape.rows].every(n => Number.isInteger(n) && n >= 1 && n <= 8)
    && shape.columns * shape.rows <= 64
    && !!profileOf(shape));
}

// The density nearest to a glass's own that the preview has letters for, in its look: a screen of another project
// (TECHO5 on an Echo Show) has a density no board of ours has, or says none. Undefined for a look nothing is built for.
const nearestDpi = (dpi: number, look: string) => renderer.profiles.filter((profile) => profile.look === look).map((profile) => profile.dpi)
  .sort((a, b) => Math.abs(a - dpi) - Math.abs(b - dpi))[0];

// A screen the renderer can draw: its canvas and density, on the grid its layout was made for. A density it has no letters
// for is drawn at the nearest it has: a picture a little off says more than none. Null for a screen without a density.
export function previewShapeOf(screen: Pick<Screen, "shape">, grid?: PageGrid | null): ScreenShape | null {
  const shape = screen.shape;
  if (!shape?.dpi) return null;
  const look = shape.look || "standard";
  const found: ScreenShape = { width: shape.width, height: shape.height, columns: grid?.columns ?? shape.columns,
    rows: grid?.rows ?? shape.rows, dpi: nearestDpi(shape.dpi, look) ?? shape.dpi, look,
    // A preview screen made before shapes named their board has it in its catalogue entry.
    board: shape.board ?? (shape.catalog as { key?: string } | undefined)?.key };
  return validPreviewShape(found) ? found : null;
}

// Preview screens live in this browser's storage, written by an older app too. Each one is checked on its own (app
// 0.4.32): one that no longer reads, or whose pages this app refuses, is left out, and never keeps the editor or the
// other preview screens from loading. `plugins`: whether plugin tiles are taken (model/pages.ts PageGrid).
export function usablePreview(s: any, plugins = false): boolean {
  try {
    if (!(s?.virtual && typeof s.id === "string" && s.id.startsWith("virtual.") && s.shape && usablePreviewShape(s.shape) && Array.isArray(s.layout?.tiles))) return false;
    const document = s.page_document;
    if (document?.format === "pages-v2") validatePages(document.layout, { ...document.sourceGrid, plugins });
    return true;
  } catch { return false; }
}
// A preview screen takes the grids its board takes (boards.json, firmware 0.53.0+), the way it was made; null for one
// without its board's catalogue (the custom glass, or made by an app before 0.4.85).
export function previewGrids(shape: ScreenShape, orientation?: Orientation): ScreenGrids | null {
  const way = (side: Orientation): GridWay | null => {
    const o = (shape.catalog as Partial<BoardChoice> | undefined)?.orientations?.[side];
    return o?.min && o.max ? { columns: o.columns, rows: o.rows, min: o.min, max: o.max } : null;
  };
  const landscape = way("landscape"), portrait = way("portrait");
  return landscape && portrait ? { upright: orientation === "portrait", landscape, portrait } : null;
}
