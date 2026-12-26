import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { measureWidget, WIDGET_GZIP_LIMIT_BYTES } from "./check-widget-size";

describe("check-widget-size", () => {
  it("uses a 150 KB gzip limit", () => {
    expect(WIDGET_GZIP_LIMIT_BYTES).toBe(153600);
  });

  it("accepts a bundle whose gzipped size is within the limit", () => {
    const report = measureWidget(new TextEncoder().encode("x".repeat(500_000)));
    expect(report.rawBytes).toBe(500_000);
    expect(report.gzipBytes).toBeLessThan(WIDGET_GZIP_LIMIT_BYTES);
    expect(report.ok).toBe(true);
  });

  it("rejects a bundle whose gzipped size exceeds the limit", () => {
    // Random bytes do not compress, so the gzipped size stays above the raw limit.
    const report = measureWidget(randomBytes(WIDGET_GZIP_LIMIT_BYTES + 1024));
    expect(report.gzipBytes).toBeGreaterThan(WIDGET_GZIP_LIMIT_BYTES);
    expect(report.ok).toBe(false);
  });
});
