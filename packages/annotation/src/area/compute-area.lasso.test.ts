import { describe, expect, it } from "vitest";
import { computeArea } from "./compute-area";

const ref = { left: 0, top: 0, width: 400, height: 400 };

describe("computeArea lasso fill", () => {
  it("fills the interior of a lasso polygon", () => {
    const result = computeArea(
      {
        strokes: [
          {
            shape: "lasso",
            brush: 0,
            points: [50, 50, 250, 50, 250, 100, 100, 100, 100, 250, 50, 250],
          },
        ],
        arrows: [],
      },
      ref,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { raster } = result.value;
    expect(raster).not.toBeNull();
    const at = (x: number, y: number): number => {
      const i = Math.floor((x - raster!.left) / raster!.cell);
      const j = Math.floor((y - raster!.top) / raster!.cell);
      return raster!.mask[j * raster!.cols + i]!;
    };
    expect(at(75, 200)).toBe(1);
    expect(at(200, 75)).toBe(1);
    expect(at(200, 200)).toBe(0);
  });

  it("ORs a lasso with a rectangle", () => {
    const result = computeArea(
      {
        strokes: [{ shape: "lasso", brush: 0, points: [20, 20, 100, 20, 100, 100, 20, 100] }],
        arrows: [],
        rects: [{ left: 200, top: 200, width: 60, height: 60 }],
      },
      ref,
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.area.shape.length).toBe(2);
  });

  it("reports empty for a lasso with fewer than three points", () => {
    const result = computeArea(
      { strokes: [{ shape: "lasso", brush: 0, points: [10, 10, 50, 50] }], arrows: [] },
      ref,
    );
    expect(result).toEqual({ ok: false, error: { reason: "empty" } });
  });
});
