// Direct addresses for dashboards outside the editor frame. Home Assistant's outer /config/... path is not the
// add-on's ingress path, so a new tab must be built from the add-on page or its own script address.
import type { Screen } from "../types";

/** The add-on page directory, without a file name, query or hash. */
export function addonBase(href: string): string {
  const url = new URL(href);
  url.hash = "";
  url.search = "";
  if (!url.pathname.endsWith("/")) url.pathname = url.pathname.slice(0, url.pathname.lastIndexOf("/") + 1);
  return url.href;
}

/** The address of the loaded add-on page, including its ingress path. */
export function editorBase(doc: Document = document, href = location.href): string {
  const frame = (() => {
    try { return window.top !== window && window.top?.location.href ? window.top.location.href : href; }
    catch { return href; }
  })();
  const match = /^(.*\/api\/hassio_ingress\/[^/]+\/).*$/.exec(frame);
  if (match) return match[1];
  const script = [...doc.querySelectorAll<HTMLScriptElement>("script[type=module][src]")]
    .map((item) => item.src)
    .find((src) => /\/assets\/index-[A-Za-z0-9_-]+\.js$/.test(src));
  const base = addonBase(script || href);
  return base.endsWith("/assets/") ? base.slice(0, -"assets/".length) : base;
}

/** One dashboard address for a new tab, a copied link or a QR code. No credential is added to it. */
export function dashboardLink(screen: Pick<Screen, "id">, base = editorBase()): string {
  return `${base}#/dashboard/${encodeURIComponent(screen.id)}`;
}

/** The standalone chooser outside Home Assistant's interface, for a bookmark or iPad Home Screen icon. */
export function dashboardIndexLink(base = editorBase()): string {
  return new URL("dashboards/", base).href;
}
