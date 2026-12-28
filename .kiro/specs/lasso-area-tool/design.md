# Design Document

## Overview

The Area_Tool changes from a round brush to a lasso. The reviewer drags a freehand loop, and the filled interior joins the Selected_Region. The change stays inside `packages/annotation`. The stored Area format, the API, the Widget and the Pinpoint_App do not change, because the lasso produces the same simplified polygons that the brush produced (Requirements 4.4, 6.3).

Key decisions:

1. **A Lasso is a Stroke with a new shape.** `StrokeShape` gains `"lasso"`. A lasso Stroke keeps its points relative to the host element under its first point, so scrolling, nested scrollers and fixed elements work as they do for brush Strokes (Requirement 4.8). `brush` is set to 0 for lasso Strokes, which keeps the existing bounding box and finite-number checks valid.
2. **`computeArea` fills polygons instead of stamping capsules.** For a lasso Stroke it fills the closed polygon into the existing 2 px raster grid with an even-odd scanline fill, then ORs the result into the raster with the other Strokes, rectangles and the base shape. Contour tracing and simplification are unchanged, so the 4 px error bound and the parser limits still apply (Requirements 1.4, 4.3, 4.4, 6.2).
3. **The brush is deleted, not hidden.** `BRUSH_SIZES`, `BrushSize`, `stepBrush`, the brush radio group, the `[` and `]` shortcuts, the brush preview ring and the brush announcement are removed (Requirement 5).
4. **Old Areas need no migration.** Stored shapes are polygons whatever tool made them (Requirement 6.1).

Trade-off considered: keeping the brush as a second mode would avoid deleting code, but the request is to change the tool, and two modes add a control and a shortcut to maintain. Deleting is also easy to reverse in git.

## Architecture

```mermaid
flowchart LR
    PS[PaintSurface<br/>pointer events] --> MD[MarkupDraft<br/>lasso Strokes, undo stack]
    MD --> PL[PaintLayer<br/>fill + dashed outline]
    MD --> AB[AreaBuilder]
    AB --> CA[computeArea<br/>polygon fill, union, trace, simplify]
    CA --> AP[Area v1<br/>unchanged format]
    TC[ToolController<br/>no brush state] --> TS[ToolSwitcher<br/>Lasso label, no brush group]
    TC --> PS
```

Flow for one Lasso: pointer down starts a Stroke with `shape: "lasso"`, pointer move appends sampled points, pointer up runs the classifier (tiny, collinear, accepted), and an accepted Lasso is pushed onto the undo stack. Done passes every Stroke to `AreaBuilder`, which calls `computeArea`.

## Components and Interfaces

### `paint/markup-draft.ts`

- `StrokeShape = "path" | "rect" | "lasso"`. The existing `"path"` shape stays in the type because `"rect"` and stored data handling share it, but `beginStroke` creates `"lasso"` Strokes.
- `beginStroke(host, x, y, layer)` loses the `brush` parameter and creates a lasso Stroke with `brush: 0`.
- `endStroke(): LassoResult` where `LassoResult` is `{ kind: "accepted" } | { kind: "tiny" } | { kind: "degenerate" } | { kind: "limit_reached" }`. It calls the pure `classifyLasso(points)` below.
- `addPoint` stops accepting points at `MAX_LASSO_POINTS = 2000` and the Stroke is closed at the last point (Requirement 2.5).
- `MAX_STROKES` stays 50 and is exported as `MAX_LASSOS` (Requirement 2.4).

### `paint/lasso.ts` (new, pure)

```ts
export const MIN_LASSO_EXTENT_PX = 8;
export const MAX_LASSO_POINTS = 2000;

export type LassoClass = "accepted" | "tiny" | "degenerate";

/** `points` is flat [x0, y0, x1, y1, ...] in any consistent coordinate space. */
export function classifyLasso(points: readonly number[]): LassoClass;
export function polygonArea(points: readonly number[]): number; // absolute shoelace value
```

`tiny` means the bounding box is under 8 by 8 px. `degenerate` means the bounding box is large enough and the even-odd filled area is 0, which covers collinear paths. Everything else is `accepted`.

### `paint/paint-surface.ts`

- Drops `options.brush` and `onPointerPosition`.
- On pointer up it calls `draft.endStroke()` and reports the result through `onStrokeEnd`. `tiny` with no other Markup falls back to the Element_Tool click path that exists for tiny brush gestures (Requirement 2.1). `tiny` with other Markup discards the Lasso silently (Requirement 2.2). `degenerate` calls `onStrokeEnd({ kind: "degenerate" })`, which the controller turns into the "draw a closed loop" notice (Requirement 2.3).
- Escape while a Lasso is in progress cancels only that Lasso (Requirement 3.2). The Escape order in `tool-model.ts` gains one step before the existing "discard Strokes" step.

### `paint/paint-layer.ts`

- Draws each lasso Stroke as a translucent fill of the closed polygon plus a dashed outline. A Stroke in progress also draws the closing segment from the current point to the first point (Requirement 1.2).
- Removes the brush preview element, `previewBrush`, `pointerAt`, `syncPreview` and `hidePreview`. The surface sets `cursor: crosshair` (Requirements 1.6, 5.1).
- Keeps the one-draw-per-frame scheduler and the reduced motion rule (the dashed outline does not animate, Requirement 7.2).

### `area/compute-area.ts` and `area/area-builder.ts`

- `AreaStrokeInput` gains `shape?: "path" | "lasso"`. For `"lasso"`, `computeArea` fills the polygon with an even-odd scanline pass on the raster grid. For `"path"` it keeps the capsule rasterization, because a Markup_Edit of an old draft and the keyboard rectangle path still use it.
- The raster for all Strokes is the bitwise OR of the individual rasters. The base shape keeps its current even-odd handling, so editing a stored Area keeps its holes (Requirement 6.2).
- `markupBounds` skips the `brush / 2` margin when `brush` is 0, which already follows from the formula.
- `area-builder.ts` passes `shape` through when it builds `AreaStrokeInput`.

### `tools/tool-model.ts`, `tool-controller.ts`, `tool-switcher.ts`

- Remove `BRUSH_SIZES`, `BrushSize`, `DEFAULT_BRUSH`, `stepBrush`, the `brush` field of `ToolState`, the `{ kind: "brush" }` shortcut action, `setBrush`, `brushOffered`, the brush radio group and the brush announcement. `[` and `]` fall through to no action (Requirement 5.3).
- `TOOL_LABELS.area` becomes `"Lasso"`. The tool shortcut key stays (Requirements 5.2, 5.4).
- The live region announces `"Lasso added. N lassos."` after an accepted Lasso and the existing confirmation text after Done (Requirement 7.1).

### `init.ts`, `styles.ts`

Remove `previewBrush` and `brush` wiring, `BRUSH_GROUP_CLASS` and `BRUSH_PREVIEW_CLASS` and their CSS. Add lasso fill and outline styles that use the existing design tokens and the 3:1 contrast outline rule.

## Data Models

No stored data changes. The in-memory `Stroke` type gets the `"lasso"` shape. `ToolState` loses `brush`.

```ts
type Stroke = {
  host: Element;
  shape: "path" | "rect" | "lasso";
  points: readonly number[]; // dx, dy pairs relative to the host box
  brush: number;             // 0 for lasso and rect
  layers: ReadonlySet<Layer>;
};
```

## Error Handling

| Condition | Behavior |
| --- | --- |
| Lasso under 8 by 8 px, no other Markup | Element_Tool click on the element under the pointer (2.1) |
| Lasso under 8 by 8 px, other Markup | Lasso discarded, Markup kept (2.2) |
| Zero filled area | Lasso discarded, notice "Draw a closed loop around the area." (2.3) |
| 51st Lasso | Notice and ignore until undo (2.4) |
| More than 2000 points | Stroke closed at the last accepted point (2.5) |
| Done with no Markup | Notice "Draw an area first." (4.2) |
| `computeArea` returns `too_complex` | Existing error notice, Lassos kept (4.7) |
| `computeArea` returns `empty` | Same as Done with no Markup |

## Testing Strategy

Property-based tests use `fast-check` (already a dev dependency of `packages/annotation`) with at least 100 runs each. Each carries the tag `Feature: lasso-area-tool, Property N`. Generators produce simple polygons (convex hulls of random points, and star-shaped polygons by sorting points by angle) with coordinates in 20 to 600 px, and arbitrary paths for the classifier.

Non-property tests:

- Example tests in jsdom for pointer types and buttons, Escape order, tool switching, Done messages, announcements and the removed `[` and `]` shortcuts (1.5, 1.7, 3.2 to 3.4, 4.2, 4.5, 4.6, 5.3, 5.4, 6.2, 7.1).
- Edge-case tests for collinear paths, the 50 Lasso limit, the 2000 point cap and a forced `too_complex` result (2.3 to 2.5, 4.7).
- Smoke tests that the brush group, brush preview and brush shortcuts are absent, that the label is "Lasso" and that no Prisma, API, Bridge or Host_Interface file changed (1.2, 1.6, 5.1, 5.2, 6.3, 7.2, 7.5).
- Integration: the existing Playwright-level acceptance scenarios in the demo run with a lasso gesture in place of the brush gesture, and the legacy Widget scenario stays as is (1.1, 4.1, 6.1, 6.4).
- Existing performance, teardown and frame scheduler tests keep covering 7.3 and 7.4.

## Correctness Properties

*A property is a statement that holds for all valid inputs. Each one below is checked by one property test.*

### Property 1: Lasso fidelity

*For any* simple polygon of at least 8 by 8 px used as a Lasso_Path, with every feature at least one raster cell (2 px) wide (sub-cell slivers may be shortened, because `computeArea` rasterizes on a 2 px grid), the Area that `computeArea` returns SHALL have a shape whose every point lies within 4 CSS pixels of the Lasso_Region, and whose Lasso_Region points lie within 4 CSS pixels of the shape.

**Validates: Requirements 1.3, 4.3**

### Property 2: Union of lassos

*For any* list of simple polygons, the raster computed from all of them together SHALL equal the cell-wise OR of the rasters computed from each polygon alone.

**Validates: Requirements 1.4, 6.2**

### Property 3: Undo restores the previous region

*For any* MarkupDraft state and any accepted Lasso, adding the Lasso and then undoing SHALL leave the draft with the same Strokes and the same computed raster as before the add.

**Validates: Requirements 3.1**

### Property 4: Computed Area is always valid

*For any* input that `computeArea` accepts, the returned Area SHALL satisfy `parseArea(printArea(area))` equal to `area`.

**Validates: Requirements 4.4**

### Property 5: Host translation invariance

*For any* lasso Stroke and any translation of its host element box, the Area fractions relative to the Reference box SHALL stay equal when the Reference box translates by the same amount.

**Validates: Requirements 4.8**

### Property 6: Lasso classification

*For any* flat point list, `classifyLasso` SHALL return `tiny` exactly when the bounding box is under 8 by 8 px, and for any other list SHALL return `degenerate` exactly when the even-odd filled area is 0. Every remaining list SHALL return `accepted`.

**Validates: Requirements 2.1, 2.2, 2.3**
