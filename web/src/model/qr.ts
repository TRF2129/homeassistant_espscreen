// QR codes are made on this device. Dashboard addresses never go to an external QR service.
import qrcode from "qrcode-generator";

export type QrMatrix = { size: number; dark: boolean[] };

/** A QR matrix with a four-module quiet zone, ready to draw as SVG rectangles. */
export function qrMatrix(text: string): QrMatrix {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  const count = code.getModuleCount(), margin = 4, size = count + margin * 2;
  const dark: boolean[] = Array(size * size).fill(false);
  for (let row = 0; row < count; row++) for (let column = 0; column < count; column++)
    dark[(row + margin) * size + column + margin] = code.isDark(row, column);
  return { size, dark };
}

/** One SVG path for the dark modules, avoiding thousands of DOM nodes on an old tablet. */
export function qrPath(text: string): { size: number; path: string } {
  const { size, dark } = qrMatrix(text);
  const parts: string[] = [];
  for (let row = 0; row < size; row++) for (let column = 0; column < size; column++)
    if (dark[row * size + column]) parts.push("M" + column + " " + row + "h1v1h-1z");
  return { size, path: parts.join("") };
}
