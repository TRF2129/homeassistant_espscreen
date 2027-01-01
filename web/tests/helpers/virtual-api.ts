// Shared virtual-screen routes for fakeApi, with the same response shapes and revision checks as the add-on.
import { readFileSync } from "node:fs";
import { failure, fakeApi, type FakeApi } from "./fake-api";
import type { ScreenGrids } from "../../src/types";
import { instanceId, projectLayout } from "../../src/model/pages";
import renderer from "../../src/wasm/renderer.json";

const SHAPES = JSON.parse(readFileSync("../screen_manager/app/boards.json", "utf8"));

export function fakeVirtualApi(api?: FakeApi) {
  api ??= fakeApi();
  const screens = new Map<string, any>();
  let revisions = 0;
  const next = () => `r${++revisions}`;
  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
  const conflict = () => failure(409, "Changed elsewhere");
  const emptyPage = () => {
    const id = instanceId();
    return { id, navigation: { excludeFromPagination: false }, topbar: { leading: [{ id: instanceId(), kind: "home" }],
      title: { source: "screen" }, trailing: [{ id: instanceId(), type: "clock" }] }, tiles: [] };
  };
  const view = (screen: any) => {
    const document = screen.page_document;
    const board = SHAPES[screen.board] || {};
    const grids: ScreenGrids | null = board.orientations ? { upright: screen.orientation === "portrait" } as ScreenGrids : null;
    if (grids) for (const way of ["landscape", "portrait"] as const) {
      const side = board.orientations[way];
      grids[way] = { columns: side.columns, rows: side.rows, min: side.min, max: side.max };
    }
    return copy({ ...screen, shape: { ...screen.shape,
      ...(board.catalog ? { catalog: board.catalog, fonts: board.fonts, spacing: board.spacing, inks: board.inks || 0 } : {}) },
      layout: projectLayout(document.layout, document.sourceGrid), grids,
      hang: screen.shape.width === screen.shape.height ? null : screen.orientation });
  };
  const create = (body: any, migrating = false) => {
    const metadata = body.metadata;
    if (screens.has(metadata.id)) return failure(409, "Virtual screen already exists.");
    const page = emptyPage();
    const document = body.document || { format: "pages-v2", sourceGrid: { columns: metadata.shape.columns, rows: metadata.shape.rows },
      layout: { title: metadata.name, homePageId: page.id, pages: [page] }, workspace: { revision: "", positions: {} } };
    const record = { ...copy(document), revision: next(), sourceGrid: copy(document.sourceGrid || metadata.shape),
      workspace: { ...copy(document.workspace || { positions: {} }), revision: next() } };
    if (migrating) { record.revision = next(); record.workspace.revision = next(); }
    const screen = { ...copy(metadata), online: false, virtual: true, firmware: renderer.firmware, firmware_known: renderer.firmware,
      metadata_revision: next(), page_document: record, source_grid: record.sourceGrid,
      tile_sizes: ["single", "wide", "full"], page_capability: "ready", in_sync: true };
    screens.set(screen.id, screen);
    return view(screen);
  };
  api.on("GET virtual-screens", () => ({ screens: [...screens.values()].map(view) }));
  api.on("POST virtual-screens", ({ body }) => create(body));
  api.on("POST virtual-screens/migrate", ({ body }) => create(body, true));
  api.on("GET virtual-screens/:id", ({ params }) => {
    const screen = screens.get(params.id);
    return screen ? view(screen) : failure(404, "Not found");
  });
  api.on("PATCH virtual-screens/:id", ({ params, body }) => {
    const screen = screens.get(params.id);
    if (!screen) return failure(404, "Not found");
    if (body.revision !== screen.metadata_revision) return conflict();
    Object.assign(screen, body.name ? { name: body.name } : body.metadata || body, { metadata_revision: next() });
    return view(screen);
  });
  api.on("DELETE virtual-screens/:id", ({ params, body }) => {
    const screen = screens.get(params.id);
    if (!screen) return failure(404, "Not found");
    if (body.revision !== screen.metadata_revision) return conflict();
    screens.delete(params.id);
    return { removed: true, id: params.id };
  });
  api.on("PUT virtual-screens/:id/layout", ({ params, body }) => {
    const screen = screens.get(params.id);
    if (!screen) return failure(404, "Not found");
    const document = screen.page_document;
    if (body.revision !== document.revision) return conflict();
    if (body.workspace && body.workspace.revision !== document.workspace.revision) return conflict();
    screen.page_document = { ...document, layout: copy(body.layout), revision: next(),
      sourceGrid: copy(body.adaptation?.to || document.sourceGrid),
      ...(body.workspace ? { workspace: { ...copy(body.workspace), revision: next() } } : {}) };
    screen.source_grid = screen.page_document.sourceGrid;
    Object.assign(screen, view(screen));
    return { saved: true, document: copy(screen.page_document) };
  });
  api.on("PUT virtual-screens/:id/workspace", ({ params, body }) => {
    const screen = screens.get(params.id);
    if (!screen) return failure(404, "Not found");
    const document = screen.page_document;
    if (body.revision !== document.revision || body.workspace.revision !== document.workspace.revision) return conflict();
    document.workspace = { ...copy(body.workspace), revision: next() };
    return copy(document.workspace);
  });
  return { api, screens, view };
}
