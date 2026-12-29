# Implementation Plan: Lasso Area Tool

## Overview

Replace the brush in the Area_Tool with a lasso inside `packages/annotation`. The language is TypeScript, tests use Vitest and fast-check. Nothing outside `packages/annotation` changes except demo acceptance scenarios.

## Tasks

- [x] 1. Add the pure lasso logic and polygon fill
  - [x] 1.1 Create `paint/lasso.ts`
    - `MIN_LASSO_EXTENT_PX`, `MAX_LASSO_POINTS`, `classifyLasso`, `polygonArea`
    - _Requirements: 2.1, 2.2, 2.3, 2.5_
  - [x] 1.2 Write property test for lasso classification
    - **Property 6: Lasso classification**
    - **Validates: Requirements 2.1, 2.2, 2.3**
  - [x] 1.3 Add polygon fill to `area/compute-area.ts`
    - `shape?: "path" | "lasso"` on `AreaStrokeInput`; even-odd scanline fill on the 2 px grid; OR with other Strokes, rectangles and base shape; keep tracing and simplification unchanged
    - _Requirements: 1.3, 1.4, 4.3, 4.4, 6.2_
  - [x] 1.4 Write property test for lasso fidelity
    - **Property 1: Lasso fidelity**
    - **Validates: Requirements 1.3, 4.3**
  - [x] 1.5 Write property test for union of lassos
    - **Property 2: Union of lassos**
    - **Validates: Requirements 1.4, 6.2**
  - [x] 1.6 Write property test for valid Area output
    - **Property 4: Computed Area is always valid**
    - **Validates: Requirements 4.4**
  - [x] 1.7 Write property test for host translation invariance
    - **Property 5: Host translation invariance**
    - **Validates: Requirements 4.8**

- [x] 2. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 3. Switch the draft and paint surface to lassos
  - [x] 3.1 Update `paint/markup-draft.ts`
    - Add `"lasso"` to `StrokeShape`; `beginStroke` without `brush`; `endStroke` returning `LassoResult`; point cap at 2000; export `MAX_LASSOS`
    - _Requirements: 1.3, 1.4, 2.1, 2.2, 2.3, 2.4, 2.5, 4.8_
  - [x] 3.2 Write property test for undo
    - **Property 3: Undo restores the previous region**
    - **Validates: Requirements 3.1**
  - [x] 3.3 Update `area/area-builder.ts` to pass `shape` and handle `brush` 0
    - _Requirements: 4.1, 4.3, 4.8_
  - [x] 3.4 Update `paint/paint-surface.ts`
    - Remove `brush` and `onPointerPosition`; report `LassoResult`; tiny with no Markup falls back to the Element_Tool click; Escape cancels a Lasso in progress
    - _Requirements: 1.1, 1.5, 1.7, 2.1, 2.2, 2.3, 3.2_
  - [x] 3.5 Update `paint/paint-layer.ts`
    - Translucent fill and dashed outline with closing segment; remove brush preview; crosshair cursor; no animation under reduced motion
    - _Requirements: 1.2, 1.6, 4.5, 7.2, 7.3_
  - [x] 3.6 Update `area/compute-area.ts` bounds and `markup-edit.ts` for `brush` 0 lassos
    - _Requirements: 6.2_

- [x] 4. Remove the brush from tools and UI
  - [x] 4.1 Update `tools/tool-model.ts` and `tool-controller.ts`
    - Remove brush types, state, shortcuts and `setBrush`; add the Escape step for a Lasso in progress; add notices for degenerate Lassos and the Lasso limit; announce Lasso counts
    - _Requirements: 2.3, 2.4, 3.2, 3.3, 3.4, 5.1, 5.3, 5.4, 7.1_
  - [x] 4.2 Update `tools/tool-switcher.ts`, `init.ts` and `styles.ts`
    - Label "Lasso"; remove the brush radio group, preview wiring and CSS; add lasso styles
    - _Requirements: 5.1, 5.2, 7.1_
  - [x] 4.3 Update existing tests that reference brush behavior
    - Replace brush gestures with lasso gestures; delete brush size tests
    - _Requirements: 1.5, 1.7, 3.1, 3.4, 4.2, 4.6, 5.3, 6.2_

- [x] 5. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 6. Add edge-case, smoke and integration coverage
  - [x] 6.1 Write edge-case tests
    - Collinear path, 50 Lasso limit, 2000 point cap, forced `too_complex` keeps Lassos
    - _Requirements: 2.3, 2.4, 2.5, 4.7_
  - [x] 6.2 Write smoke tests
    - No brush group, preview or `[`/`]` action; label "Lasso"; no change to Prisma, API, Bridge or Host_Interface files
    - _Requirements: 1.6, 5.1, 5.2, 5.3, 6.3_
  - [x] 6.3 Update demo acceptance scenarios to draw a lasso
    - Keep the legacy Widget scenario unchanged
    - _Requirements: 1.1, 4.1, 6.1, 6.4_

- [x] 7. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked `*` are optional tests. Property tests run at least 100 iterations with fast-check.
- Task 3.4 and 3.5 depend on 3.1. Task 4.3 depends on 4.1 and 4.2 because old brush tests fail until the brush is removed.

## Task Dependency Graph

```json
{
"waves": [
  { "id": 0, "tasks": ["1.1"] },
  { "id": 1, "tasks": ["1.2", "1.3"] },
  { "id": 2, "tasks": ["1.4", "1.5", "1.6", "1.7"] },
  { "id": 3, "tasks": ["2"] },
  { "id": 4, "tasks": ["3.1"] },
  { "id": 5, "tasks": ["3.2", "3.3", "3.4", "3.5", "3.6"] },
  { "id": 6, "tasks": ["4.1"] },
  { "id": 7, "tasks": ["4.2"] },
  { "id": 8, "tasks": ["4.3"] },
  { "id": 9, "tasks": ["5"] },
  { "id": 10, "tasks": ["6.1", "6.2", "6.3"] },
  { "id": 11, "tasks": ["7"] }
]
}
```
