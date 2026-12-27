# Implementation Plan: Annotation tools

## Overview

The plan builds the feature from the shared contracts outwards. The Area and Group formats, API schemas and Bridge messages come first, because every other part depends on them. The database and API changes follow, so the server accepts and protects the new data before any client sends it. The annotation package is then built in four steps: drawing input, Area computation, rendering, and the group, reattach and edit flows. The Widget, Dashboard and Review_Workspace integrations and the Acceptance_Suite come last.

Implementation language is TypeScript throughout, as in the design. Property tests use fast-check with Vitest, at least 100 runs each, tagged `// Feature: annotation-tools, Property N: <title>`. Property numbers refer to the Correctness Properties in design.md.

## Tasks

- [ ] 1. Build the shared contracts
  - [ ] 1.1 Implement the Area schema, printer and parser
    - `packages/shared/src/area.ts`: `AreaV1` types, limits (`MAX_AREA_BYTES` 8192 excluding Content_Anchors, 64 vertices per polygon, 10 Arrows, 3 Content_Anchors), `parseAreaValue`, `parseArea`, `printArea` (fixed key order `version, box, shape, arrows, contentAnchors`, `contentAnchors` omitted when empty, `-0` printed as `0`), `AreaFieldSchema`
    - Version checked first (`unsupported_version`); strict objects (`unknown_field` with path); coordinates in [0, 1]; Content_Anchor boxes in [-1, 2]; each Content_Anchor validated with `parseAnchorValue`; `empty_area` when there is neither a polygon nor an Arrow; `AreaError` shaped like `AnchorError`
    - Export from `packages/shared/src/index.ts`
    - Build Area generators in `packages/shared/test/arbitraries/area.ts` (4-decimal coordinates with forced 0 and 1, 3 to 64 vertex polygons, 0 to 10 Arrows, optional Content_Anchors from the Anchor arbitraries)
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 12.4, 15.12, 19.2_

  - [ ] 1.2 Write property test for the Area round trip
    - **Property 1: Area print and parse round trip**
    - **Validates: Requirements 5.1, 5.4, 14.1, 19.11**

  - [ ] 1.3 Write property test for Area rejection
    - **Property 2: Area parser rejects invalid input**
    - **Validates: Requirements 5.3, 12.4, 15.12, 19.2**

  - [ ] 1.4 Implement the Group format
    - `packages/shared/src/group.ts`: `GroupItemV1`, `GroupV1` (items 2 to n, at least one entry), `parseGroupValue`, `printGroup`, `GroupFieldSchema`; each item's `anchor` and `area` checked by their own parsers
    - Group generators in `packages/shared/test/arbitraries/group.ts`
    - _Requirements: 16.4, 16.13_

  - [ ] 1.5 Write property test for the Group format
    - **Property 3: Group round trip and rejection**
    - **Validates: Requirements 16.13**

  - [ ] 1.6 Extend API schemas, DTOs and permissions
    - `api-schemas.ts`: optional `area` and `group` on `CreateFeedbackInput`; nullable optional `area` and `group` and optional `expectedMarkupVersion` on `PatchFeedbackInput`, with refinements that report `area` or `group` without `anchor`, and `expectedMarkupVersion` missing when `area` or `group` is present
    - `FeedbackDTO`: optional `area`, `group`, `markupVersion`, `markupEditedAt`, `canEditMarkup`; `ErrorResponse` gains optional `current`
    - `permissions.ts`: `canEditMarkup(role, isAuthor)` (author, Owner or Member); `PERMISSIONS` unchanged
    - _Requirements: 6.1, 6.3, 6.4, 16.14, 17.1, 17.9, 20.2, 20.5_

  - [ ] 1.7 Write unit tests for the schema refinements and `canEditMarkup`
    - Every rejected `PATCH` shape reports the named field through `fieldErrors`; mvp bodies still parse to the same output; `canEditMarkup` for each Role and author flag
    - _Requirements: 6.3, 6.4, 17.9, 20.5_

  - [ ] 1.8 Add the new Bridge message types
    - `bridge.ts`: `capabilities`, `feedback.markupState`, `feedback.markupEdited`, `markup.edit.start`, `reattach.item.start`, added to `BridgeMessageSchema`; existing types and payloads unchanged
    - A small `createCapabilityGate()` helper in `packages/shared` that records whether the peer's `capabilities` arrived and refuses to send other new types before it
    - Extend the Bridge arbitraries with the new types
    - _Requirements: 9.3, 16.16, 19.7_

  - [ ] 1.9 Write property test for Bridge isolation
    - **Property 23: New Bridge messages are isolated**
    - **Validates: Requirements 9.3, 16.16, 19.7**

- [ ] 2. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 3. Add storage and API support
  - [ ] 3.1 Add the Prisma fields and migration
    - `prisma/schema.prisma`: `area Json?`, `groupItems Json?`, `markupVersion Int @default(1)`, `markupEditedAt DateTime?` on `Feedback`
    - New migration `prisma/migrations/<timestamp>_annotation_tools/migration.sql` with the four columns and the `area`, `groupItems` and `markupVersion` `CHECK` constraints from the design; the `anchor` column and its `CHECK` untouched
    - _Requirements: 5.6, 11.1, 16.13, 20.1_

  - [ ] 3.2 Write database tests for the migration
    - Migrating a database seeded with mvp rows leaves every existing column unchanged, sets `markupVersion` to 1 and the new JSON and timestamp columns to null; `prisma migrate diff --exit-code` returns 0; the new `CHECK` constraints reject a non-object `area` and a `markupVersion` of 0
    - Confirm the SQL Prisma generates for `markupVersion: { increment: 1 }` (design research note)
    - _Requirements: 5.6, 11.1, 16.13, 20.1_

  - [ ] 3.3 Extend the repository and DTO mapping
    - `apps/web/src/server/services/feedback.ts`: `feedbackSelect` and `FeedbackRow` gain the new fields; `toFeedbackDTO(row, viewer)` adds `area`, `group` (from `groupItems`), `markupVersion`, `markupEditedAt` and `canEditMarkup`
    - Pass the principal and Membership to every DTO builder in routes and `services/dashboard.ts`
    - Add `invalid_area`, `invalid_group` and `markup_conflict` to `API_ERROR_CODES` and the typed errors `InvalidAreaError`, `InvalidGroupError` and `MarkupConflict` (409 carrying `current`) in `errors.ts`
    - _Requirements: 6.5, 6.7, 17.10, 20.2, 20.7_

  - [ ] 3.4 Accept `area` and `group` on Feedback creation
    - `CreateFeedbackBody` adds `area` and `group` as `z.unknown().optional()`; the service validates them after the Anchor and writes nothing on failure; requests without them build the mvp record
    - _Requirements: 6.1, 6.2, 6.4, 6.6, 16.5, 16.14_

  - [ ] 3.5 Implement Markup `PATCH` with the version check
    - `operationForPatch` maps bodies with `area` or `group` and no `status` to `feedback.reattach`
    - `patchFeedback`: 403 when the body has a non-null `area` or a `group` key and `canEditMarkup` is false; anchor-only bodies clear `area` and keep `groupItems`; any of `anchor`, `area` or `group` increases `markupVersion` in the same `UPDATE`; an `area` or `group` key sets `markupEditedAt`
    - `updateFeedback` adds `markupVersion = expectedMarkupVersion` to the `WHERE`; on zero rows with an expected version, re-read and throw `MarkupConflict` with the current DTO; Status-only and mvp bodies keep their existing behavior
    - _Requirements: 6.3, 10.2, 10.3, 10.5, 16.12, 17.6, 17.9, 17.10, 20.3, 20.4, 20.5, 20.6, 20.7, 20.8_

  - [ ] 3.6 Write property test for unchanged mvp behavior
    - **Property 18: Requests without new fields behave as before**
    - **Validates: Requirements 6.2, 6.7, 10.5, 11.5, 16.14**

  - [ ] 3.7 Write property test for the Markup `PATCH` permission matrix
    - **Property 19: Markup `PATCH` permission matrix**
    - **Validates: Requirements 6.5, 10.1, 16.12, 17.1, 17.9**

  - [ ] 3.8 Write property test for the Markup_Version counter
    - **Property 20: Markup_Version follows a counter model**
    - **Validates: Requirements 20.1, 20.3, 20.4**

  - [ ] 3.9 Write property test for stale versions
    - **Property 21: Stale versions never write**
    - **Validates: Requirements 20.6, 20.7**

  - [ ] 3.10 Write property test for legacy readers
    - Run the new DTOs through the mvp Widget `asFeedback` check and the unchanged FeedbackStore code path
    - **Property 22: Legacy readers see valid element Feedback**
    - **Validates: Requirements 11.3, 15.11, 16.15, 17.13, 19.9**

  - [ ] 3.11 Write API route tests
    - Create with and without `area` and `group`; each invalid `area` and `group` reason; reattach with `area`; unchanged responses without the new fields; every row of the design's `PATCH` table; 409 body with `current`; 413 for an oversized Group
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.6, 14.3, 16.7, 20.5, 20.7_

  - [ ] 3.12 Write database concurrency tests
    - Two Markup `PATCH`es with the same `expectedMarkupVersion` on separate connections: exactly one 200 and one 409, repeated 20 times; a Status change between two Markup `PATCH`es causes no conflict
    - _Requirements: 20.4, 20.6, 20.13_

- [ ] 4. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 5. Build the drawing tools in the annotation package
  - [ ] 5.1 Extend the Host_Interfaces and Review_Mode states
    - `hosts.ts`: `MarkupPatch`, optional `ApiClient.patchMarkup`, optional `current` on failed `ApiResult`, optional `PanelHost` members (`notifyMarkupState`, `notifyMarkupEdited`, `onMarkupEditRequested`, `onItemReattachRequested`); `FeedbackChangeEvent` unchanged
    - `review-mode.ts`: `editMarkup(feedbackId)` state and `startEdit`, reported as on; hooks `onPointerMove` and `onEscape`; no new document or window listener
    - _Requirements: 1.3, 11.2, 11.6_

  - [ ] 5.2 Implement the MarkupDraft model
    - `paint/markup-draft.ts`: Strokes and Arrows relative to their host boxes through an injected `rectOf`; one undo stack for both; `base` shape for edits; limits of 50 Strokes and 10 Arrows; Arrows under 16 px discarded; `tiny` result for a lone Stroke under 8 by 8 px
    - _Requirements: 2.3, 2.5, 2.8, 3.7, 15.3, 15.4, 15.5, 17.3_

  - [ ] 5.3 Write property test for undo and limits
    - **Property 11: MarkupDraft undo and limits follow a list model**
    - **Validates: Requirements 2.3, 2.5, 2.8, 15.3, 15.4, 15.5, 17.3**

  - [ ] 5.4 Write property test for tiny gestures
    - **Property 12: Tiny gestures become clicks only when alone**
    - **Validates: Requirements 3.7**

  - [ ] 5.5 Implement the ToolController, ToolSwitcher and MarkupPanel
    - `tools/tool-controller.ts`: tool, Group toggle and Brush_Size state; Element_Tool on enable; draft and Composer kept across switches; shortcuts ignored in editable targets and the Composer; the design's Escape order; reattach-mode tool rules; full teardown on off and destroy
    - `tools/tool-switcher.ts`: native buttons with `aria-pressed`, Brush_Size radiogroup, Undo, Clear, Done, "Hide areas", Arrow list with Delete, design-token focus ring, polite live region for tool changes, counts and Done results
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 2.4, 2.10, 13.3, 15.5, 15.10, 16.1_

  - [ ] 5.6 Implement the PaintSurface
    - `paint/paint-surface.ts`: viewport `div` with `touch-action: none`, mounted only for the Area_Tool and Arrow_Tool and disabled while a Markup Composer is open
    - Route surface events inside the existing capture listeners with `ui.shadow.elementFromPoint`; stop them from reaching host handlers; primary button with mouse or pen only; pointer capture
    - Wheel forwarding to nested scroll containers; edge auto-scroll that keeps adding points; layer sampling every 8 px with a cached `fixedContainerOf`
    - Verify the closed-shadow-root `elementFromPoint` and wheel behavior from the design research notes in Chromium, Firefox and Safari
    - _Requirements: 2.1, 2.6, 2.9, 3.3, 15.1, 18.1, 18.4_

  - [ ] 5.7 Implement the PaintLayer and brush preview
    - `paint/paint-layer.ts`: viewport canvas scaled by `devicePixelRatio` at 40% opacity, a separate opaque Arrow canvas with halo and arrowhead, at most one draw per animation frame, incremental drawing during a Stroke, full redraw after scroll, resize and undo; brush preview ring; numbered outlines for draft Group_Items
    - _Requirements: 2.2, 2.3, 2.7, 12.1, 15.2, 15.6, 16.3_

  - [ ] 5.8 Implement keyboard Markup
    - `paint/keyboard-markup.ts`: focusable surface; rectangle moved and resized with arrow keys and Shift (Alt for 1 px steps), confirmed with Enter; Arrow start and end points placed with arrow keys and Enter; host and layer samples from the rectangle corners and center; live-region announcements
    - _Requirements: 13.1, 13.2, 13.3_

  - [ ] 5.9 Write property test for tool switching
    - **Property 13: Tool switching keeps state and listeners**
    - **Validates: Requirements 1.3, 1.4, 1.7, 1.8, 12.2**

  - [ ] 5.10 Write property test for the Escape order
    - **Property 14: Escape order**
    - **Validates: Requirements 2.10, 15.10, 17.7**

  - [ ] 5.11 Write unit tests for the switcher, surface and keyboard Markup
    - Buttons, `aria-pressed`, shortcuts, focus ring and live-region text; secondary, middle and touch input ignored; host handlers not called; toolbar and Pin events untouched; wheel forwarding; auto-scroll start and stop; keyboard rectangle and Arrow flows
    - _Requirements: 1.1, 1.2, 1.5, 2.1, 2.6, 2.9, 13.1, 13.2, 13.3, 14.2_

- [ ] 6. Build Area computation and the Done flow
  - [ ] 6.1 Implement `computeArea`
    - `area/compute-area.ts`: 2 px raster grid (larger cells above 2,000,000 cells), capsule rasterization of Strokes, even-odd fill of base shapes, marching-squares contours with holes, Ramer-Douglas-Peucker with doubling tolerance bounded by 4 px total error, `too_complex` when the limits cannot be met, conversion to rounded fractions of the reference box
    - Time-sliced execution in chunks of at most 8 ms
    - _Requirements: 5.5, 12.1, 15.7, 15.8_

  - [ ] 6.2 Write property test for the shape tolerance
    - **Property 4: Computed shapes stay within tolerance**
    - **Validates: Requirements 5.5, 3.1**

  - [ ] 6.3 Write property test for computed Area validity
    - **Property 5: Computed Areas are valid or explicitly refused**
    - **Validates: Requirements 5.3, 5.5, 15.7**

  - [ ] 6.4 Implement Reference element choice and the layer check
    - `area/reference.ts`: `fixedContainerOf`, `chooseReference` (walk up from the lowest common ancestor of the stroke hosts until the box contains the Markup; stop at the Fixed_Container in a fixed layer; skip the UiRoot), and the single-layer check that returns `mixed_layers`
    - _Requirements: 4.1, 4.4, 18.1, 18.2, 18.3, 18.6_

  - [ ] 6.5 Write property test for the Reference element
    - **Property 7: The Reference element is the deepest containing ancestor**
    - **Validates: Requirements 4.1, 18.2**

  - [ ] 6.6 Write property test for the layer check
    - **Property 8: Layer check accepts exactly single-layer Markup**
    - **Validates: Requirements 18.2, 18.3, 18.8**

  - [ ] 6.7 Implement broad anchor detection and Content_Anchors
    - `area/content-anchors.ts`: `isBroad`; candidate descendants up to depth 4; scores from a summed-area table over the raster mask; 25% score threshold; stable-attribute-first ordering; no ancestor and descendant pairs; at most 3; boxes stored in Reference fractions
    - _Requirements: 19.1, 19.2, 19.3_

  - [ ] 6.8 Write property test for Content_Anchor selection
    - **Property 9: Content_Anchor selection**
    - **Validates: Requirements 19.1, 19.2**

  - [ ] 6.9 Implement AreaBuilder and connect Done to the Composer
    - `area/area-builder.ts`: the eight `build` steps of the design, returning `empty`, `mixed_layers`, `too_complex`, `anchor_failed` or an Anchor and Area with a `broad` flag
    - `composer.ts`: `openFor({ rect, anchor, area?, group? })` with `placeBeside`, `area` and `group` sent through `createFeedback`, cancel returning the draft, success clearing it
    - The ToolController shows each error message from the design's client error table and keeps the draft; the broad notice still lets the Composer open
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 4.2, 4.3, 15.7, 15.8, 19.3_

  - [ ] 6.10 Write unit tests for the Done flow
    - Empty Done message; each error keeps the draft and Review_Mode on; `openFor` placement and payload; cancel keeps Strokes; success clears the PaintLayer; tiny gesture selects the element
    - _Requirements: 3.1, 3.2, 3.4, 3.5, 3.6, 3.7, 14.2_

- [ ] 7. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 8. Render Area_Highlights and Pins
  - [ ] 8.1 Extend the FeedbackStore
    - `feedback-store.ts`: entries carry parsed Markup, per-item Anchors and targets and resolved Content_Anchor targets; each part parsed separately so invalid parts are dropped; `located` uses the first resolved item; `reresolve` retries items and Content_Anchors; `applyMarkup(dto)` and `itemsFor(id)`
    - _Requirements: 8.1, 8.2, 11.4, 16.10, 16.11_

  - [ ] 8.2 Write property test for independent item resolution
    - **Property 16: Group items resolve independently**
    - **Validates: Requirements 16.10, 16.11**

  - [ ] 8.3 Write property test for invalid stored Markup
    - **Property 17: Invalid stored Markup degrades without data loss**
    - **Validates: Requirements 8.2, 16.13**

  - [ ] 8.4 Implement the MarkupResolver
    - `render/markup-resolver.ts`: `placeArea(area, refRect, contentRects)` with the reference mapping, the affine map of the first resolved Content_Anchor, the Moved decision (none resolved, or more than 32 px disagreement) and null when the Area is outside the element's visible box
    - _Requirements: 7.3, 8.3, 8.4, 15.9, 19.4, 19.5, 19.6_

  - [ ] 8.5 Write property test for placement
    - **Property 6: Placement follows the Reference element**
    - **Validates: Requirements 7.3, 8.4, 15.9**

  - [ ] 8.6 Write property test for Content_Anchor placement
    - **Property 10: Content_Anchor placement and the Moved decision**
    - **Validates: Requirements 19.4, 19.5, 19.6**

  - [ ] 8.7 Implement the AreaHighlightRenderer
    - `render/area-highlight.ts`: one SVG layer with `pointer-events: none`; even-odd paths with fill, outline and halo; Arrow polygons; updates in the PositionLoop frame only for changed boxes; clip to the Fixed_Container box; full and low emphasis states with a non-color cue; "Hide areas" persisted through `Storage`; reduced-motion styles
    - _Requirements: 7.1, 7.3, 7.4, 7.6, 7.7, 7.8, 8.3, 13.4, 18.5, 18.6_

  - [ ] 8.8 Extend the PinRenderer
    - Pins keyed by Feedback and item index; Area Pins at the placed top-left of `box`, clamped into the viewport while any part is visible; `n.k` labels for Group_Feedback; "!" badge and "may have moved" in the `aria-label`; activating any Pin opens the thread and emphasizes every item
    - _Requirements: 7.2, 7.5, 15.8, 16.8, 16.9, 19.5_

  - [ ] 8.9 Write property test for Group Pin labels
    - **Property 15: Group Pin labels**
    - **Validates: Requirements 16.8**

  - [ ] 8.10 Write property test for Area Pin placement
    - **Property 24: Area Pin placement**
    - **Validates: Requirements 7.2, 15.8**

  - [ ] 8.11 Write unit tests for rendering
    - Highlight ignores pointer events; emphasis on hover, focus and `thread.select`; "Hide areas" persisted; reduced-motion styles; clip-path for fixed containers; unlocated Reference element; contrast of highlight and Arrow outline token pairs at 3:1 or more
    - _Requirements: 7.4, 7.6, 7.7, 8.1, 8.3, 13.4, 14.2, 15.6, 18.6_

- [ ] 9. Add grouping, reattach and Markup editing
  - [ ] 9.1 Implement the GroupDraft and GroupList
    - `group/group-draft.ts`: Group_Items from element clicks, Area Done and Arrow release while the toggle is on; numbered list with Remove and Clear; one Composer for the Group; single item sent without `group`; Page change confirmation; 413 message keeping the draft; per-item layer check
    - _Requirements: 16.2, 16.3, 16.4, 16.5, 16.6, 16.7, 18.8_

  - [ ] 9.2 Extend the reattach flow
    - "Select element" sends `patchMarkup` with `area: null` and the version, or the mvp `reattach` without `patchMarkup`; "Repaint" shown only with `patchMarkup` and `canEditMarkup`; `startItem(id, index)` sends the full `anchor`, `area` and `group`; 409 opens the ConflictDialog; other failures keep the mvp behavior
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 16.12_

  - [ ] 9.3 Implement the MarkupEditFlow
    - `markup-edit.ts`: entry shown only with `canEditMarkup`, a located item and `patchMarkup`; stored highlights and Pins hidden during the edit; stored Markup loaded as `base` and draft Arrows; matching tool activated; element replacement; Group item editing with Primary_Item promotion and `group: null` for one item; one `patchMarkup` on save; cancel sends nothing; failures keep the draft open
    - _Requirements: 17.1, 17.2, 17.3, 17.4, 17.5, 17.6, 17.7, 17.8, 17.12, 19.8_

  - [ ] 9.4 Implement the ConflictDialog
    - `conflict.ts`: `role="alertdialog"` with ghost drawing of `current`; "Use theirs" applies `current`; "Keep mine" resends with `current.markupVersion`; a second conflict shows the dialog again; no automatic retry; focus trap, Escape keeps the dialog and the live region announces the conflict
    - _Requirements: 20.9, 20.10, 20.11, 20.12_

  - [ ] 9.5 Wire the new components into `initAnnotation` and the In_Page_Panel
    - Create the ToolController, layers, renderers and flows in `init.ts`; route selections through the Group toggle; destroy everything in `destroy()`; In_Page_Panel shows "Area", "Group · N items", "Markup edited", "May have moved", per-item "Unlocated" with Reattach, and "Edit markup"
    - _Requirements: 1.7, 9.1, 12.2, 12.3, 16.10, 17.1, 17.11, 19.5_

  - [ ] 9.6 Write unit tests for grouping, reattach, editing and conflicts
    - Single-item Group sends no `group`; Page change confirmation; Repaint visibility; element reattach payload; per-item reattach payload; edit entry visibility; hidden stored highlight; Primary_Item promotion; cancel sends nothing; both conflict choices; second conflict; listener cleanup after Review_Mode off and destroy
    - _Requirements: 10.1, 10.3, 12.2, 14.2, 16.4, 16.6, 16.12, 17.1, 17.2, 17.5, 17.7, 20.10, 20.11, 20.13_

- [ ] 10. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 11. Integrate with the Widget, Dashboard and Review_Workspace
  - [ ] 11.1 Extend the Widget ApiClient
    - `apps/widget/src/api-client.ts`: `patchMarkup` with the `MarkupPatch` body and a 10-second timeout; `markup_conflict` mapped to `kind: "conflict"` with its message and `current`; `project_archived` message unchanged
    - _Requirements: 10.2, 17.6, 20.9_

  - [ ] 11.2 Extend the Widget Bridge PanelHost
    - `apps/widget/src/bridge-panel.ts`: send `capabilities` after the handshake; implement `notifyMarkupState`, `notifyMarkupEdited`, `onMarkupEditRequested` and `onItemReattachRequested` through the capability gate
    - _Requirements: 9.2, 9.3, 16.16, 19.7_

  - [ ] 11.3 Write unit tests for the Widget changes
    - `patchMarkup` body and timeout; conflict mapping with `current`; no new message type sent before the workspace's `capabilities`; old workspace keeps working
    - _Requirements: 9.3, 20.9_

  - [ ] 11.4 Add Dashboard indicators
    - `feedback-browser.tsx` and `thread-view.tsx`: "Area", "Group · N items" and "Markup edited" text badges with neutral badge tokens; filters unchanged
    - _Requirements: 9.1, 9.4, 16.16, 17.11_

  - [ ] 11.5 Extend the Review_Workspace
    - `bridge-controller.ts` and `review-workspace.tsx`: send `capabilities`; store `feedback.markupState`; show "May have moved" and per-item "Unlocated" with a Reattach button sending `reattach.item.start`; show "Edit markup" when the Widget announced support and the DTO allows it; refetch the thread on `feedback.markupEdited`
    - _Requirements: 9.2, 9.3, 16.10, 16.16, 17.1, 19.7_

  - [ ] 11.6 Write component tests for the Dashboard and Review_Workspace
    - Badges and text labels; filters unchanged for Area_Feedback; Moved and Unlocated item states; Edit and item Reattach messages; no new messages to a Widget without `capabilities`
    - _Requirements: 9.1, 9.3, 9.4, 16.16, 17.11, 19.7_

- [ ] 12. Build the demo changes and the acceptance scenarios
  - [ ] 12.1 Prepare the Demo_Site and the legacy Widget build
    - `apps/demo`: sticky header with `data-review-id="site-header"`; `?order=reversed` swapping the `features` and `contact` sections; `widgetSrc` override outside production
    - CI step that builds the Widget from the merge-base with `main` and serves it as `/legacy/widget.js`
    - _Requirements: 14.5, 18.9, 19.11_

  - [ ] 12.2 Write acceptance tests for creating and editing Markup
    - Paint an area and draw an Arrow, submit, reload, and see the highlight and Pin in place, also after scroll and resize; group three elements and see Pins 1.1 to 1.3 for one thread; edit Markup to add an Arrow and see "Markup edited" with the same thread
    - _Requirements: 7.1, 7.2, 7.3, 14.4, 16.17, 17.14_

  - [ ] 12.3 Write the compatibility acceptance test
    - Load Area and Group Feedback in the legacy Widget build and see one element Pin at the Primary_Item with other Feedback intact
    - _Requirements: 11.3, 14.5, 15.11, 16.15_

  - [ ] 12.4 Write acceptance tests for fixed elements and broad anchors
    - Paint over the sticky header, scroll, and see the highlight stay on it; Markup crossing header and content is refused; paint across two sections, reverse their order, reload, and see the highlight follow the content
    - _Requirements: 18.3, 18.9, 19.11_

  - [ ] 12.5 Write acceptance tests for conflicts, accessibility and cleanup
    - Two browser contexts edit the same Area_Feedback and the second resolves the conflict with "Keep mine"; keyboard-only area and Arrow creation with an axe scan of the toolbar and dialogs; Review_Mode off leaves links and handlers working with no surface left; 50 Strokes under 4x CPU throttling have no long task over 50 ms
    - _Requirements: 1.5, 1.7, 12.1, 12.2, 13.1, 13.2, 20.13_

- [ ] 13. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- The Task Dependency Graph puts one task in each wave, in document order, so "Run all tasks" runs the tasks one at a time. Parallel tasks share one working directory, so the `commit-after-spec-task` hook could not tell their files apart. Running one task at a time gives each commit only its own task's files.
- Each property test lives in its own file named `<module>.at-p<N>.test.ts` (for example `area.at-p1.test.ts`), so the names do not collide with mvp property files.
- The existing mvp unit, database and acceptance tests must keep passing without changes to their expectations (Req 11.5). Run them at every checkpoint.
- The migration in task 3.1 only adds columns and constraints, so it can be deployed before the new code (expand, then contract).
- Items the design marks for verification (closed-shadow-root `elementFromPoint`, wheel over fixed elements, `getCoalescedEvents`, Prisma `increment` SQL) are checked in the tasks that depend on them: 5.6 and 3.2.
- Database tests need a disposable PostgreSQL reachable through `DATABASE_URL` and `DIRECT_URL`, as in the mvp.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["1.3"] },
    { "id": 3, "tasks": ["1.4"] },
    { "id": 4, "tasks": ["1.5"] },
    { "id": 5, "tasks": ["1.6"] },
    { "id": 6, "tasks": ["1.7"] },
    { "id": 7, "tasks": ["1.8"] },
    { "id": 8, "tasks": ["1.9"] },
    { "id": 9, "tasks": ["2"] },
    { "id": 10, "tasks": ["3.1"] },
    { "id": 11, "tasks": ["3.2"] },
    { "id": 12, "tasks": ["3.3"] },
    { "id": 13, "tasks": ["3.4"] },
    { "id": 14, "tasks": ["3.5"] },
    { "id": 15, "tasks": ["3.6"] },
    { "id": 16, "tasks": ["3.7"] },
    { "id": 17, "tasks": ["3.8"] },
    { "id": 18, "tasks": ["3.9"] },
    { "id": 19, "tasks": ["3.10"] },
    { "id": 20, "tasks": ["3.11"] },
    { "id": 21, "tasks": ["3.12"] },
    { "id": 22, "tasks": ["4"] },
    { "id": 23, "tasks": ["5.1"] },
    { "id": 24, "tasks": ["5.2"] },
    { "id": 25, "tasks": ["5.3"] },
    { "id": 26, "tasks": ["5.4"] },
    { "id": 27, "tasks": ["5.5"] },
    { "id": 28, "tasks": ["5.6"] },
    { "id": 29, "tasks": ["5.7"] },
    { "id": 30, "tasks": ["5.8"] },
    { "id": 31, "tasks": ["5.9"] },
    { "id": 32, "tasks": ["5.10"] },
    { "id": 33, "tasks": ["5.11"] },
    { "id": 34, "tasks": ["6.1"] },
    { "id": 35, "tasks": ["6.2"] },
    { "id": 36, "tasks": ["6.3"] },
    { "id": 37, "tasks": ["6.4"] },
    { "id": 38, "tasks": ["6.5"] },
    { "id": 39, "tasks": ["6.6"] },
    { "id": 40, "tasks": ["6.7"] },
    { "id": 41, "tasks": ["6.8"] },
    { "id": 42, "tasks": ["6.9"] },
    { "id": 43, "tasks": ["6.10"] },
    { "id": 44, "tasks": ["7"] },
    { "id": 45, "tasks": ["8.1"] },
    { "id": 46, "tasks": ["8.2"] },
    { "id": 47, "tasks": ["8.3"] },
    { "id": 48, "tasks": ["8.4"] },
    { "id": 49, "tasks": ["8.5"] },
    { "id": 50, "tasks": ["8.6"] },
    { "id": 51, "tasks": ["8.7"] },
    { "id": 52, "tasks": ["8.8"] },
    { "id": 53, "tasks": ["8.9"] },
    { "id": 54, "tasks": ["8.10"] },
    { "id": 55, "tasks": ["8.11"] },
    { "id": 56, "tasks": ["9.1"] },
    { "id": 57, "tasks": ["9.2"] },
    { "id": 58, "tasks": ["9.3"] },
    { "id": 59, "tasks": ["9.4"] },
    { "id": 60, "tasks": ["9.5"] },
    { "id": 61, "tasks": ["9.6"] },
    { "id": 62, "tasks": ["10"] },
    { "id": 63, "tasks": ["11.1"] },
    { "id": 64, "tasks": ["11.2"] },
    { "id": 65, "tasks": ["11.3"] },
    { "id": 66, "tasks": ["11.4"] },
    { "id": 67, "tasks": ["11.5"] },
    { "id": 68, "tasks": ["11.6"] },
    { "id": 69, "tasks": ["12.1"] },
    { "id": 70, "tasks": ["12.2"] },
    { "id": 71, "tasks": ["12.3"] },
    { "id": 72, "tasks": ["12.4"] },
    { "id": 73, "tasks": ["12.5"] },
    { "id": 74, "tasks": ["13"] }
  ]
}
```
