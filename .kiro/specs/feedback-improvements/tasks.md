# Implementation Plan: Feedback Improvements

## Overview

The plan builds bottom-up: shared schemas and pure functions first, then the database migration, then server services and routes, then the Widget and Annotation_Package, then the Dashboard and Review_Workspace UI, and finally acceptance tests. Property tests sit next to the code they check and map one-to-one to the design's Correctness Properties. Each property test runs at least 100 fast-check iterations and starts with `// Feature: feedback-improvements, Property N: <title>`.

## Tasks

- [x] 1. Shared_Package schemas and pure functions
  - [x] 1.1 Add Priority enums
    - In `packages/shared/src/enums.ts` add `PRIORITIES`, `SELECTABLE_PRIORITIES`, `PrioritySchema`, `SelectablePrioritySchema` and `priorityRank`, and export them from `index.ts`
    - Add unit tests for the order None < Low < Medium < High < Urgent
    - _Requirements: 5.1, 5.3, 7.4_
  - [x] 1.2 Implement the Environment_Schema and display helpers
    - Create `packages/shared/src/environment.ts` with `EnvironmentSchema` (strict, version 1, bounds of Req 2.2), `parseEnvironmentValue`, `environmentRows`, `environmentText` and `environmentMismatches`
    - `environmentMismatches` compares browser name, browser major version, OS name, device pixel ratio and color scheme, skipping fields that are null on either side
    - Add `packages/shared/test/arbitraries/environment.ts` with valid and single-field-invalid snapshot arbitraries
    - _Requirements: 2.1, 2.2, 2.9, 3.1, 3.2, 3.3, 3.4, 4.10, 4.11_
  - [x] 1.3 Write property test for Property 2: Environment round trip
    - **Property 2: Environment round trip**
    - **Validates: Requirements 2.1, 2.8**
  - [x] 1.4 Write property test for Property 3: Environment rejection names the field
    - **Property 3: Environment rejection names the field**
    - **Validates: Requirements 2.2, 2.4**
  - [x] 1.5 Write property test for Property 4: Environment display rows and copy text are complete
    - **Property 4: Environment display rows and copy text are complete**
    - **Validates: Requirements 3.1, 3.2, 3.4**
  - [x] 1.6 Write property test for Property 8: Mismatch detection is exact
    - **Property 8: Mismatch detection is exact**
    - **Validates: Requirements 4.10, 4.11**
  - [x] 1.7 Implement the user agent parser
    - Create `packages/shared/src/user-agent.ts` with `parseUserAgent`, checking Edge and Opera before Chrome, Chrome before Safari, iOS before macOS, and ChromeOS and Android before Linux
    - Add a table test of real user agent strings for Chrome, Edge, Firefox, Safari and Opera on Windows, macOS, Linux, Android, iOS and ChromeOS, plus unknown strings that return nulls
    - _Requirements: 1.6, 1.7_
  - [x] 1.8 Add `joinFeedbackText`
    - In `packages/shared/src/feedback-text.ts` add `joinFeedbackText(title, body)` that inverts `splitFeedbackText`, including the truncated-title case of MVP Req 16.11
    - _Requirements: 9.2, 9.5_
  - [x] 1.9 Write property test for Property 15: Edit form text round trip
    - **Property 15: Edit form text round trip**
    - **Validates: Requirements 9.2, 9.5**
  - [x] 1.10 Extend the permission definition with item rules
    - In `packages/shared/src/permissions.ts` add `ITEM_RULES`, the `ItemOperation` type, `canOnItem(role, op, isAuthor)` and `PERMISSIONS["deleted.view"] = "Owner"`
    - _Requirements: 16.1, 6.1, 9.9, 10.7, 12.5, 13.4, 14.4, 15.2_
  - [x] 1.11 Write property test for Property 10: Item permission rules match the reference table
    - **Property 10: Item permission rules match the reference table**
    - **Validates: Requirements 6.1, 6.2, 9.9, 10.7, 12.5, 13.4, 14.4, 15.2, 16.1**
  - [x] 1.12 Update API schemas and DTOs
    - In `packages/shared/src/api-schemas.ts`: add required `priority` and optional `environment` to `CreateFeedbackInput`; make `PatchFeedbackInput` a union of the triage patch (`status`, `priority`, `anchor`) and the Content_Edit (`title`, `body`, `category`, `expectedVersion`), rejecting `environment` and mixed shapes; add `EditReplyInput`, `ReplyItemParams`, `DeletedListQuery` and `priority` on `FeedbackListQuery`
    - Extend `FeedbackDTO` and `ReplyDTO` with `priority`, `environment`, `pinNumber`, `contentVersion`, `editedAt`, `deletedAt` and `deletedByName`; add `RevisionDTO` and `DeletedItemDTO`
    - Update `packages/shared/test/arbitraries/api-requests.ts` and the existing schema tests
    - _Requirements: 2.3, 2.4, 2.5, 2.6, 2.7, 5.6, 5.7, 6.1, 6.3, 7.1, 7.2, 9.11, 10.9, 11.5_
  - [x] 1.13 Write property test for Property 9: Priority validation
    - **Property 9: Priority validation**
    - **Validates: Requirements 5.7, 6.3**
  - [x] 1.14 Add the scroll Bridge messages
    - In `packages/shared/src/bridge.ts` add `scroll.to` (`feedbackId`, `scrollX`, `scrollY`, integers 0 to 10,000,000) and `scroll.applied` (`feedbackId`) to `BridgeMessageSchema`
    - Extend `packages/shared/test/arbitraries/bridge.ts`, so the existing Bridge round-trip and rejection properties cover the new types
    - _Requirements: 4.6, 4.16_

- [x] 2. Database schema and migration
  - [x] 2.1 Update the Prisma schema
    - Add the `Priority` enum; add `priority`, `environment`, `pinNumber`, `contentVersion`, `editedAt`, `deletedAt` and `deletedById` to Feedback; add `contentVersion`, `editedAt`, `deletedAt` and `deletedById` to Reply; add the `Revision` model with its unique indexes
    - Map Priority in `apps/web/src/server/enum-map.ts` and extend `enum-map.test.ts`
    - _Requirements: 5.1, 11.5, 12.1, 13.3, 14.3_
  - [x] 2.2 Write the `feedback_improvements` migration
    - Backfill Priority None, `pinNumber` with `ROW_NUMBER()` per Page by `(createdAt, id)`, and Revision 1 for every Feedback and Reply
    - Add the CHECK constraints for the Revision parent, the Revision content shape, `version >= 1`, and `deletedAt`/`deletedById` pairing; add the trigger that rejects Revision updates
    - Update `prisma/seed.ts` so seeded Feedback has a Selectable_Priority, a `pinNumber` and Revision 1, and stays idempotent
    - _Requirements: 5.2, 12.2, 12.10, 13.8_
  - [x] 2.3 Write database tests for the migration and constraints
    - Under `pnpm test:db`: the backfills; Revision CHECK rejections; the trigger rejecting Revision updates; `(pageId, pinNumber)` uniqueness; and an applied-migrations-equal-schema check
    - _Requirements: 5.2, 12.2, 12.10, 13.8_

- [x] 3. Checkpoint: shared package and database
  - Run `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm test:db`, and make sure all tests pass. Ask the user if questions arise.

- [x] 4. Server services
  - [x] 4.1 Implement item access decisions
    - In `apps/web/src/server/guard.ts` add the pure `decideItemAccess` and `requireItem`, which loads `authorId` and `deletedAt` once and applies the order 401, Not_Found_Response, 403, with the Owner exception for deleted reads
    - _Requirements: 16.2, 16.3, 16.5, 13.5, 13.6, 14.5, 15.6_
  - [x] 4.2 Write property test for Property 11: Access check order with deleted items
    - **Property 11: Access check order with deleted items**
    - **Validates: Requirements 10.10, 12.6, 13.5, 13.6, 14.5, 15.6, 16.3**
  - [x] 4.3 Extend Feedback creation
    - In `services/feedback.ts`, store `priority` and `environment`, assign `pinNumber` as `max + 1` under a Page row lock with one retry on a unique violation, and insert Revision 1, all in one transaction
    - Update `toFeedbackDTO` and the existing create tests
    - _Requirements: 2.3, 2.5, 2.6, 5.6, 12.1, 13.8_
  - [x] 4.4 Implement Feedback patch dispatch and Content_Edit
    - Add Priority to the triage patch, keeping `contentVersion` and history unchanged
    - Add the pure `applyContentEdit` (no-op, conflict or update) and the transactional write `UPDATE ... WHERE contentVersion = expected` with a Revision insert; on a stale version return 409 with the current DTO
    - Reject edits on archived Projects with 409
    - _Requirements: 6.1, 6.4, 9.7, 9.8, 9.10, 9.16, 13.11_
  - [x] 4.5 Write property test for Property 16: Content_Edit preserves non-content fields
    - **Property 16: Content_Edit preserves non-content fields**
    - **Validates: Requirements 9.16**
  - [x] 4.6 Write property test for Property 17: Revision_History invariant over operation sequences
    - **Property 17: Revision_History invariant over operation sequences**
    - Use an in-memory `FeedbackRepo` and Reply repo with generated operation sequences
    - **Validates: Requirements 6.4, 9.7, 9.8, 9.10, 10.5, 10.6, 10.8, 12.1, 12.11**
  - [x] 4.7 Implement Feedback soft deletion and filtering
    - Add `deleteFeedback` (`UPDATE ... WHERE deletedAt IS NULL`; zero rows gives Not_Found_Response; archived gives 409)
    - Make `feedbackFilterWhere`, `matchesFeedbackFilter` and `listPageFeedback` exclude Deleted_Items and support `priority`
    - _Requirements: 7.1, 13.3, 13.5, 13.6, 13.11_
  - [x] 4.8 Write property test for Property 12: Filtered lists match the reference model and exclude Deleted_Items
    - **Property 12: Filtered lists match the reference model and exclude Deleted_Items**
    - **Validates: Requirements 7.1, 7.3, 13.6, 13.7**
  - [x] 4.9 Write property test for Property 18: Pin numbers are stable under deletion
    - **Property 18: Pin numbers are stable under deletion**
    - **Validates: Requirements 13.8**
  - [x] 4.10 Implement Reply edit and deletion
    - In `services/replies.ts`, add `editReply` and `deleteReply` mirroring Feedback, insert Revision 1 on Reply creation, and exclude deleted Replies and Replies of deleted Feedback from every list and count
    - _Requirements: 10.5, 10.6, 10.8, 10.10, 12.1, 14.3, 14.5, 14.6, 14.9_
  - [x] 4.11 Implement the revisions service
    - Create `services/revisions.ts` with `listFeedbackRevisions` and `listReplyRevisions`, ordered by version ascending with editor names
    - _Requirements: 12.3, 12.4, 12.12_
  - [x] 4.12 Implement the deleted items service
    - Create `services/deleted.ts` with the pure `groupDeletedItems` and `listDeleted`, which uses `UNION ALL`, `(deletedAt desc, id desc)` order and the existing cursor helper
    - _Requirements: 15.1, 15.8_
  - [x] 4.13 Write property test for Property 19: Deleted_View grouping
    - **Property 19: Deleted_View grouping**
    - **Validates: Requirements 15.1, 15.8**
  - [x] 4.14 Update dashboard counts and add the urgent selection
    - In `services/dashboard.ts` exclude Deleted_Items from `loadStatusCounts` and the `/projects` Open counts; add the pure `selectUrgent` and `loadUrgent(projectId, 10)` returning `{ total, items }`
    - _Requirements: 8.1, 8.3, 8.6, 13.7_
  - [x] 4.15 Write property test for Property 14: Urgent selection
    - **Property 14: Urgent selection**
    - **Validates: Requirements 8.1, 8.3, 13.7**

- [x] 5. API routes
  - [x] 5.1 Add Feedback PATCH, DELETE and history routes
    - Wire `PATCH` (triage and Content_Edit) and `DELETE` in `app/api/projects/[projectId]/feedback/[feedbackId]/route.ts` and add `.../history/route.ts`, using `requireItem` with the right operations
    - Let Owners read a deleted Feedback through `GET feedback/:feedbackId`
    - Add route tests for 200, 204, 400, 403, 404 and 409 outcomes
    - _Requirements: 6.1, 6.2, 9.7, 9.9, 9.10, 9.11, 12.3, 12.5, 12.6, 13.3, 13.4, 13.5, 15.6_
  - [x] 5.2 Add Reply PATCH, DELETE and history routes
    - Create `app/api/projects/[projectId]/feedback/[feedbackId]/replies/[replyId]/route.ts` and `.../history/route.ts`, with route tests
    - _Requirements: 10.5, 10.7, 10.8, 10.9, 10.10, 12.4, 12.5, 14.3, 14.4, 14.5_
  - [x] 5.3 Add the deleted list route
    - Create `app/api/projects/[projectId]/deleted/route.ts` (Owner only, cursor pagination), with route tests
    - _Requirements: 15.1, 15.2_
  - [x] 5.4 Update route inventory, rate limits and CORS
    - Extend `route-inventory.test.ts` with the new routes and methods; register the PATCH and DELETE routes as write routes; list the implemented methods in preflight responses; assert that only the create and edit services write Revisions
    - _Requirements: 12.10, 16.5, 16.7_

- [x] 6. Checkpoint: server
  - Run `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm test:db`, and make sure all tests pass. Ask the user if questions arise.

- [x] 7. Annotation_Package and Widget
  - [x] 7.1 Implement the Environment_Collector
    - Create `packages/annotation/src/environment-collector.ts` with `collectEnvironment(win, { hintsTimeoutMs })`: Client Hints with a 500 ms timeout, falling back to `parseUserAgent`; synchronous reads of viewport and scroll before any `await`; null on any missing or throwing API
    - Add example tests for Client Hints, fallback, timeout, and a test that it reads no cookies, storage or form values
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.10_
  - [x] 7.2 Write property test for Property 1: Collected environment is always valid and rounded
    - **Property 1: Collected environment is always valid and rounded**
    - **Validates: Requirements 1.1, 1.2, 1.3, 1.7**
  - [x] 7.3 Add Priority and environment to the Composer
    - Add the Priority selector with None selected, the "choose a Priority" validation and focus, Priority kept on re-anchoring and failure, and `priority` and `environment` in the create request
    - Extend `composer.test.ts` and `composer-behavior.test.ts`
    - _Requirements: 1.9, 5.3, 5.4, 5.5, 5.8, 5.9_
  - [x] 7.4 Implement the confirmation dialog inside the Pinpoint_UI_Root
    - Create `packages/annotation/src/confirm-dialog.ts` (`role="alertdialog"`, focus trap, Escape, focus return, confirm disabled while pending), styled with design tokens
    - _Requirements: 13.12, 13.13, 14.10, 16.6_
  - [x] 7.5 Extend the ApiClient
    - Add `setPriority`, `editFeedback`, `deleteFeedback`, `editReply`, `deleteReply`, `getFeedbackHistory` and `getReplyHistory` to `hosts.ts`, implement them in `apps/widget/src/api-client.ts`, and return `userId` from `getMyRole`
    - Extend `api-client.test.ts` and the test host helpers
    - _Requirements: 16.5_
  - [x] 7.6 Use stored Pin numbers and add Priority to Pin labels
    - Make `feedback-store.ts` use `FeedbackDTO.pinNumber`; make `pinLabel` include the Priority; update the pin numbering and renderer tests
    - _Requirements: 6.9, 13.7, 13.8_
  - [x] 7.7 Add the new controls to the In_Page_Panel
    - Add the Priority badge, control and filter, the Edited_Marker, Feedback and Reply edit forms with Edit_Confirmation, delete controls with Delete_Confirmation, and the history dialog, shown according to `canOnItem`
    - Extend `in-page-panel.test.ts` with Role and author matrices
    - _Requirements: 6.5, 6.8, 7.4, 9.1, 9.3, 9.4, 9.6, 9.12, 9.13, 9.14, 9.15, 10.1, 10.3, 10.11, 10.12, 11.1, 11.3, 12.7, 12.8, 12.9, 13.1, 13.9, 13.10, 14.1, 14.7, 14.8, 16.4, 16.6_
  - [x] 7.8 Handle the scroll Bridge message in the Widget
    - Add `clampScroll` and the `scroll.to` handler (clamp, scroll, resolve, highlight and activate the Pin without `scrollIntoView`, then send `scroll.applied`) in `init.ts` and `apps/widget/src/bridge-panel.ts`
    - _Requirements: 4.6, 4.7, 4.9_
  - [x] 7.9 Write property test for Property 7: Scroll clamping
    - **Property 7: Scroll clamping**
    - **Validates: Requirements 4.6**

- [x] 8. Dashboard and Review_Workspace UI
  - [x] 8.1 Create the ConfirmDialog component
    - Create `apps/web/src/components/confirm-dialog.tsx` on native `<dialog>` with `showModal()`, `pending`, `onCancel` on Escape and focus return
    - Add a jsdom `showModal` polyfill to the test setup, and behavior tests for open, Escape, cancel focus return and a single request per confirmation
    - _Requirements: 9.3, 9.6, 13.2, 13.12, 13.13, 14.2_
  - [x] 8.2 Add the PriorityBadge
    - Add `PriorityBadge` to `ui-state/badges.tsx`, with a distinct token color per value and the Urgent glyph plus visually hidden text; extend the badge and token contrast tests
    - _Requirements: 6.7_
  - [x] 8.3 Create the Environment section
    - Create `components/feedback/environment-section.tsx` using `environmentRows`, `Text` and `CopyButton`, including the "Environment not captured" state with the Anchor viewport
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5_
  - [x] 8.4 Write property test for Property 5: Environment values render as literal text
    - **Property 5: Environment values render as literal text**
    - **Validates: Requirements 3.5**
  - [x] 8.5 Create the HistoryViewer
    - Create `components/feedback/history-viewer.tsx`, listing Revisions newest first with "Current" and "Original" labels, as plain text
    - _Requirements: 12.9_
  - [x] 8.6 Update ThreadView
    - Add the Priority badge or control with revert on failure, the Environment section, the Recreate_Action link, the Edited_Marker with tooltip and accessible description, the Feedback and Reply edit forms with Edit_Confirmation and the 409 "changed elsewhere" state, delete controls with Delete_Confirmation, and view history controls, all gated by `canOnItem`
    - On the Dashboard thread page, navigate to the feedback list after deletion
    - Extend `thread-view.test.tsx` and `feedback.behavior.test.tsx`
    - _Requirements: 4.1, 4.2, 6.5, 6.6, 6.8, 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.12, 9.13, 9.14, 9.15, 10.1, 10.2, 10.3, 10.4, 10.11, 10.12, 11.1, 11.2, 11.4, 12.7, 12.8, 13.1, 13.2, 13.9, 13.10, 14.1, 14.2, 14.7, 14.8, 16.4_
  - [x] 8.7 Add the Priority filter and Edited_Marker to the lists
    - Update `feedback-browser.tsx`, the Review_Workspace sidebar and `src/lib/feedback-query.ts` for the `priority` parameter; show the Priority badge and Edited_Marker on list entries
    - _Requirements: 6.8, 7.4, 7.5, 7.6, 11.3_
  - [x] 8.8 Write property test for Property 13: Filter state survives the query string
    - **Property 13: Filter state survives the query string**
    - **Validates: Requirements 7.5, 7.6**
  - [x] 8.9 Add the Urgent_Section to the Project overview
    - In `app/(dashboard)/projects/[projectId]/page.tsx` render `loadUrgent` results with the listed fields, the total, the "view all" link when the total exceeds 10, and the empty state; extend `overview.behavior.test.tsx`
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6_
  - [x] 8.10 Create the Deleted_View
    - Create `app/(dashboard)/projects/[projectId]/feedback/deleted/page.tsx` with the grouped list, history controls, the Owner-only notice and the "Back to Feedback" link; add the Owner-only link on the feedback page
    - _Requirements: 15.3, 15.4, 15.5, 15.7, 15.8_
  - [x] 8.11 Implement Recreate_Mode in the Review_Workspace
    - In `src/lib/review-workspace.ts` add `fitScale` and the `RecreateState` reducer; in `review-workspace.tsx`, read and write the `recreate` parameter with `router.replace`, size and scale the iframe, show the size and scale in the toolbar, send `scroll.to` or `thread.select` after the handshake, show the Environment_Mismatch_Notice, handle exit, presets, the not-found state and the embed fallback text
    - Add behavior tests for entry from the URL and from the sidebar, exit, presets, not found, the mismatch notice and the fallback
    - _Requirements: 4.3, 4.4, 4.5, 4.6, 4.8, 4.9, 4.10, 4.11, 4.12, 4.13, 4.14, 4.15_
  - [x] 8.12 Write property test for Property 6: Recreate scale fits and is maximal
    - **Property 6: Recreate scale fits and is maximal**
    - **Validates: Requirements 4.5**

- [x] 9. Checkpoint: client
  - Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build:widget` (still within 150 KB gzipped) and `pnpm format:check`, and make sure all tests pass. Ask the user if questions arise.

- [x] 10. Acceptance tests and documentation
  - [x] 10.1 Extend the Playwright Acceptance_Suite
    - Add scenarios: submit Feedback with a Priority on the Demo_Site and see it in the Urgent_Section; edit with confirmation and see the Edited_Marker and history; delete with confirmation as author and as Owner and find it in the Deleted_View; Recreate from a Dashboard thread opens the workspace at the captured size and scroll position
    - _Requirements: 4.2, 4.4, 4.6, 5.5, 8.1, 9.14, 11.1, 12.9, 13.3, 15.4_
  - [x] 10.2 Update the README
    - Describe Priority, editing and history, deletion and the Deleted_View, and the Recreate_Action in the "Using Pinpoint" section
    - _Requirements: 4.1, 5.3, 9.1, 13.1, 15.3_

- [-] 11. Final checkpoint
  - Run the full suite including `pnpm test:db` and `pnpm test:e2e`, and make sure all tests pass. Ask the user if questions arise.

## Notes

- Tasks marked `*` are optional property tests and can be skipped for a faster first pass.
- Property tests use fast-check with at least 100 runs and map one-to-one to the design's Correctness Properties 1 to 19.
- Back up the production database before deploying the migration in task 2.2.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "1.7", "1.8", "1.10", "1.14"] },
    { "id": 1, "tasks": ["1.3", "1.4", "1.5", "1.6", "1.9", "1.11", "1.12", "2.1"] },
    { "id": 2, "tasks": ["1.13", "2.2"] },
    { "id": 3, "tasks": ["2.3"] },
    { "id": 4, "tasks": ["3"] },
    { "id": 5, "tasks": ["4.1", "4.3", "4.11", "4.14"] },
    { "id": 6, "tasks": ["4.2", "4.4", "4.10", "4.15"] },
    { "id": 7, "tasks": ["4.5", "4.6", "4.7"] },
    { "id": 8, "tasks": ["4.8", "4.9", "4.12"] },
    { "id": 9, "tasks": ["4.13", "5.1", "5.2", "5.3"] },
    { "id": 10, "tasks": ["5.4"] },
    { "id": 11, "tasks": ["6"] },
    { "id": 12, "tasks": ["7.1", "7.4", "7.5", "7.8", "8.1", "8.2", "8.3", "8.5", "8.9", "8.11"] },
    { "id": 13, "tasks": ["7.2", "7.3", "7.6", "7.9", "8.4", "8.6", "8.7", "8.10", "8.12"] },
    { "id": 14, "tasks": ["7.7", "8.8"] },
    { "id": 15, "tasks": ["9"] },
    { "id": 16, "tasks": ["10.1", "10.2"] },
    { "id": 17, "tasks": ["11"] }
  ]
}
```
