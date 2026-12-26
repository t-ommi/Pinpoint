// Post-build check for widget.js (Req 10.6): gzips apps/widget/dist/widget.js, fails when it is
// over 150 KB, and copies it to apps/web/public/widget.js, which the Pinpoint_App serves.
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

/** 150 KB gzipped (assumed), in bytes. */
export const WIDGET_GZIP_LIMIT_BYTES = 150 * 1024;

export interface WidgetSizeReport {
  rawBytes: number;
  gzipBytes: number;
  limitBytes: number;
  ok: boolean;
}

export function measureWidget(
  contents: Uint8Array,
  limitBytes = WIDGET_GZIP_LIMIT_BYTES,
): WidgetSizeReport {
  const gzipBytes = gzipSync(contents, { level: 9 }).byteLength;
  return { rawBytes: contents.byteLength, gzipBytes, limitBytes, ok: gzipBytes <= limitBytes };
}

const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;

function main(): void {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const source = join(root, "apps", "widget", "dist", "widget.js");
  const target = join(root, "apps", "web", "public", "widget.js");
  let contents: Buffer;
  try {
    contents = readFileSync(source);
  } catch {
    console.error(`widget.js not found at ${relative(root, source)}. Build the widget first.`);
    process.exit(1);
  }
  const report = measureWidget(contents);
  const summary = `widget.js: ${kb(report.rawBytes)} raw, ${kb(report.gzipBytes)} gzipped (limit ${kb(report.limitBytes)})`;
  if (!report.ok) {
    console.error(`${summary}. The gzipped bundle is over the limit.`);
    process.exit(1);
  }
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
  console.log(`${summary}. Copied to ${relative(root, target)}.`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
