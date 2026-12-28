# Implementation Plan

## Overview

Fix the Review_Workspace so the website iframe stays visible while the reviewer works through a long Feedback list. The change is confined to `review-workspace.tsx`. Tasks run in order: first a test that shows the bug on the unfixed code, then preservation tests that pass on the unfixed code, then the fix, then regression checks.

## Tasks

- [x] 1. Write the bug condition exploration test
  - [x] 1.1 Add a Playwright test in `e2e/review-workspace.spec.ts` with 30 Feedback items on one Page
    - At 1280×720, scroll the page to the last sidebar entry and assert the iframe bounding box intersects the viewport
    - At 1280×720, select Pin 25 in the sidebar and assert the iframe is in the viewport
    - At 800×900, repeat the selection check below the large breakpoint
    - Run on the unfixed code and record the failures as counterexamples
    - _Requirements: 1.1, 1.2, 1.3_

- [x] 2. Write preservation tests before the fix
  - [x] 2.1 Add jsdom tests in `review-workspace.behavior.test.tsx` for unchanged behavior
    - A `pin.activated` message selects its thread and scrolls the sidebar entry into view
    - Selecting an Unlocated item opens the thread and sends no extra Widget scroll
    - Selecting the open thread again closes it
    - Empty, loading, and error states render without a list region
    - Confirm all pass on the unfixed code
    - _Requirements: 3.2, 3.3, 3.4, 3.5_
  - [x] 2.2 Add a Playwright preservation check in `e2e/review-workspace.spec.ts`
    - With 2 Feedback items at 1280×720, the iframe and sidebar sit side by side and the iframe uses the viewport preset width
    - At 360 px there is no horizontal page scroll
    - Confirm both pass on the unfixed code
    - _Requirements: 3.1, 3.6_

- [x] 3. Fix the iframe visibility in the Review_Workspace
  - [x] 3.1 Make the iframe column sticky at the large breakpoint
    - Add `lg:sticky lg:top-4 lg:self-start` to the iframe wrapper in `review-workspace.tsx`
    - _Requirements: 2.1, 3.1_
  - [x] 3.2 Put the sidebar list in a bounded, focusable scroll region
    - Wrap the `<ol>` in a `<div role="region" aria-label="Feedback list" tabIndex={0}>` with `max-h-[60vh] overflow-y-auto lg:max-h-[calc(100vh-10rem)]`
    - Apply the wrapper only in the list branch, not the empty, loading, or error branches
    - _Requirements: 2.1, 2.3, 2.4, 3.5_
  - [x] 3.3 Reveal the iframe when a thread is selected
    - In the `selectedId` effect, after the entry scroll, call `frameRef.current?.scrollIntoView?.({ block: "nearest" })`
    - Keep the early return when `selectedId` is null
    - _Requirements: 2.2, 3.3, 3.4_
  - [x] 3.4 Re-run the exploration test from 1.1 and confirm it now passes
    - _Requirements: 2.1, 2.2, 2.3_
  - [x] 3.5 Re-run the preservation tests from 2.1 and 2.2 and confirm they still pass
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_

- [x] 4. Add unit and accessibility tests for the fix
  - [x] 4.1 Add jsdom tests in `review-workspace.test.tsx`
    - The iframe wrapper has `lg:sticky` and `lg:self-start`
    - The list region has `role="region"`, an accessible name, `tabindex="0"`, and `overflow-y-auto`
    - Selecting an item calls `scrollIntoView` on the iframe, and clearing the selection does not
    - _Requirements: 2.1, 2.2, 2.4_
  - [x] 4.2 Extend `review-workspace.a11y.test.tsx` with the list region present
    - Run axe and confirm no `scrollable-region-focusable` violation
    - _Requirements: 2.4, 3.7_

- [x] 5. Checkpoint: run regression and integration tests
  - Run the web unit tests, `focus-and-layout.test.ts`, and the Playwright suites `review-workspace`, `accessibility`, and `core-review-flow`
  - Confirm no horizontal scroll at 360 px and no new axe violations
  - Ask the user if questions arise
  - _Requirements: 3.1, 3.6, 3.7_

## Notes

- jsdom has no layout engine, so visibility of the iframe is checked in Playwright. jsdom tests check classes, attributes, and `scrollIntoView` calls.
- The region heights (60 vh below the large breakpoint, viewport height minus 10 rem at the large breakpoint) are assumptions. Adjust them after seeing the result in a browser.
- No Widget, Bridge, or API change is needed. The Widget already scrolls the website to the marked element on `selectThread`.
- This bugfix has no dependency graph because the tasks run in order.
