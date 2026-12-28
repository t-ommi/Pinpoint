# Design Document: Annotation tools

## Overview

This design adds three ways to point at things in Pinpoint feedback: the Area_Tool (paint a region), the Arrow_Tool (draw arrows) and the Group_Tool (collect several selections into one Feedback item). It also covers editing Markup after submission, fixed and sticky elements, large regions anchored to broad elements, and a version check for concurrent Markup changes. It implements Requirements 1 to 20 of this spec on top of the `pinpoint-mvp` design, which stays in force for everything not named here.

The design rests on four decisions:

1. **The Anchor stays the source of truth for old clients.** Every Feedback still has one valid Anchor v1 in `anchor`. Areas, Group_Items and Content_Anchors live in new nullable columns. A Legacy_Widget reads `anchor` and nothing else, so it renders every new Feedback as element Feedback (Req 11.3, 15.11, 16.15).
2. **Geometry is stored as fractions of an element's box.** Every coordinate in an Area is a number in [0, 1] relative to the Reference_Anchor element's border box. Rendering multiplies by the element's current box, so the Area follows the element when it moves or resizes, independent of the viewport (Req 7.3, 8.4, 15.9).
3. **Painting reuses the existing listener set.** The Area_Tool and Arrow_Tool add a full-viewport capture surface inside the Pinpoint_UI_Root. Its pointer events are handled inside the document-level capture listeners that `ReviewModeController` already registers, so no document listener is added (Req 1.3, 12.2).
4. **New contracts are additive.** New API fields, Host_Interface members and Bridge messages are optional or new. Old requests, old clients and old Bridge peers see no change (Req 6.7, 9.3, 11.2).

### Key design decisions

| Decision | Choice | Rationale |
| --- | --- | --- |
| Painting input | A `div` capture surface (`pointer-events: auto`, `touch-action: none`) under the Pins and toolbar in the shadow root, active only while the Area_Tool or Arrow_Tool is active | Host elements never receive the pointer events, and pen input does not pan the page. The Element_Tool path does not change, because the surface is not mounted for it (Req 1.7, 2.1, 2.9, 11.2). |
| Stroke coordinates while drawing | Each Stroke and Arrow is stored relative to the border box of the host element under its first point (the stroke host) | One rule covers page scroll, nested scroll containers, fixed and sticky elements and auto-scroll. The layer redraws each Stroke at `hostRect + offset` (Req 2.6, 2.7, 18.4). |
| Live drawing | One `<canvas>` sized to the viewport with `devicePixelRatio`, redrawn in at most one animation frame | Thousands of points stay cheap. Strokes are drawn opaque on a canvas with CSS opacity, so overlapping Strokes do not darken (Req 12.1). |
| Stored Area_Highlights | One `<svg>` layer with a `<path fill-rule="evenodd">` per Area and computed arrow polygons, positions written in the PositionLoop frame | Crisp at any zoom, cheap per-Feedback emphasis, and arrowheads keep their shape under non-uniform scaling because they are computed in pixels (Req 7.1, 7.4, 15.6). |
| Area shape | Rasterize the Markup into a 2 px grid, trace contours with marching squares, simplify with Ramer-Douglas-Peucker | Gives a bounded, valid polygon set with holes and a provable distance bound. All of it is a pure function, so property tests cover it (Req 5.5). |
| Reference element | Walk up from the lowest common ancestor of all stroke hosts until an element's box contains the Markup bounding box | Uses elements the reviewer actually painted on, needs no hit testing of off-screen points, and gives the deepest containing element on that chain (Req 4.1). |
| Fixed and sticky detection | Sample the element under the pointer every 8 px while drawing and record its Fixed_Container | Points are on screen when sampled, so `elementsFromPoint` works. Sampling at Done would miss points that scrolled away (Req 18.1). |
| Broad anchors | Up to 3 Content_Anchors, each storing its element box in Reference fractions; render with the affine map from the stored box to the live box of the first one that resolves | Moves and scales the Area with the content instead of with `body`. Disagreement between Content_Anchors is measurable, which drives the Moved_Indicator (Req 19.4 to 19.6). |
| Group storage | `anchor` and `area` hold the Primary_Item; the new `groupItems` column holds items 2 to n | Old clients keep a correct Anchor. The Primary_Item needs no duplicated data (Req 16.13, 16.14). |
| Concurrency | Integer `markupVersion` checked in the `WHERE` of one `UPDATE` | PostgreSQL re-checks the `WHERE` of a waiting `UPDATE` against the committed row, so two writers with the same version cannot both succeed (Req 20.6). |
| Bridge compatibility | New data only in new message types, sent only after the peer announces support | Existing Bridge payloads are strict Zod objects, so an old receiver rejects unknown fields. New message types are the only additive channel (Req 9.3, see gap 1). |

### Research notes and items to verify before implementation

- **Closed shadow roots and `composedPath()`.** The UiRoot uses `mode: "closed"`, so `event.composedPath()` seen from a document listener stops at the host element. To tell the capture surface from toolbar and Pin events, the controller calls `ui.shadow.elementFromPoint(x, y)` on its own shadow root reference. Verify in Chromium, Firefox and Safari that `ShadowRoot.elementFromPoint` returns shadow-internal nodes for a closed root when called through the root reference.
- **Wheel over a fixed element.** Chromium and Firefox scroll the root scroller when the wheel target is a `position: fixed` element with no scrollable ancestor. Nested scroll containers under the surface do not scroll by themselves. The surface forwards wheel deltas to the nearest scrollable ancestor of the element under the pointer (see PaintSurface). Verify the default root scroll still happens when the listener does not call `preventDefault()`.
- **`getCoalescedEvents()`** is available in Chromium and Firefox and in Safari 17 and later. Fall back to the single event when it is missing.
- **`PointerEvent.pointerType` for pens** is `"pen"` on Windows Ink and iPadOS. `touch-action: none` on the surface is needed to stop pen panning on touch screens.
- **Prisma `updateMany` with `{ increment: 1 }`** compiles to one `UPDATE ... SET "markupVersion" = "markupVersion" + 1 WHERE ...`. Confirm the generated SQL for the installed Prisma 7 version in a database test.
- **Bundle size.** The new annotation code is estimated at 8 to 12 KB gzip. `scripts/check-widget-size.ts` (150 KB budget, mvp Req 10.6) guards it.

### Requirement gaps found during design

These are design interpretations. Gaps 1 to 3 are folded into requirements.md. The others are design defaults that can be confirmed or changed later.

1. **Bridge strictness (Req 9.3, 16.16, 19.7).** The `pinpoint-mvp` Bridge schemas are strict, so an existing receiver discards a known message type that carries an extra field. Optional fields on existing messages would therefore break an old Widget talking to a new Pinpoint_App. The design carries new data in new message types only, and each side sends them only after the peer announces support with a capabilities message. Resolved: Req 9.3, 16.16 and 19.7 now say this.
2. **Repaint reattach versus edit permission (Req 10.2, 17.9).** The server cannot tell a repaint reattach from a Markup_Edit, because both send `anchor` plus a non-null `area`. The design applies one rule: a `PATCH` with a non-null `area` or any `group` key needs the Feedback author or Role Owner or Member. A `PATCH` with `anchor` and `area: null` (reattach to one element, Req 10.3) stays open to every Role, as in `pinpoint-mvp` Req 28.5. The Widget offers "Repaint" in reattach mode only to Users who pass the rule. Reattaching one Group_Item (Req 16.12) sends `group`, so it follows the same rule. Resolved: Req 10.1, 16.12 and 17.9 now say this.
3. **Anchor-only `PATCH` on Area_Feedback.** A Legacy_Widget reattaches with `anchor` only. Keeping the old Area would draw it relative to a different element. The API sets `area` to null on any `PATCH` that has `anchor` and no `area` key, keeps `groupItems`, and increases `markupVersion` (Req 20.3). Resolved: Req 10.5 now says this.
4. **Simplification limits (Req 5.5).** Very detailed Markup can exceed 64 vertices per polygon or 8192 bytes at the 4 px tolerance. The design never stores a shape outside the tolerance. It shows "This area is too detailed. Undo some strokes or use the Group_Tool." and keeps the Strokes.
5. **Tiny gestures (Req 3.7).** A Stroke whose centerline extent is under 8 by 8 CSS pixels is treated as a click only when it is the only Markup. With other Markup present it is kept as a dot.
6. **Moved_Indicator in the Dashboard (Req 19.7).** Content_Anchor resolution happens in the host page, so the indicator is known only while the Review_Workspace has the page loaded. The design shows it in the Review_Workspace sidebar and thread view and does not store it. A stored flag would need a write on every page view.
7. **`markupEditedAt` after a repaint reattach (Req 17.10, 17.11).** The API sets it on every `PATCH` that contains an `area` or `group` key, because it cannot tell the two flows apart (gap 2). A repaint reattach therefore also shows "Markup edited".
8. **Primary_Item Pin label (Req 16.8).** The design labels every Pin of Group_Feedback `n.k`, including the Primary_Item (`3.1`). A Legacy_Widget shows `3` at the same place.
9. **Escape with a draft Group.** Req 2.10 and 15.10 do not cover a draft Group. The design adds one step: Escape with a draft Group of at least one Group_Item and no other Markup asks "Discard N grouped items?" before discarding (assumed).

## Architecture

### Component overview

New components are shaded. Existing components keep their responsibilities.

```mermaid
flowchart TD
    INIT[initAnnotation] --> RM[ReviewModeController<br/>off / select / reattach / editMarkup]
    RM --> CI[ClickInterceptor]
    RM --> TC[ToolController<br/>active tool, Group toggle, Escape order]:::new
    TC --> TS[ToolSwitcher + MarkupPanel UI]:::new
    TC --> PS[PaintSurface<br/>hit target, wheel forwarding, auto-scroll]:::new
    PS --> MD[MarkupDraft<br/>Strokes, Arrows, undo stack]:::new
    MD --> PL[PaintLayer<br/>canvas]:::new
    TC --> KB[KeyboardMarkup]:::new
    TC --> GD[GroupDraft + GroupList]:::new
    TC --> AB[AreaBuilder<br/>computeArea, chooseReference, Content_Anchors]:::new
    AB --> AG[AnchorGenerator]
    AB --> CMP[Composer]
    AB --> RA[Reattach flow]
    AB --> ME[MarkupEditFlow + ConflictDialog]:::new
    INIT --> FS[FeedbackStore<br/>parsed Markup, per-item targets]
    FS --> AR[AnchorResolver]
    FS --> MR[MarkupResolver<br/>Content_Anchors, Moved state]:::new
    MR --> AH[AreaHighlightRenderer<br/>svg layer]:::new
    FS --> PR[PinRenderer<br/>one Pin per Group_Item]
    AH --> PLOOP[PositionLoop]
    PR --> PLOOP
    classDef new fill:#e8f0fe,stroke:#3367d6
```

All new modules live in `packages/annotation/src` and import only `packages/shared` and the Host_Interfaces (Req 11.6). `packages/shared` gains `area.ts` and `group.ts`. `apps/web` gains the storage, API and display changes. `apps/widget` implements the new optional `ApiClient` and `PanelHost` members.

### Flow: paint, confirm, submit

```mermaid
sequenceDiagram
    participant R as Reviewer
    participant PS as PaintSurface
    participant MD as MarkupDraft
    participant AB as AreaBuilder
    participant C as Composer
    participant API as ApiClient
    R->>PS: pointerdown (primary, pen or mouse)
    PS->>MD: beginStroke(host, offset, brush)
    loop pointermove (coalesced)
        PS->>MD: addPoint(offset), sample layer every 8 px
        MD-->>PS: dirty, PaintLayer draws in next frame
    end
    R->>PS: pointerup
    PS->>MD: endStroke (or tiny gesture: click)
    R->>AB: Done
    AB->>AB: layers check (Req 18), chooseReference, computeArea, Content_Anchors if broad
    AB->>C: open(rect, anchor, area)
    R->>C: submit
    C->>API: createFeedback({..., anchor, area})
    API-->>C: FeedbackDTO
    C->>MD: clear draft; store.add renders highlight and Pin
```

### Flow: Markup_Edit with a conflict

```mermaid
sequenceDiagram
    participant A as Reviewer A
    participant B as Reviewer B
    participant API as API
    participant DB as PostgreSQL
    A->>API: PATCH {anchor, area, group, expectedMarkupVersion: 4}
    API->>DB: UPDATE ... WHERE id = $1 AND "markupVersion" = 4
    DB-->>API: 1 row, version 5
    API-->>A: 200 FeedbackDTO (markupVersion 5)
    B->>API: PATCH {..., expectedMarkupVersion: 4}
    API->>DB: UPDATE ... WHERE "markupVersion" = 4
    DB-->>API: 0 rows
    API-->>B: 409 markup_conflict + current Feedback (version 5)
    B->>B: ConflictDialog: Use theirs / Keep mine
    B->>API: Keep mine: PATCH {..., expectedMarkupVersion: 5}
    API-->>B: 200 (version 6)
```

## Components and Interfaces

### packages/shared

#### Area format, printer and parser (`area.ts`)

```ts
export const MAX_AREA_BYTES = 8192;        // excluding contentAnchors (assumed)
export const MAX_POLYGON_VERTICES = 64;    // (assumed)
export const MAX_ARROWS = 10;              // (assumed)
export const MAX_CONTENT_ANCHORS = 3;      // (assumed)

type Fraction = number;                    // 0..1, relative to the Reference_Anchor box
type Box = readonly [x: Fraction, y: Fraction, w: Fraction, h: Fraction];

export type AreaV1 = {
  version: 1;
  box: Box;                                // bounding box of shape and arrows
  shape: readonly (readonly number[])[];   // polygons as flat [x0, y0, x1, y1, ...], even-odd fill
  arrows: readonly (readonly [x1: Fraction, y1: Fraction, x2: Fraction, y2: Fraction])[];
  contentAnchors?: readonly { anchor: Anchor; box: readonly [number, number, number, number] }[];
};

export function parseAreaValue(value: unknown): Result<AreaV1, AreaError>;
export function parseArea(text: string): Result<AreaV1, AreaError>;
export function printArea(area: AreaV1): string;
export const AreaFieldSchema: z.ZodType<AreaV1>;   // for request bodies, like AnchorFieldSchema
```

Validation rules (Req 5.2, 5.3, 15.12, 19.2):

- `version` is checked first and anything other than 1 gives `unsupported_version`, as in the Anchor_Parser.
- Strict objects: unknown keys give `unknown_field` with the key path.
- `box`, polygon and arrow coordinates are finite numbers in [0, 1]. `box` has `w > 0` and `h > 0`.
- Each polygon has 3 to 64 vertices, so its flat array has an even length from 6 to 128.
- At most 10 arrows. At least one polygon or one arrow, otherwise `empty_area`.
- `contentAnchors`: at most 3 entries. Each `anchor` passes `parseAnchorValue`. Each `box` value is a finite number in [-1, 2] (assumed), and `w > 0` and `h > 0`. This box is the Content_Anchor element's box in Reference fractions.
- Size: `utf8ByteLength(printArea({ ...area, contentAnchors: undefined })) <= 8192` gives `too_large` otherwise. Content_Anchors are bounded by the Anchor_Parser's 4096-byte limit each.

`AreaError` has the same shape as `AnchorError`: `{ type: "InvalidArea", reason, path }` with `reason` in `too_large | invalid_json | unsupported_version | unknown_field | invalid_field | empty_area`.

`printArea` writes keys in the order `version, box, shape, arrows, contentAnchors`, leaves `contentAnchors` out when it is absent or empty, prints `-0` as `0`, and prints each Content_Anchor's `anchor` through `printAnchor`'s key order. Equal Areas give identical text (Req 5.4).

Generation rounds every coordinate to 4 decimal places (`Math.round(v * 10000) / 10000`), the same rule the Anchor_Generator uses for `relativeX`. On a 5000 px element that is a 0.5 px step.

#### Group format (`group.ts`)

```ts
export type GroupItemV1 = { anchor: Anchor; area: AreaV1 | null };
export type GroupV1 = { version: 1; items: readonly GroupItemV1[] };   // items 2..n; 1 or more entries
export function parseGroupValue(value: unknown): Result<GroupV1, GroupError>;
export function printGroup(group: GroupV1): string;
export const GroupFieldSchema: z.ZodType<GroupV1>;
```

`items` holds the Group_Items after the Primary_Item, in item order. An empty `items` array is invalid, because a Feedback item with one Group_Item has no Group data (Req 16.4). Each item's `anchor` and `area` pass their own parsers with the Req 5 limits (Req 16.13). The number of items has no limit of its own; the 64 KB request body limit bounds it (Req 16.7, mvp Req 31.3).

#### API schemas (`api-schemas.ts`)

```ts
CreateFeedbackInput = strictObject({ ...existing, area: AreaFieldSchema.optional(), group: GroupFieldSchema.optional() })

PatchFeedbackInput = strictObject({
  status: StatusSchema.optional(),
  anchor: AnchorFieldSchema.optional(),
  area: AreaFieldSchema.nullable().optional(),
  group: GroupFieldSchema.nullable().optional(),
  expectedMarkupVersion: z.number().int().min(1).optional(),
}).superRefine(...)
```

The refinement adds these rules to the existing "provide status or anchor" rule. Each failure reports the named field, so `fieldErrors` gives the usual `validation_failed` body (Req 6.4).

- `area` or `group` without `anchor` reports `area` or `group` (Req 6.3).
- `area` or `group` without `expectedMarkupVersion` reports `expectedMarkupVersion` (Req 20.5).

`FeedbackDTO` gains optional fields so existing implementers of the types still compile:

```ts
area?: unknown | null;            // parsed client-side with parseAreaValue
group?: unknown | null;           // parsed client-side with parseGroupValue
markupVersion?: number;
markupEditedAt?: string | null;
canEditMarkup?: boolean;          // computed for the requesting principal
```

The API always sends all five. A client that gets none of them treats every Feedback as element Feedback (Req 11.4).

#### Permissions (`permissions.ts`)

```ts
export const canEditMarkup = (role: Role, isAuthor: boolean): boolean =>
  isAuthor || roleMeets(role, "Member");      // Owner and Member (assumed), or the author
```

The function is shared, so the API check and the `canEditMarkup` DTO field cannot disagree. `PERMISSIONS` is unchanged: a markup `PATCH` uses `feedback.reattach` (Reviewer) as its route-level minimum, and the service applies `canEditMarkup` after the Feedback is loaded. This keeps the mvp order where 404 comes before 403 (mvp Req 6.13).

#### Bridge additions (`bridge.ts`)

New message types. The existing types and payloads are unchanged.

| Type | Direction | Payload |
| --- | --- | --- |
| `capabilities` | both | `{ markup: 1 }` |
| `feedback.markupState` | widget to workspace | `{ items: [{ id, moved: boolean, groupItems?: [{ located: boolean }] }] }` |
| `feedback.markupEdited` | widget to workspace | `{ feedbackId }` |
| `markup.edit.start` | workspace to widget | `{ feedbackId }` |
| `reattach.item.start` | workspace to widget | `{ feedbackId, itemIndex }` (index 1 or higher; 0 uses `reattach.start`) |

Each side sends `capabilities` right after the handshake completes and sends the other new types only after it has received the peer's `capabilities`. An old peer therefore never receives a type it does not know, except the single `capabilities` message, which its receiver discards with the development-only warning (mvp Req 26.6). Emphasis of an open thread's Area_Highlight and all its Group_Items uses the existing `thread.select` message and needs no new data (Req 9.2, 16.16).

### packages/annotation

#### Host_Interface additions (`hosts.ts`)

All additions are optional, so existing integrations compile and run unchanged (Req 11.2).

```ts
export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; kind: ApiErrorKind; message: string; fields?: string[];
      /** Set on a markup_conflict 409: the current Feedback. */
      current?: FeedbackDTO };

export type MarkupPatch = {
  anchor: Anchor;
  area: AreaV1 | null;
  group?: GroupV1 | null;          // absent: unchanged
  expectedMarkupVersion: number;
};

export interface ApiClient {
  // ...existing members; `createFeedback` input now carries optional `area` and `group`
  patchMarkup?(feedbackId: string, patch: MarkupPatch): Promise<ApiResult<FeedbackDTO>>;
}

export type MarkupStateItem = { feedbackId: string; moved: boolean; groupItemsLocated?: boolean[] };

export interface PanelHost {
  // ...existing members
  notifyMarkupState?(items: MarkupStateItem[]): void;
  notifyMarkupEdited?(feedbackId: string): void;
  onMarkupEditRequested?(cb: (feedbackId: string) => void): Unsubscribe;
  onItemReattachRequested?(cb: (feedbackId: string, itemIndex: number) => void): Unsubscribe;
}
```

`FeedbackChangeEvent` is not extended, because adding a union member would break exhaustive `switch` statements in existing `PanelHost` implementations. `notifyMarkupEdited` is a separate optional method.

Features degrade by capability:

- Without `patchMarkup`, the "Edit markup" control and the "Repaint" reattach choice are hidden. Painting and creating Area_Feedback still work, because they use `createFeedback`.
- Without the `PanelHost` additions, the Widget renders Moved and per-item Unlocated state only in its own UI.

#### ReviewModeController changes

- **New state.** `ReviewModeState` gains `{ kind: "editMarkup"; feedbackId }`. It counts as on for `notifyReviewMode`. `startEdit(feedbackId)` registers the listener set only when coming from `off`, like `startReattach`. The union is internal, so no public type changes.
- **New hooks.** `ReviewModeHooks` gains `onPointerMove?(event, ctx)`, called from the existing `pointermove` capture listener, and `onEscape?(): boolean`, called before the existing Composer and disable handling.
- **Listener set unchanged.** No new listener is added to `document` or `window`, so the set stays the one from mvp Req 11 (Req 1.3).

#### ToolController (`tools/tool-controller.ts`)

State: `{ tool: "element" | "area" | "arrow"; group: boolean; brush: 8 | 24 | 48 }`. On enable, the tool is `element`, the Group toggle is off and the brush is 24 (Req 1.2, 2.4, 16.1).

- **Activation.** `setTool(t)` mounts or unmounts the PaintSurface. It keeps the MarkupDraft, so painted Strokes and Arrows survive a switch between the Area_Tool and the Arrow_Tool (Req 1.8). It keeps an open Composer and its values (Req 1.4).
- **Shortcuts.** These apply only when the key has no Ctrl, Alt or Meta modifier, the event target is not an editable element, and focus is not inside the Composer:

  | Key | Action |
  | --- | --- |
  | `V` | Element_Tool |
  | `B` | Area_Tool |
  | `A` | Arrow_Tool |
  | `G` | Group toggle |
  | `[` and `]` | Brush_Size down and up |
  | `Enter` | Done, when no keyboard selection is in progress |
  | Ctrl+Z or Cmd+Z | Undo |
  | `Delete` | Delete the selected Arrow |
  | Shift+Delete | Clear all Markup |

  All shortcut letters are assumed defaults.
- **Escape order.** `onEscape` applies the first matching step and returns true. With none of them, Escape falls through to the mvp behavior: close the Composer, then turn Review_Mode off.
  1. A Markup_Conflict is shown: keep the conflict dialog and move focus to it. The dialog is modal, so this step comes first and no other step discards Markup behind it.
  2. An Arrow is being drawn: cancel that Arrow only (Req 15.10).
  3. A Stroke is in progress or unsubmitted Markup exists, and no Composer or Markup_Edit is open: discard the Markup and stay in the tool (Req 2.10). In a Markup_Edit, step 5 discards the whole edit draft instead.
  4. A draft Group exists, and no Composer or Markup_Edit is open: ask "Discard N grouped items?" (Discard / Keep). A second Escape while that question is shown discards the Group (gap 9).
  5. A Markup_Edit is open: cancel it (Req 17.7).

  While a Composer is open, steps 3 and 4 are skipped, so Escape closes the Composer first.
- **Reattach mode.** The switcher offers the Element_Tool. It also offers the Area_Tool and Arrow_Tool when the Feedback has an Area, `api.patchMarkup` exists and `canEditMarkup` is true (Req 1.6, 10.1, gap 2).
- **Review_Mode off.** On off or destroy, the controller removes the surface, layer, brush preview, toolbar and surface listeners before returning. The listeners sit on shadow-internal elements and share one `AbortController` (Req 1.7, 12.2).

#### ToolSwitcher and MarkupPanel (`tools/tool-switcher.ts`)

A toolbar fixed at the bottom center of the viewport (assumed) inside the UiRoot.

- **Tool buttons.** One `<button aria-pressed>` per Selection_Tool, plus the Group toggle, also with `aria-pressed`.
- **Area_Tool controls.** A Brush_Size `role="radiogroup"`.
- **Area_Tool and Arrow_Tool controls.** Undo, Clear and Done, plus a "Hide areas" toggle.
- **MarkupPanel.** Lists the draft's Arrows ("Arrow 1", "Arrow 2", each with a Delete button) and, while a draft Group exists, the GroupList.
- **Accessibility.** Every control is a native button reachable with Tab, uses the design-token focus ring and has a text label (Req 1.5).
- **Live region.** A polite region announces tool changes, the Stroke and Arrow counts after each change, and the result of Done (Req 13.3).

#### PaintSurface (`paint/paint-surface.ts`)

**Element and stacking.** A `div` covering the viewport, placed in the shadow root under the Pin layer, toolbar, Composer and panel and above the PaintLayer. Styles: `pointer-events: auto; touch-action: none; cursor: none` for the Area_Tool and `crosshair` for the Arrow_Tool. The surface is hidden (`pointer-events: none`) while a Composer is open for Markup, so the region is fixed until the reviewer cancels (Req 3.3, 3.4).

**Event routing.** Pointer events on the surface are composed, so they reach the existing document capture listeners with the UiRoot host as target. In `onPointerEvent` and `onPointerMove`, when the target is the UiRoot host and a painting tool is active, the controller calls `ui.shadow.elementFromPoint(clientX, clientY)`.

- If the result is the surface, the controller hands the event to the active tool and calls `preventDefault()`, `stopPropagation()` and `stopImmediatePropagation()`. Host listeners registered after Pinpoint do not run, which is the same guarantee and limitation as mvp Req 12 (Req 2.1, 15.1).
- Any other shadow element gets the mvp treatment: the event passes untouched.

**Pointer filtering.** Only `button === 0` with `pointerType` `mouse` or `pen` starts a Stroke or Arrow. Secondary and middle buttons and touch are ignored (Req 2.9). The surface calls `setPointerCapture` on pointerdown. It listens for `lostpointercapture` on itself to end a Stroke that was cancelled.

**Wheel.** A non-passive `wheel` listener on the surface finds the element under the pointer with `elementsFromPoint`, skipping the UiRoot host, then walks to its nearest scrollable ancestor. If that ancestor is not the root scroller and can scroll in the wheel's direction, the listener calls `preventDefault()` and `scrollBy` on it. Otherwise the browser scrolls the root as usual.

**Auto-scroll.** During a Stroke, a pointer within 40 px (assumed) of the top or bottom viewport edge starts a `requestAnimationFrame` loop. The loop scrolls the stroke host's nearest scrollable ancestor (or the root) by `ceil((40 - distance) / 4)` px per frame and adds the current pointer position to the Stroke each frame, so painting continues while the pointer is still (Req 2.6). The loop stops on pointerup, on leaving the edge zone, or at the end of the scroll range.

**Layer sampling.** At pointerdown, and after each 8 px of pointer travel, the surface records the topmost non-UiRoot element from `doc.elementsFromPoint(x, y)`. The first sample becomes the stroke host. Each sample's `fixedContainerOf(element)` adds a layer key (the Fixed_Container element, or the `FLOW` sentinel) to the Stroke's layer set (Req 18.1). A per-Stroke `WeakMap` caches the computed-style walk.

`fixedContainerOf(el)` walks from `el` to `documentElement` and returns the first element whose computed `position` is `fixed` or `sticky`, or null.

#### MarkupDraft (`paint/markup-draft.ts`)

A model with no DOM writes. Elements are opaque handles, and geometry comes in through an injected `rectOf(el)`, so the model runs under property tests.

```ts
type Stroke = { host: Element; points: number[]; brush: number; layers: Set<LayerKey> };   // points: dx, dy pairs relative to host box
type Arrow  = { host: Element; sx: number; sy: number; ex: number; ey: number; layers: Set<LayerKey> };
type BaseShape = { host: Element; polygons: number[][] };   // stored Area loaded for a Markup_Edit, in host px
type Action =
  | { kind: "stroke"; stroke: Stroke }
  | { kind: "arrow"; arrow: Arrow }
  | { kind: "deleteArrow"; arrow: Arrow; index: number }
  | { kind: "clear"; before: Snapshot }
  | { kind: "clearShape"; before: BaseShape | null };
```

- **Undo.** One undo stack covers Strokes and Arrows, so undo reverts the last action of either kind (Req 2.5, 15.5). In a Markup_Edit, the stack starts empty and the stored Markup becomes `base`, so undo reverts only changes made in this edit (Req 17.3).
- **Limits.** `addStroke` refuses the 51st Stroke and `addArrow` the 11th Arrow, each returning `limit_reached`. The controller shows the message and accepts no more until an undo (Req 2.8, 15.4).
- **Short arrows.** `endArrow` discards an Arrow shorter than 16 px (Req 15.3).
- **Tiny gestures.** `endStroke` reports `tiny` when the centerline bounding box is under 8 by 8 px and the Stroke would be the only Markup. The controller then removes the Stroke and runs the Element_Tool selection for the element under the pointer (Req 3.7, gap 5).

#### PaintLayer (`paint/paint-layer.ts`)

**Canvas.** A `<canvas>` fixed to the viewport, scaled by `devicePixelRatio`, with CSS `opacity: 0.4` and `pointer-events: none`.

**Drawing.** On each change, scroll or resize, the layer schedules one frame through the PositionLoop pattern (Req 2.7, 12.1). In that frame it reads each stroke host's `getBoundingClientRect()` once and draws:

- Strokes as round-capped, round-joined polylines of width `brush`, offset by the host's box.
- Base shapes as filled even-odd paths.
- Arrows on a second, fully opaque canvas, so they stay legible: a 3 px line in the accent token over a 5 px white halo, with a 14 px arrowhead (assumed) (Req 15.6).

During an active Stroke, only the new segment is drawn. Everything is redrawn after scroll, resize or undo.

**Brush preview.** A `div` circle of the Brush_Size diameter with a 1 px dark and 1 px light ring, moved with `transform` on each pointer move (Req 2.2).

**Group_Item outlines.** Draft Group_Items are drawn as dashed outlines with a number badge in a shadow `div` layer (Req 16.3).

#### KeyboardMarkup (`paint/keyboard-markup.ts`)

When the Area_Tool or Arrow_Tool is active and focus moves to the surface (it has `tabindex="0"` and `aria-label`), keys define Markup without a pointer (Req 13.1, 13.2).

- **Area_Tool.** A 160 by 96 px rectangle (assumed) appears at the viewport center. Arrow keys move it 8 px, Shift+arrow keys resize it 8 px, and adding Alt makes either step 1 px (assumed). Enter adds the rectangle to the draft as a Stroke with a rectangle shape.
- **Arrow_Tool.** Arrow keys move the start point, Enter fixes it, arrow keys move the end point, and Enter confirms the Arrow.
- **Host and layers.** The rectangle and points stay inside the viewport, so `elementsFromPoint` samples at the corners and the center give the stroke host and layer set.
- **Announcements.** Each step is announced in the live region.

#### AreaBuilder (`area/area-builder.ts`, `area/compute-area.ts`, `area/reference.ts`)

`build(draft, options)` runs on Done (Req 3.1, 15.7) and returns `{ ok: true; anchor; area; rect } | { ok: false; reason }`.

1. **Empty check.** If the draft has no Stroke, Arrow or base shape, return `empty` (Req 3.2).
2. **Layer check.** Take the union of the layer sets. With more than one key, return `mixed_layers`, and the controller shows the Req 18.3 message that suggests the Group_Tool (Req 18.2, 18.3).
3. **Viewport geometry.** Convert every Stroke, Arrow and base shape to viewport pixels with the current host boxes. Compute the bounding box `B`, which includes the brush radius and a 4 px margin around Arrow endpoints.
4. **Reference element.** `chooseReference(hosts, B, layer, rectOf)`:
   - Start at the lowest common ancestor of all hosts.
   - Walk up while the element's box does not contain `B` within 0.5 px.
   - In a Fixed_Container layer, stop at the Fixed_Container and intersect `B` and the Markup with its box (Req 18.2, 18.6).
   - In the page flow, stop at `body`, falling back to `documentElement`.
   - Skip elements inside the UiRoot (Req 4.1).
5. **Area shape.** `computeArea(input, refRect)` (pure, below).
6. **Reference_Anchor.** Generate it with `generateAnchor(ref, centerX(B), centerY(B))`, so `relativeX` and `relativeY` are the center of `B` (Req 4.2, 4.3). On error, return `anchor_failed`, and the controller keeps the Strokes and shows the mvp selection error (Req 3.6).
7. **Content_Anchors.** If `isBroad(ref)`, add Content_Anchors (below) and report `broad: true`, so the controller shows the Req 19.3 notice.
8. **Self-check.** Confirm `parseAreaValue(area).ok`. A failure here is a bug, reported as `too_complex`.

**`computeArea` algorithm.** Coordinates are in viewport pixels.

1. **Grid size.** Choose cell size `c = 2` px. If `B` has more than 2,000,000 cells, use `c = ceil(sqrt(area(B) / 2,000,000))`.
2. **Rasterize.** Paint the Markup into a `Uint8Array` mask:
   - each Stroke segment as a capsule of radius `brush / 2`, testing only the cells in the segment's bounding box;
   - each base shape polygon by even-odd scanline fill;
   - each keyboard rectangle as a filled rectangle.

   Arrows are not rasterized.
3. **Contours.** Trace closed rings with marching squares at the cell-center grid. This gives outer rings and hole rings.
4. **Simplify.** Run Ramer-Douglas-Peucker on each ring, with tolerance `ε` starting at 1 px and doubling while any ring has more than 64 vertices or the printed size is over the limit. Stop when `c·√2 / 2 + ε > 4` px (Req 5.5). Rings whose area is under `c²` are dropped.
5. **Limit check.** If the limits are still exceeded, return `too_complex` (gap 4).
6. **Convert.** Express polygons, Arrows and `B` as fractions of `refRect`, rounded to 4 decimal places and clamped to [0, 1].

Rasterizing and tracing run in slices of at most 8 ms with `setTimeout(0)` between slices, so Done never blocks the main thread for more than 50 ms (Req 12.1). The toolbar shows "Preparing area" during the work, which usually takes under one frame.

**Broad anchors and Content_Anchors.** `isBroad(el)` is true for `html`, `body` and `main`, or when `el`'s box covers more than 50% of `documentElement.scrollWidth × scrollHeight` (Req 19, glossary). In that case:

1. **Candidates.** Descendants of the Reference element up to depth 4 (assumed) whose box intersects `B`, is not Broad, and lies within [-1, 2] in Reference fractions. Elements in the UiRoot are excluded.
2. **Scores.** A summed-area table over the raster mask gives each candidate's painted cell count in O(1). Arrow endpoints add one cell's weight each.
3. **Order.** Keep candidates scoring at least 25% of the best score (assumed). Sort them by whether the Anchor_Generator would set a `stableAttributes` entry (preferred), then by score, then by document order.
4. **Pick.** Take up to 3, skipping any candidate that is an ancestor or descendant of one already chosen (Req 19.1).
5. **Anchors.** Generate each anchor at the element's center. Drop failures. Store `box` as the element's box in Reference fractions (Req 19.2).

#### GroupDraft and GroupList (`group/group-draft.ts`)

**Collecting items.** While the Group toggle is on, each completed selection becomes a Group_Item `{ anchor, area | null, rect }` instead of opening the Composer (Req 16.2):

- an Element_Tool click;
- an Area_Tool Done, which runs AreaBuilder for the current Markup and then clears the draft;
- the release of each Arrow, which runs AreaBuilder for that single Arrow.

**List and submission.** Items are numbered in order and listed in the GroupList with Remove and Clear (Req 16.3). Group Done opens the Composer once, beside the first item's rect (Req 16.4):

- with one item, the Composer sends `{ anchor, area }` and no `group`;
- with more items, the first item goes in `anchor` and `area` and items 2 to n in `group` (Req 16.5).

**Page changes.** When `setPageUrl` reports a new Canonical_URL while a draft Group exists, the controller blocks new items and shows "This group belongs to the previous page. Discard it?". The draft is discarded only on confirmation (Req 16.6).

**Size errors.** A 413 response keeps the draft and shows "This group is too large to save. Remove some items." (Req 16.7).

Each Group_Item runs the Req 18 layer check on its own Markup only, so one Group can mix fixed and scrolling items (Req 18.8).

#### Composer changes

`open(target, anchor)` is unchanged. A new `openFor({ rect, anchor, area?, group? })` places the dialog with `placeBeside(rect, ...)` and sends `area` and `group` with `createFeedback` (Req 3.1, 3.5, 16.4).

- **Cancel.** `onCancel` returns control to the ToolController with the draft intact (Req 3.4).
- **Success.** `onCreated` clears the MarkupDraft and GroupDraft. The store then renders the Area_Highlight and Pins.

#### FeedbackStore changes

`Entry<T>` gains:

```ts
markup: { area: AreaV1 | null; group: GroupItemV1[] };          // parsed; invalid parts dropped
items: { anchor: Anchor; area: AreaV1 | null; target: T | null }[];   // index 0 is the Primary_Item
contentTargets: (T | null)[][];                                 // per item, resolved Content_Anchors
```

`toEntry` parses each part separately:

- An `area` that fails `parseAreaValue` is dropped, and the item renders as element Feedback (Req 8.2).
- A `group` that fails `parseGroupValue` is dropped as a whole, and the Feedback renders from its Primary_Item.
- A Group_Item whose `anchor` fails becomes an unresolved item.

Other rules:

- **Located map.** `located` maps each Feedback id to the first resolved item's target. A Feedback is unlocated only when no item resolves (Req 16.10, 16.11). The panel's `located` flag and the Bridge `feedback.state` use this map, so their meaning for old peers is unchanged.
- **Resolve retries.** `reresolve` also retries unresolved Group_Items and Content_Anchors and drops detached ones (mvp Req 15.9, 15.10).
- **New methods.** `applyMarkup(dto)` replaces Markup after a Markup_Edit or conflict resolution. `itemsFor(id)` returns per-item state for the panel.

#### MarkupResolver (`render/markup-resolver.ts`)

A pure placement function used by the highlight renderer and the Pins:

```ts
type Placement = { toPx(x: Fraction, y: Fraction): Point; moved: boolean } | null;
placeArea(area, refRect, contentRects: (Rect | null)[]): Placement
```

- **No Content_Anchors.** `toPx(x, y) = (ref.left + x·ref.width, ref.top + y·ref.height)` (Req 7.3, 8.4).
- **With Content_Anchors.** For the first `i` with a resolved rect, build the affine map from the stored box `boxᵢ` (mapped through `refRect`) to `contentRects[i]`, scaling x and y separately, and apply it to every point (Req 19.4).
- **Moved.** `moved` is true when no Content_Anchor resolved, in which case the reference mapping is used (Req 19.5). It is also true when the maps of two resolved Content_Anchors place `area.box`'s top-left more than 32 px apart (Req 19.6).
- **Outside its element.** If `area.box` mapped through the placement does not intersect the Reference element's visible box (its box intersected with its clipping ancestors' boxes), the function returns null, so the Pin renders at the element and no highlight is drawn (Req 8.3).

#### AreaHighlightRenderer (`render/area-highlight.ts`)

**Layer.** One `<svg>` layer, fixed to the viewport with `pointer-events: none` (Req 7.6, 7.8).

**Drawing per Area.** Each Area gets a `<g>` with:

- a `<path>` for the polygons with `fill-rule="evenodd"`, the accent token fill at 18% opacity, a 2 px accent outline and a 1 px white outer halo, so the outline keeps 3:1 contrast on light and dark backgrounds (Req 7.7);
- Arrow polygons in the style of the PaintLayer arrows.

**Updates.** In the PositionLoop frame, the renderer recomputes path data in pixels with `placeArea` only for Areas whose Reference element box changed or whose Content_Anchor boxes changed. It skips Areas more than one viewport away. The PositionLoop observes Reference and Content_Anchor elements.

**Fixed_Containers.** An Area whose Reference element is inside a Fixed_Container gets a `clip-path` of that container's live box, so it never draws over page flow content scrolling beneath it (Req 18.5, 18.6).

**Emphasis.**

| State | Style |
| --- | --- |
| Hover or focus on a Pin, or a thread open through `thread.select` or the panel | Every `<g>` of that Feedback, including all its Group_Items, at full emphasis (Req 7.4, 9.2, 16.9) |
| All other Areas | Low emphasis: 8% fill and a dashed outline, so the state has a non-color cue |
| "Hide areas" setting | All Areas hidden; persisted with `storage.set("pinpoint.hideAreas", "1")` (Req 7.7) |

Transitions last 120 ms and are removed under `prefers-reduced-motion: reduce` (Req 13.4).

#### PinRenderer changes

**Pin keys.** Pins are keyed `${feedbackId}:${itemIndex}`. Element Feedback has one Pin with the mvp label and position.

**Position.**

| Feedback | Pin position |
| --- | --- |
| Area_Feedback | `placement.toPx(area.box[0], area.box[1])`, clamped into the viewport with an 8 px margin while any part of the box is visible, so the Pin stays on screen when the region is partly off-screen (Req 7.2, 15.8) |
| Arrow-only Area | The same rule, because `box` covers the Arrows |
| Element items | `pinPosition(rect, anchor)`, as in mvp |

**Labels.**

| Feedback | Visible label | `aria-label` |
| --- | --- | --- |
| Group_Feedback | `n.k` | `Pin n.k: title, status` |
| Moved Area_Feedback | A "!" badge | Ends with ", may have moved" |

Pin numbers still come from `assignPinNumbers`, unchanged (Req 16.8, 19.5).

**Activation.** Activating any Pin of a Feedback calls `panel.openThread(id)` and emphasizes all of that Feedback's highlights (Req 7.5, 16.9).

#### Reattach flow changes

- **Element.** "Select element" sends `patchMarkup(id, { anchor, area: null, expectedMarkupVersion })` when `patchMarkup` exists, and the mvp `reattach(id, anchor)` otherwise (Req 10.3).
- **Repaint.** "Repaint" uses the painting tools and sends `{ anchor, area, expectedMarkupVersion }` (Req 10.2).
- **One Group_Item.** `startItem(id, index)` reattaches one Group_Item. It replaces that item in a copy of the stored Group, or the Primary_Item's `anchor` and `area` for index 0, and sends the full `anchor`, `area` and `group` (Req 16.12).
- **Errors.** A 409 `markup_conflict` opens the ConflictDialog. Other failures keep the mvp behavior (Req 10.4, mvp Req 28.9).

#### MarkupEditFlow and ConflictDialog (`markup-edit.ts`, `conflict.ts`)

**Entry.** "Edit markup" appears in the In_Page_Panel thread view, and in the Review_Workspace through `markup.edit.start`. It is shown only when:

- `feedback.canEditMarkup` is true;
- the Feedback has at least one located item;
- `api.patchMarkup` exists.

It is never shown for Unlocated_Feedback (Req 17.1, 17.12). An unresolved Group_Item shows "Reattach" instead.

**Start.** `start(id)` calls `reviewMode.startEdit(id)` and hides that Feedback's highlights and Pins. It loads the stored Area of each item as a `BaseShape` and its Arrows as draft Arrows (both relative to the item's Reference element), and activates the matching tool (Req 17.2):

| Stored Markup | Tool |
| --- | --- |
| Shape present | Area_Tool |
| Arrows only | Arrow_Tool |
| Element only | Element_Tool |

For Group_Feedback, the GroupList shows every stored item. Selecting one loads its Markup into the draft. Done returns the edited item to the list (Req 17.5).

**Editing.** All painting, arrow and group controls work as in creation (Req 17.3 to 17.5).

- An Element_Tool selection replaces the current item's Anchor and clears its Markup (Req 17.4).
- Removing the Primary_Item promotes item 2.
- One remaining item saves with `group: null`.

**Save.** Save runs AreaBuilder per item and sends one `patchMarkup` with the full `anchor`, `area`, `group` and `expectedMarkupVersion` (Req 17.6).

| Result | Behavior |
| --- | --- |
| Success | `store.applyMarkup(dto)` runs, `panel.notifyMarkupEdited?.(id)` is called, and Review_Mode returns to `select` |
| Cancel | The draft is discarded with no request and the stored Markup renders again (Req 17.7) |
| Failure other than a conflict | The draft stays open with the error shown (Req 17.8) |

**ConflictDialog.** Opened on `kind: "conflict"` with `current` set (Req 20.9 to 20.12).

- **Layout.** A `role="alertdialog"` inside the UiRoot with the text "Someone else changed this markup." and two buttons. The stored Markup from `current` is drawn as a ghost highlight (dashed outline, neutral token) next to the draft.
- **"Use theirs".** Applies `current` to the store and discards the draft.
- **"Keep mine".** Resends the same payload with `expectedMarkupVersion = current.markupVersion`. A second conflict opens the dialog again with the newer `current`. The flow never retries without the reviewer (Req 20.11).
- **Focus and announcement.** Focus moves to the dialog, it traps focus, Escape focuses it instead of closing it, and the live region announces the conflict (Req 20.12).

### apps/widget

- **`ApiClient.patchMarkup`.** Sends `PATCH /feedback/:id` with the `MarkupPatch` body and a 10-second timeout, like reattach.
- **Error mapping.** The client reads `error.code`. A `markup_conflict` gives `kind: "conflict"`, the message "Someone else changed this markup.", and `current` from `error.current`. The existing `project_archived` mapping keeps its message.
- **Feedback creation.** `createFeedback` already forwards its input object, so `area` and `group` reach the API without other changes.
- **Bridge `PanelHost`.** Implements `notifyMarkupState`, `notifyMarkupEdited`, `onMarkupEditRequested` and `onItemReattachRequested` with the new message types, gated on the workspace's `capabilities` message.
- **In-page `PanelHost`.** The in-page panel is rendered by `packages/annotation`, so it shows the state directly.

### apps/web

#### Storage

See [Prisma changes](#prisma-changes). The repository `feedbackSelect` adds `area`, `groupItems`, `markupVersion` and `markupEditedAt`. `FeedbackRow` gains them too.

#### Feedback creation

`CreateFeedbackBody` extends `area` and `group` as `z.unknown().optional()`, like `anchor`. The service validates in the existing order and then:

1. `area` with `parseAreaValue`, failing with `InvalidAreaError` (400, `invalid_area`, `fields: ["area"]`);
2. `group` with `parseGroupValue`, failing with `InvalidGroupError` (400, `invalid_group`, `fields: ["group"]`).

On any failure the service writes nothing (Req 6.1, 6.4, 16.14). The insert stores `area` and `groupItems` as given, or null. A request without them builds exactly the mvp record (Req 6.2).

#### `PATCH` feedback

`operationForPatch(body)` keeps its result for existing bodies. Bodies with `area` or `group` and no `status` map to `feedback.reattach`, whose minimum Role is Reviewer. `patchFeedback` then applies the steps below. Every write is one `updateMany`, followed by a read in the same transaction, as today.

1. **Load.** Load the row, or return 404 (unchanged).
2. **Permission.** If the body has a non-null `area` or any `group` key and `!canEditMarkup(member.role, row.authorId === principal.userId)`, return 403 and change nothing (Req 17.9, gap 2).
3. **Build the update:**
   - `status` as in mvp;
   - with `anchor`: set `anchor`, and set `area` to the given value or null when the key is absent (gap 3);
   - with a `group` key: set `groupItems` to the given value or null;
   - with any of `anchor`, `area` or `group`: `markupVersion: { increment: 1 }` (Req 20.3);
   - with an `area` or `group` key: `markupEditedAt = now` (Req 17.10, gap 7).
4. **Conditional write.** The `WHERE` gains `markupVersion = expectedMarkupVersion` when the body has one, and the existing `status` condition when the body has a Status change (Req 20.6).
5. **No row updated.** If the body had `expectedMarkupVersion`, re-read the row and throw `MarkupConflict` with it. That gives 409 `{ error: { code: "markup_conflict", message, current: FeedbackDTO } }`, and nothing changes (Req 20.7). Otherwise keep the mvp mapping (`StatusConflict` or `NotFound`).

The resulting behavior for each request shape:

| Request body | Route minimum | Extra check | Writes |
| --- | --- | --- | --- |
| `status` | Member | none | Status and `resolvedAt` (mvp) |
| `anchor` (Legacy_Widget) | Reviewer | none | `anchor`, `area = null`, version + 1 |
| `anchor`, `area: null`, `expectedMarkupVersion` | Reviewer | version | `anchor`, `area = null`, version + 1, `markupEditedAt` |
| `anchor`, `area` non-null or `group`, `expectedMarkupVersion` | Reviewer | author or Owner or Member, version | as given, version + 1, `markupEditedAt` |
| `area` or `group` without `anchor` or without `expectedMarkupVersion` | none | none | 400 (validation) |

#### DTO

`toFeedbackDTO(row, viewer)` adds `area`, `group` (from `groupItems`), `markupVersion`, `markupEditedAt` (ISO string or null), and `canEditMarkup = canEditMarkup(viewer.role, row.authorId === viewer.userId)`. Every route and Dashboard loader that builds DTOs passes the principal and Membership it already has. Responses keep every existing field, status code and error shape (Req 6.5, 6.7).

#### Dashboard and Review_Workspace

- **Feedback list and thread view** (`feedback-browser.tsx`, `thread-view.tsx`). A text badge "Area" when `area` is non-null, and "Group · N items" when `group` is non-null, with N = items + 1. "Markup edited" with a relative time when `markupEditedAt` is set (Req 9.1, 16.16, 17.11). Badges use the existing neutral badge tokens and text, not color alone. Filters are unchanged (Req 9.4).
- **Review_Workspace** (`review-workspace.tsx`, `bridge-controller.ts`):
  - sends `capabilities` after the handshake;
  - stores `feedback.markupState` per Feedback;
  - shows "May have moved" in the sidebar entry and thread, and "Unlocated" next to each unresolved Group_Item with a Reattach button that sends `reattach.item.start` (Req 16.10, 19.7);
  - shows "Edit markup" when the Widget announced `capabilities` and the DTO has `canEditMarkup`, and sends `markup.edit.start`;
  - refetches the thread on `feedback.markupEdited`.

### apps/demo

These changes give the acceptance tests the layouts they need:

- The header becomes `position: sticky; top: 0` with `data-review-id="site-header"`.
- A `?order=reversed` query parameter, read by `page.ts`, renders the `features` and `contact` sections in reverse order (Req 19.11).
- `widget-config.ts` accepts a `widgetSrc` override only when `import.meta.env.MODE !== "production"`, so the compatibility test can load the previous Widget build (Req 14.5).

## Data Models

### Prisma changes

```prisma
model Feedback {
  // ...existing fields unchanged
  /// AreaV1 of the Primary_Item, validated by the Area_Parser. Null for element Feedback.
  area           Json?
  /// GroupV1 holding Group_Items 2..n. Null unless the Feedback has two or more Group_Items.
  groupItems     Json?
  /// Markup_Version (Req 20.1).
  markupVersion  Int       @default(1)
  markupEditedAt DateTime?
}
```

The migration `2026XXXXXXXXXX_annotation_tools/migration.sql` only adds columns and constraints. The running mvp code ignores the new columns, and its inserts get the defaults, so the migration is safe to deploy before the new code (mvp "Startup and deployment failures").

```sql
ALTER TABLE "Feedback"
    ADD COLUMN "area" JSONB,
    ADD COLUMN "groupItems" JSONB,
    ADD COLUMN "markupVersion" INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN "markupEditedAt" TIMESTAMP(3);

ALTER TABLE "Feedback" ADD CONSTRAINT "Feedback_area_version_check"
    CHECK ("area" IS NULL OR (jsonb_typeof("area") = 'object' AND jsonb_typeof("area" -> 'version') IS NOT DISTINCT FROM 'number'));
ALTER TABLE "Feedback" ADD CONSTRAINT "Feedback_groupItems_version_check"
    CHECK ("groupItems" IS NULL OR (jsonb_typeof("groupItems") = 'object' AND jsonb_typeof("groupItems" -> 'version') IS NOT DISTINCT FROM 'number'));
ALTER TABLE "Feedback" ADD CONSTRAINT "Feedback_markupVersion_positive_check"
    CHECK ("markupVersion" >= 1);
```

`IS NOT DISTINCT FROM` matters: for an object without `version`, `jsonb_typeof` returns NULL, and a `CHECK` that evaluates to NULL passes, so a plain `=` would accept `{}` (found by the task 3.2 database test). `ADD COLUMN ... NOT NULL DEFAULT 1` is a metadata-only change in PostgreSQL 11 and later, so existing rows get 1 without a table rewrite (Req 20.1). The `anchor` column and its `CHECK` are untouched (Req 5.6, 16.13). Nothing in the migration rewrites an existing row (Req 11.1).

### JSON examples

Area with one painted region and one Arrow:

```json
{"version":1,"box":[0.1,0.2,0.5,0.3],"shape":[[0.1,0.2,0.6,0.2,0.6,0.5,0.1,0.5]],"arrows":[[0.15,0.45,0.4,0.25]]}
```

Group with two additional items:

```json
{"version":1,"items":[{"anchor":{...},"area":null},{"anchor":{...},"area":{"version":1,...}}]}
```

### Request and response shapes

| Request | Body |
| --- | --- |
| `POST /feedback` | mvp fields plus optional `area` and `group` |
| `PATCH /feedback/:id` | See the `PATCH` table above |
| `409 markup_conflict` | `{ "error": { "code": "markup_conflict", "message": "Someone else changed this markup.", "current": FeedbackDTO } }` |

`ErrorResponse` gains an optional `current?: FeedbackDTO`, used only by this code. `API_ERROR_CODES` gains `invalid_area`, `invalid_group` and `markup_conflict`.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

DOM-dependent functions take injected `rectOf`, `elementsAt` and `computedPosition` functions, so they run under jsdom with synthetic geometry. Pure functions named here are defined in [Components and Interfaces](#components-and-interfaces).

### Formats

### Property 1: Area print and parse round trip

*For any* valid `AreaV1` (including boundary coordinates 0 and 1, 64-vertex polygons, 10 Arrows, empty `shape` with Arrows, empty `arrows` with a shape, and 0 to 3 Content_Anchors), `printArea` then `parseArea` returns an equal Area, and printing the result gives identical text.

**Validates: Requirements 5.1, 5.4, 14.1, 19.11**

### Property 2: Area parser rejects invalid input

*For any* valid Area and any single mutation (unknown key, wrong version, coordinate outside [0, 1], Content_Anchor box value outside [-1, 2], 65-vertex polygon, 11 Arrows, 4 Content_Anchors, invalid Content_Anchor, empty shape and arrows together, or geometry over 8192 bytes), the Area_Parser returns an error with the expected `reason`, and `AreaFieldSchema` reports the field.

**Validates: Requirements 5.3, 12.4, 15.12, 19.2**

### Property 3: Group round trip and rejection

*For any* valid `GroupV1` with 1 to 20 items, print then parse is the identity. *For any* single mutation of one item's `anchor` or `area`, an empty `items` array or an unknown key, the parser rejects it and names the path.

**Validates: Requirements 16.13**

### Area computation

### Property 4: Computed shapes stay within tolerance

*For any* set of 1 to 50 random Strokes (random brush in 8 to 48 px, random polylines) inside a random reference rectangle, when `computeArea` succeeds, every painted pixel center lies within 4 px of the output region, and every point inside the output region lies within 4 px of a painted pixel (measured on a 1 px evaluation grid).

**Validates: Requirements 5.5, 3.1**

### Property 5: Computed Areas are valid or explicitly refused

*For any* draft input, `computeArea` returns either an Area that `parseAreaValue` accepts or the `too_complex` error, and never anything else. Its `box` contains every output vertex and every Arrow endpoint.

**Validates: Requirements 5.3, 5.5, 15.7**

### Property 6: Placement follows the Reference element

*For any* Area and any two reference rectangles R1 and R2, converting pixel points from R1 to fractions and placing them in R2 gives `R2.left + (p.x - R1.left) / R1.width * R2.width` (and the same for y) within 0.5 px of rounding error, independent of viewport size, for painted shapes and Arrow endpoints alike.

**Validates: Requirements 7.3, 8.4, 15.9**

### Property 7: The Reference element is the deepest containing ancestor

*For any* random element tree with synthetic boxes and any non-empty set of stroke hosts with bounding box B, `chooseReference` returns an element whose box contains B, and no element strictly between it and the hosts' lowest common ancestor contains B. Within a Fixed_Container layer, the result is the container or one of its descendants.

**Validates: Requirements 4.1, 18.2**

### Property 8: Layer check accepts exactly single-layer Markup

*For any* draft whose Strokes and Arrows carry random layer sets, `build` returns `mixed_layers` if and only if the union of layer sets has more than one key. Inside a draft Group, the check applies to each Group_Item's Markup alone.

**Validates: Requirements 18.2, 18.3, 18.8**

### Property 9: Content_Anchor selection

*For any* broad Reference element with random descendant boxes and a random painted mask, the selected Content_Anchors number at most 3, none is an ancestor of another, each passes `parseAnchorValue`, each stored box is within [-1, 2], and the order matches the stable-attribute-then-score rule.

**Validates: Requirements 19.1, 19.2**

### Property 10: Content_Anchor placement and the Moved decision

*For any* Area with Content_Anchors and any assignment of resolved or missing live rectangles, `placeArea` uses the first resolved Content_Anchor's affine map, and `moved` is true exactly when none resolved or when two resolved maps place `box`'s top-left more than 32 px apart.

**Validates: Requirements 19.4, 19.5, 19.6**

### Drafts, tools and groups

### Property 11: MarkupDraft undo and limits follow a list model

*For any* sequence of add Stroke, add Arrow (random length), delete Arrow, clear, clear shape and undo operations, the MarkupDraft equals a reference list model, where:

- Strokes beyond 50 and Arrows beyond 10 are refused;
- Arrows under 16 px are never added;
- undo restores the state before the last accepted action;
- in an edit session, undo changes `base` only through an undone `clearShape` or `clear`.

**Validates: Requirements 2.3, 2.5, 2.8, 15.3, 15.4, 15.5, 17.3**

### Property 12: Tiny gestures become clicks only when alone

*For any* Stroke, `endStroke` reports `tiny` if and only if its centerline box is under 8 by 8 px and the draft had no other Markup.

**Validates: Requirements 3.7**

### Property 13: Tool switching keeps state and listeners

*For any* sequence of tool switches, Group toggles, Strokes and Arrows, with a Composer open or closed:

- the draft's Strokes and Arrows are unchanged by switches;
- the Composer's Feedback text and Category are unchanged;
- the number of listeners on `document` and `window` equals the mvp listener set while Review_Mode is on and zero after it turns off.

**Validates: Requirements 1.3, 1.4, 1.7, 1.8, 12.2**

### Property 14: Escape order

*For any* reachable ToolController state (Arrow in progress, Stroke in progress, unsubmitted Markup, draft Group, Composer open, edit open, conflict shown), one Escape performs exactly the first applicable step of the Escape order. Repeated Escapes reach Review_Mode off from any state except while a conflict is shown, without ever discarding Markup that an earlier step would have kept. While a conflict is shown, each Escape keeps the dialog, moves focus to it and changes nothing else.

**Validates: Requirements 2.10, 15.10, 17.7**

### Property 15: Group Pin labels

*For any* Page Feedback set mixing element, Area and Group_Feedback with random timestamps and located states:

- Pin numbers equal `assignPinNumbers` of the set;
- Group_Feedback number n with k items gets labels `n.1` to `n.k`, all distinct;
- labels do not depend on which items resolved.

**Validates: Requirements 16.8**

### Property 16: Group items resolve independently

*For any* Group_Feedback and any assignment of resolvable and unresolvable item Anchors, each resolvable item gets a Pin, each unresolvable item is reported unlocated, and the Feedback is in `located` if and only if at least one item resolved.

**Validates: Requirements 16.10, 16.11**

### Property 17: Invalid stored Markup degrades without data loss

*For any* stored Feedback whose `area`, `group` or one Group_Item is corrupted, the store keeps the Feedback with all non-Markup fields, renders the valid parts, and treats a corrupted `area` as element Feedback at its Anchor.

**Validates: Requirements 8.2, 16.13**

### API and compatibility

### Property 18: Requests without new fields behave as before

*For any* valid mvp `POST` or `PATCH` body (no `area`, `group` or `expectedMarkupVersion`), the new service produces the same stored mvp columns and the same response fields as the mvp service model, with `area` null. The one exception is that an `anchor` `PATCH` also clears `area` and increases `markupVersion`.

**Validates: Requirements 6.2, 6.7, 10.5, 11.5, 16.14**

### Property 19: Markup `PATCH` permission matrix

*For any* Role, author flag and body shape from the `PATCH` table, the API returns 403 exactly when the body has a non-null `area` or a `group` key and `canEditMarkup(role, isAuthor)` is false. On 403 no field changes. The `canEditMarkup` DTO field equals the same function.

**Validates: Requirements 6.5, 10.1, 16.12, 17.1, 17.9**

### Property 20: Markup_Version follows a counter model

*For any* sequence of Status changes, Replies, anchor-only reattaches and Markup `PATCH`es against an in-memory repository, `markupVersion` equals 1 plus the number of accepted requests that contained `anchor`, `area` or `group`. Status changes and Replies leave it unchanged.

**Validates: Requirements 20.1, 20.3, 20.4**

### Property 21: Stale versions never write

*For any* stored Feedback with version v and any Markup `PATCH` with `expectedMarkupVersion` e, the request is applied if and only if e = v. Otherwise it returns 409 with `current` equal to the stored Feedback, and no field changes.

**Validates: Requirements 20.6, 20.7**

### Property 22: Legacy readers see valid element Feedback

*For any* Feedback created or edited through the new API, the DTO passes the mvp Widget's `asFeedback` check, its `anchor` passes `parseAnchorValue`, and the mvp FeedbackStore (unchanged code path) locates it at the Primary_Item's element when that element exists.

**Validates: Requirements 11.3, 15.11, 16.15, 17.13, 19.9**

### Property 23: New Bridge messages are isolated

*For any* sequence of old and new Bridge messages:

- the new schemas round trip;
- a receiver that has not received `capabilities` is never sent a new type other than `capabilities`;
- an mvp receiver handles every old message in the sequence exactly as without the new ones.

**Validates: Requirements 9.3, 16.16, 19.7**

### Rendering

### Property 24: Area Pin placement

*For any* Area placement and viewport, the Pin is at the placed top-left of `box` when that point is inside the viewport. Otherwise, when any part of `box` is visible, it is clamped into the viewport with an 8 px margin. When no part is visible, it is hidden.

**Validates: Requirements 7.2, 15.8**

## Error Handling

### API errors added

| Condition | Status | `code` | Requirements |
| --- | --- | --- | --- |
| Invalid `area` on `POST` or `PATCH` | 400 | `invalid_area` + `fields: ["area"]` | 6.4, 12.4 |
| Invalid `group` | 400 | `invalid_group` + `fields: ["group"]` | 16.13 |
| `area` or `group` without `anchor` or without `expectedMarkupVersion` | 400 | `validation_failed` + `fields` | 6.3, 20.5 |
| Markup change by a Reviewer who is not the author | 403 | `forbidden` | 17.9 |
| `expectedMarkupVersion` differs from the stored value | 409 | `markup_conflict` + `current` | 20.7 |
| Body over 64 KB (large Group) | 413 | `payload_too_large` (unchanged) | 6.6, 16.7 |

All other errors, the check order and the rate limits are unchanged (Req 6.6). The `current` value in a 409 is a full DTO for the same principal, so it holds nothing the principal could not already read.

### Client error handling

| Situation | Behavior | Requirements |
| --- | --- | --- |
| Done with no Markup | "Paint an area or draw an arrow first." No Composer | 3.2 |
| `mixed_layers` | "This markup crosses fixed and scrolling content. Use the Group_Tool to mark them separately." Draft kept | 18.3 |
| `too_complex` | "This area is too detailed. Undo some strokes or use the Group_Tool." Draft kept | 5.5, gap 4 |
| `anchor_failed` | mvp selection error. Draft kept, Review_Mode on | 3.6 |
| Stroke or Arrow limit | "You can add up to 50 strokes." or "You can add up to 10 arrows." | 2.8, 15.4 |
| Broad anchor | Notice "This area is large. For separate parts, try the Group_Tool." The Composer still opens | 19.3 |
| Create failure | Composer stays open with values; draft kept (mvp) | 3.5 |
| 413 for a Group | "This group is too large to save. Remove some items." Draft kept | 16.7 |
| Markup_Edit failure | Draft stays open with the error and Retry and Cancel; stored Markup unchanged | 17.8 |
| `markup_conflict` | ConflictDialog | 20.9 to 20.11 |
| Canonical_URL changes with a draft Group | Confirmation before discarding | 16.6 |

All messages render with `textContent` inside the UiRoot and are announced in the live region (mvp Req 31.6, Req 13.3). The Area_Tool reads only element geometry, computed `position` values and what the Anchor_Generator already reads. It sends only the Anchor and Area geometry (Req 12.3).

## Testing Strategy

### Layers

The layers are those of the mvp design. Each correctness property is one fast-check test with at least 100 runs, tagged `// Feature: annotation-tools, Property N: <title>`. Property 4 uses rectangles up to 1200 by 800 px and at most 20 Strokes per run to keep each run under 200 ms.

#### Generators

- **Areas.** Coordinates from `fc.double({ min: 0, max: 1, noNaN: true })` rounded to 4 decimal places, with boundary values forced. Polygons of 3 to 64 vertices. 0 to 10 Arrows. Optional Content_Anchors built from the existing Anchor arbitraries.
- **Strokes.** Polylines of 1 to 200 points inside the reference rectangle, brush from the presets, plus degenerate cases (single point, repeated point, self-crossing loops that create holes).
- **Element trees with boxes.** The mvp document arbitrary extended with a synthetic `rectOf` that nests child boxes inside parents. Overflowing children, zero-size elements and fixed or sticky positions come from a random `computedPosition`.
- **Request bodies.** mvp body arbitraries plus optional `area`, `group` and `expectedMarkupVersion`, and the Role and author combinations from the `PATCH` table.

### Example and unit tests

- **ToolSwitcher**: buttons, `aria-pressed`, shortcuts ignored in editable targets, focus ring, live-region text (Req 1.1, 1.2, 1.5, 13.3).
- **PaintSurface**: secondary, middle and touch buttons ignored; events reaching `document` capture are stopped; toolbar and Pin events untouched; wheel forwarded to a nested scroll container; auto-scroll starts and stops at the edge (Req 2.1, 2.6, 2.9). These run in jsdom with a stubbed `shadow.elementFromPoint`.
- **Composer**: `openFor` placement and payload with `area` and `group`; cancel keeps the draft; success clears it (Req 3.1, 3.4, 3.5, 16.4, 16.5).
- **Group**: single-item submit sends no `group`; page change confirmation; 413 message (Req 16.4, 16.6, 16.7).
- **Reattach**: Repaint shown only with `patchMarkup` and `canEditMarkup`; element reattach sends `area: null` and the version; per-item reattach sends the full Group (Req 10.1 to 10.3, 16.12).
- **MarkupEditFlow**: entry visibility, hidden stored highlight during edit, Primary_Item promotion, single remaining item saves `group: null`, cancel sends nothing (Req 17.1, 17.2, 17.5, 17.7, 17.12).
- **ConflictDialog**: both choices, second conflict, no automatic retry, focus trap and announcement (Req 20.9 to 20.12).
- **AreaHighlightRenderer**: no pointer events, emphasis classes, "Hide areas" persisted in Storage, reduced-motion styles, clip-path for fixed containers (Req 7.4, 7.6, 7.7, 13.4, 18.6).
- **Design tokens**: highlight and arrow outline pairs meet 3:1 against white and near-black backgrounds (Req 7.7, 15.6).
- **Dashboard components**: "Area", "Group · N items" and "Markup edited" badges; filters unchanged; "May have moved" and per-item "Unlocated" in the Review_Workspace (Req 9.1, 9.4, 16.16, 17.11, 19.7).
- **Widget ApiClient**: `patchMarkup` body and timeout; `markup_conflict` mapping with `current`; `project_archived` message unchanged.

### API tests

These are route tests with in-memory repositories, per Req 14.3:

- create with and without `area` and `group`;
- each invalid `area` and `group` reason;
- reattach with `area`;
- unchanged responses for requests without the new fields;
- the full `PATCH` table, including 400 for a missing `anchor` or `expectedMarkupVersion`;
- 409 with `current`.

### Database integration tests

- The migration applies to a database seeded with mvp rows. Every row then has `markupVersion = 1`, null `area`, `groupItems` and `markupEditedAt`, and unchanged other columns. `prisma migrate diff --exit-code` returns 0 (Req 5.6, 11.1, 16.13, 20.1).
- The new `CHECK` constraints reject a non-object `area` and a `markupVersion` of 0.
- Two concurrent Markup `PATCH`es with the same `expectedMarkupVersion` run on separate connections: exactly one returns 200 and the other 409, repeated 20 times (Req 20.6, 20.13).
- A Status change between two Markup `PATCH`es does not cause a conflict (Req 20.4).

### Acceptance_Suite (Playwright)

| Test | Requirements |
| --- | --- |
| Paint an area and draw an Arrow on the Demo_Site, submit, reload, and see the Area_Highlight and Pin in place, also after scroll and resize | 14.4, 7.1 to 7.3 |
| Load a Feedback with Area and Group in the previous Widget build (`widgetSrc` override) and see one element Pin at the Primary_Item with other Feedback intact | 14.5, 11.3, 15.11, 16.15 |
| Group three elements, submit one Feedback, reload, and see Pins 1.1 to 1.3 for one thread | 16.17 |
| Submit Area_Feedback, add an Arrow with Edit markup, reload, and see the new Markup, the same thread and "Markup edited" | 17.14 |
| Paint over the sticky Demo_Site header, scroll, and see the highlight stay on the header; Markup crossing header and content is refused | 18.9 |
| Paint across `features` and `contact`, open `?order=reversed`, and see the highlight follow the first Content_Anchor | 19.11 |
| Two browser contexts edit the same Area_Feedback; the second sees the conflict, chooses "Keep mine", and both see its Markup after reload | 20.13 |
| Painting performance: 50 Strokes on a mid-range CPU profile (4x throttling) have no long task over 50 ms | 12.1 |
| Keyboard-only area and Arrow creation, axe scan of the toolbar and dialogs | 13.1 to 13.3, 1.5 |
| Review_Mode off after painting: links and the CTA handler work, no surface or listeners remain | 1.7, 12.2 |

The previous Widget build for the compatibility test is built in CI from the merge-base with `main` (`git worktree add`, then `pnpm --filter widget build`) and served by the Demo_Site dev server as `/legacy/widget.js`.
