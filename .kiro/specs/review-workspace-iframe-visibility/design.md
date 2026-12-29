# Review Workspace Iframe Visibility Bugfix Design

## Overview

The Review_Workspace shows the reviewed site in an iframe next to a sidebar of Feedback. With a lot of Feedback, the sidebar grows taller than the viewport and the dashboard page scrolls. The iframe is a normal-flow box, so it scrolls out of view with the page. Selecting a Feedback item then opens the thread and the Widget scrolls the website inside the iframe, but the reviewer cannot see the website.

The fix is a layout change in `review-workspace.tsx`, plus one extra scroll call:

- The sidebar list gets its own bounded, scrollable region, so a long list no longer makes the page long.
- At the large breakpoint, the iframe column is sticky, so it stays in the viewport while the page scrolls.
- When a thread is selected, the iframe is scrolled into view (nearest), so the website is visible below the large breakpoint too.

No Widget, Bridge, or API code changes. The Widget already scrolls the website to the marked element on `selectThread`.

## Glossary

- **Bug_Condition (C)**: A Page has enough Feedback that the sidebar is taller than the viewport, or the reviewer selects a Feedback item while the iframe is outside the viewport.
- **Property (P)**: The iframe is in the viewport after the reviewer scrolls the sidebar or selects an item.
- **Preservation**: Behavior outside C that must not change: side-by-side layout, Pin-to-sidebar selection, Unlocated handling, toggling a thread closed, empty, loading and error states, 360 px layout, focus indicator and accessibility.
- **Review_Workspace**: The client component `ReviewWorkspace` in `apps/web/app/(dashboard)/projects/[projectId]/review/review-workspace.tsx`.
- **Sidebar list**: The `<ol>` of `SidebarItem` entries inside the `<aside>`.
- **Large breakpoint**: Tailwind `lg` (1024 px), where the iframe and sidebar sit in a row.

## Bug Details

### Bug Condition

The bug appears when the sidebar list is taller than the viewport, or when an item is selected from the sidebar while the iframe is outside the viewport. The iframe wrapper has no sticky positioning and the list has no height limit, so the page scrolls as one long column.

```
FUNCTION isBugCondition(X)
  INPUT: X of type { feedbackCount, viewportHeight, sidebarHeight, iframeInViewport, action }
  OUTPUT: boolean

  RETURN (X.sidebarHeight > X.viewportHeight AND X.action = "scrollPage")
      OR (X.action = "selectFromSidebar" AND NOT X.iframeInViewport)
END FUNCTION
```

### Examples

- A Page with 30 Feedback items. The reviewer scrolls down to Pin 25. The iframe is above the viewport. Expected: the iframe stays visible. Actual: only the sidebar is visible.
- The reviewer clicks Pin 25 in the sidebar. The thread opens. The Widget scrolls the website to the element. Expected: the website is visible with the element. Actual: the website moved but is off-screen.
- At 800 px width the sidebar is stacked under the iframe. A long list pushes the iframe out of view in the same way.
- Edge case: a Page with 2 items fits in the viewport. Both before and after the fix, nothing scrolls.

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- The iframe and sidebar sit side by side at the large breakpoint, and the iframe uses the selected viewport preset width.
- Activating a Pin in the website selects its thread in the sidebar and scrolls the entry into view.
- Selecting an Unlocated item opens the thread without scrolling the website or activating a Pin.
- Selecting the open thread again closes it.
- The empty, loading, and error states render as before.
- No horizontal page scroll at 360 px.
- The focus indicator and the existing accessibility checks stay intact.

**Scope:** Inputs outside the Bug_Condition do not change. This includes Pages that fit in the viewport and every Bridge message flow.

## Hypothesized Root Cause

1. **Non-sticky iframe wrapper**: The wrapper at `<div className="min-w-0 flex-1 overflow-x-auto rounded-lg border">` has no `sticky` or `self-start`, so it scrolls with the page.
2. **Unbounded sidebar list**: The `<ol>` has no `max-height` or `overflow-y`, so the page grows with the Feedback count.
3. **No reveal of the iframe on selection**: The effect on `selectedId` scrolls only the sidebar entry into view. Nothing makes the iframe visible, so the Widget's scroll inside the iframe happens off-screen.
4. **Ruled out**: Widget scrolling. `selectThread` in `packages/annotation/src/init.ts` calls `scrollIntoView` on the located target, and the PositionLoop repositions Pins on scroll. The dashboard layout has no `overflow` ancestor, so `position: sticky` works.

## Correctness Properties

### Property 1: Bug Condition - Iframe stays reachable

_For any_ Page where the Bug_Condition holds, the fixed Review_Workspace SHALL keep the iframe in the viewport (sticky at the large breakpoint, scrolled into view on selection below it) and SHALL scroll the sidebar list inside its own bounded region.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4**

### Property 2: Preservation - Behavior outside the bug condition

_For any_ input where the Bug_Condition does not hold, the fixed Review_Workspace SHALL behave as before: same layout, same selection and toggle behavior, same Unlocated handling, same states, and same accessibility.

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7**

## Fix Implementation

### Changes Required

**File**: `apps/web/app/(dashboard)/projects/[projectId]/review/review-workspace.tsx`

1. **Sticky iframe column**: add `lg:sticky lg:top-4 lg:self-start` to the iframe wrapper. `self-start` stops the flex row from stretching it to the sidebar height, which would defeat sticky.
2. **Bounded sidebar list**: wrap the `<ol>` in a `<div role="region" aria-label="Feedback list" tabIndex={0}>` with `max-h-[60vh] overflow-y-auto lg:max-h-[calc(100vh-10rem)]`. The `tabIndex` and label satisfy the axe `scrollable-region-focusable` rule noted in the codebase (Req 29.4). Apply the wrapper only in the list branch, so the empty, loading, and error states are unchanged.
3. **Reveal the iframe on selection**: in the existing `selectedId` effect, after scrolling the entry, call `frameRef.current?.scrollIntoView?.({ block: "nearest" })`. The optional call keeps jsdom working. At the large breakpoint the iframe is sticky, so this is a no-op there.

The effect already runs for both sidebar clicks and Pin activations, and it already returns when `selectedId` is null, so closing a thread does not scroll. An Unlocated item still scrolls the iframe into view, which is harmless because the website itself does not scroll (the Widget ignores it).

Heights are an assumption to confirm in review: 60 vh below the large breakpoint, and the viewport height minus 10 rem at the large breakpoint, leaving room for the header, sticky offset, and sidebar heading.

## Testing Strategy

Property-based testing does not fit here. The behavior is layout and scroll, and jsdom has no layout engine. The strategy uses example tests and a browser check.

### Validation Approach

Fail first on the unfixed code, then pass after the fix, with preservation tests that pass on both.

### Exploratory Bug Condition Checking

**Goal**: Show the bug on unfixed code.

**Test Plan**: In Playwright at 1280×720, load the Review_Workspace with 30 Feedback items. Scroll the page to the last sidebar entry and check the iframe bounding box against the viewport.

**Test Cases**:
1. **Scroll with many items**: the iframe is outside the viewport after scrolling (fails on unfixed code).
2. **Select Pin 25**: after clicking the entry, the iframe is outside the viewport (fails on unfixed code).
3. **Narrow viewport (800×900)**: same check below the large breakpoint (fails on unfixed code).

### Fix Checking

**Goal**: For inputs where the Bug_Condition holds, the fixed workspace keeps the iframe visible.

**Pseudocode:**
```
FOR ALL X WHERE isBugCondition(X) DO
  result := reviewWorkspace_fixed(X)
  ASSERT iframeInViewport(result) AND sidebarListIsOwnScrollRegion(result)
END FOR
```

Component tests (jsdom): the iframe wrapper has `lg:sticky` and `lg:self-start`. The list region has `role="region"`, an accessible name, `tabindex="0"`, and `overflow-y-auto`. Selecting an item calls `scrollIntoView` on the iframe.

### Preservation Checking

**Goal**: For inputs where the Bug_Condition does not hold, behavior is unchanged.

**Pseudocode:**
```
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT reviewWorkspace_original(X) = reviewWorkspace_fixed(X)
END FOR
```

**Testing Approach**: Observe behavior on unfixed code first, then keep the existing `review-workspace.*.test.tsx` suites (behavior, markup, reattach, a11y) green. Extend the a11y suite with the new region.

**Test Cases**:
1. **Pin activation**: a `pin.activated` message still selects the thread and scrolls its entry.
2. **Unlocated selection**: no Pin activation and no website scroll message beyond the existing one.
3. **Toggle closed**: selecting the open thread again closes it.
4. **States**: empty, loading, and error states render without the list region.
5. **360 px**: no horizontal page scroll (Playwright layout check).

### Unit Tests

- Class and attribute assertions on the iframe wrapper and the list region.
- `scrollIntoView` called on the iframe when `selectedId` changes, and not when it becomes null.

### Integration Tests

- Playwright at 1280×720 and 800×900 with 30 Feedback items: iframe in viewport after scrolling the list and after selecting Pin 25.
- axe run on the Review_Workspace with the list region present.
