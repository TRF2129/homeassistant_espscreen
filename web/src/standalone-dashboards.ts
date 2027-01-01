// The standalone dashboard chooser. This entry deliberately does not import the editor, Vue, the router or its stores.
// It reads the same ingress-protected light inventory and offers one large link per saved dashboard.
import type { Screen } from "./types";
import "./standalone-dashboards.css";

const READ_WAIT = 20000;
export type ChooserScreen = Pick<Screen, "id" | "name" | "virtual" | "page_document">;
type InventoryAnswer = { screens?: ChooserScreen[] };

const root = document.querySelector<HTMLElement>("#dashboards");
const text = {
  title: "Dashboards",
  hint: "Choose a dashboard. No Home Assistant sidebar needed.",
  loading: "Loading dashboards…",
  failed: "Dashboards could not be loaded. Check the connection and try again.",
  retry: "Try again",
  empty: "No saved dashboards yet. Create and save a dashboard in Tessera first.",
  virtual: "Shared display",
  auth: "This page uses your normal Home Assistant sign-in. It is not public.",
};

export function dashboardHref(id: string): string {
  // From /api/hassio_ingress/<id>/dashboards/, ../ returns to the add-on root.
  return `../#/dashboard/${encodeURIComponent(id)}`;
}

function clear(root: HTMLElement | null) { root?.replaceChildren(); }
function paragraph(className: string, value: string): HTMLParagraphElement {
  const element = document.createElement("p");
  element.className = className;
  element.textContent = value;
  return element;
}
function button(value: string, action: () => void): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.className = "retry";
  element.textContent = value;
  element.addEventListener("click", action);
  return element;
}
function heading(root: HTMLElement | null) {
  const header = document.createElement("header");
  const title = document.createElement("h1");
  title.textContent = text.title;
  header.append(title, paragraph("hint", text.hint));
  root?.append(header);
}
function showError() {
  clear(root);
  heading(root);
  root?.append(paragraph("error", text.failed), button(text.retry, () => void load()));
}
export function renderScreens(screens: ChooserScreen[], root: HTMLElement | null = document.querySelector("#dashboards")) {
  clear(root);
  heading(root);
  const usable = screens.filter((screen) => screen.page_document?.format === "pages-v2");
  if (!usable.length) {
    root?.append(paragraph("empty", text.empty));
    return;
  }
  const list = document.createElement("div");
  list.className = "grid";
  for (const screen of usable) {
    const link = document.createElement("a");
    link.className = "dashboard";
    link.href = dashboardHref(screen.id);
    link.setAttribute("aria-label", `Open ${screen.name} dashboard`);
    const name = document.createElement("strong");
    name.textContent = screen.name;
    link.append(name);
    if (screen.virtual) link.append(paragraph("kind", text.virtual));
    list.append(link);
  }
  root?.append(list, paragraph("auth", text.auth));
}

async function readInventory(): Promise<InventoryAnswer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), READ_WAIT);
  try {
    const response = await fetch("../api/inventory?light=1", {
      headers: { Accept: "application/json" },
      signal: controller.signal,
      credentials: "same-origin",
    });
    if (!response.ok) throw new Error(`Inventory returned ${response.status}`);
    return await response.json() as InventoryAnswer;
  } finally { clearTimeout(timer); }
}

async function load() {
  clear(root);
  root?.append(paragraph("loading", text.loading));
  try { renderScreens((await readInventory()).screens || []); }
  catch { showError(); }
}

if (root) void load();
