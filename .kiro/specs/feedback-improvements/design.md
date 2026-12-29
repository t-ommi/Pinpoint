# Design Document

## Overview

This design adds four capabilities to the existing Pinpoint monorepo, as specified in [requirements.md](./requirements.md):

1. **Environment capture and Recreate_Mode.** The Annotation_Package collects an Environment_Snapshot when the Composer submits. The API validates and stores it as JSON on Feedback. Thread_Surfaces show it, and the Review_Workspace can recreate the reviewer's Page, viewport and scroll position.
2. **Priority.** A new `Priority` enum column on Feedback, required on creation, changeable by Owners, Members and the Item_Author, filterable everywhere, and summarised in a new Urgent_Section on the Project overview page.
3. **Content editing with Revision_History.** Feedback and Replies gain `contentVersion`, `editedAt` and an append-only revision table. Edits use optimistic concurrency through `expectedVersion`. Every edit goes through an Edit_Confirmation dialog.
4. **Soft deletion.** Feedback and Replies gain `deletedAt` and `deletedById`. Deleted_Items disappear from every read path for non-Owners. Owners see them in the Deleted_View. Every deletion goes through a Delete_Confirmation dialog.

### Key decisions

| Decision | Choice | Alternatives considered | Reason |
| --- | --- | --- | --- |
| Environment storage | Nullable `environment Json` column on Feedback, validated by a Zod schema with `version` 1 | Separate table; individual columns | Matches how Anchor is stored; the data is read only with its Feedback; versioning lets the format grow. |
| Browser and OS detection | User-Agent Client Hints (`navigator.userAgentData.getHighEntropyValues`) with a 500 ms timeout, then a small in-house UA parser | `ua-parser-js` | The Widget has a 150 KB gzipped budget (MVP Req 10.6). Recognising five browsers and six OSes needs about 60 lines of regular expressions. |
| Recreate scope | Page, viewport size, scroll position and the highlighted element. Browser, OS, DPR and color scheme are reported in the Environment_Mismatch_Notice only | Device emulation | An iframe cannot change the browser engine, OS or device pixel ratio. Saying so is more honest than faking it. |
| Recreate scroll | New Bridge message `scroll.to` from the workspace to the Widget, applied before the thread selection highlight | Encode scroll in the iframe URL | The host page owns its URL. Bridge messages already carry validated commands with origin checks. |
| Required Priority | DB enum includes `None` for legacy rows. The create schema accepts only Selectable_Priority values. The Composer defaults to None and blocks submit | Nullable column | A non-null column keeps filters simple (`priority=None` finds legacy Feedback). The requirement that a creator chooses is enforced in both the Composer and the API. |
| Revision storage | One append-only `Revision` table with `feedbackId` or `replyId` (exactly one set, enforced by CHECK), `version` and a content snapshot | Separate tables per item type; JSON history column on each item | One table gives one history endpoint shape and one invariant. A unique index on `(feedbackId, version)` and `(replyId, version)` enforces one Revision per version. |
| Concurrency for edits | `expectedVersion` in the request; the update uses `WHERE id = ? AND contentVersion = ?` | Last write wins | Two editors cannot silently overwrite each other; the 409 path is already used for Status conflicts. |
| Deletion | Soft delete with `deletedAt` and `deletedById` | Hard delete | Owners must see deleted items and their history (Req 15). Revisions stay intact. |
| Stable Pin numbers | New `pinNumber` integer column on Feedback, assigned at creation as `max(pinNumber on Page) + 1`, unique per Page, backfilled by creation order | Compute from creation order on each read | MVP Req 18.2 numbers Pins by creation order. Once Deleted_Items are hidden, clients can no longer count them. A stored number keeps numbers stable and moves the computation to one place. |
| Confirmation dialogs | A shared `ConfirmDialog` React component built on the native `<dialog>` element with `showModal()`. The Annotation_Package gets an equivalent inside the Pinpoint_UI_Root | Inline confirmations as in settings; adding Radix Dialog | `showModal()` gives focus containment, Escape handling and inert background in Chromium, the only supported browser. It adds no dependency and satisfies MVP Req 29.9. |
| Permission rules with authorship | Extend `PERMISSIONS` with author-aware rules evaluated by a pure `decideItemAccess` function | Ad hoc checks in each handler | MVP Req 6.11 requires one shared definition used by the API and every interface. |

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Reviewed website (Widget)"]
    EC[Environment_Collector]
    CMP[Composer + Priority selector]
    IPP[In_Page_Panel<br/>edit / delete / history]
    PR[Pin_Renderer]
    SCR[Scroll handler]
  end
  subgraph App["Pinpoint_App (Next.js)"]
    RW[Review_Workspace<br/>Recreate_Mode]
    TS[Thread_Surfaces<br/>ThreadView + ConfirmDialog + HistoryViewer]
    OV[Project overview<br/>Urgent_Section]
    DV[Deleted_View]
    API[API route handlers]
    SVC[Services: feedback, replies, revisions, deleted]
    G[Permission_Guard<br/>decideItemAccess]
  end
  subgraph Shared["Shared_Package"]
    ENV[Environment_Schema]
    PRI[Priority enum + schemas]
    PERM[PERMISSIONS + item rules]
    BR[Bridge schemas + scroll.to]
    UA[UA parser]
  end
  DB[(PostgreSQL)]

  EC --> CMP --> API
  IPP --> API
  RW <-- Bridge --> SCR
  RW --> TS
  TS --> API
  OV --> SVC
  DV --> API
  API --> G --> SVC --> DB
  EC -.uses.-> UA
  API -.validates.-> ENV
  API -.validates.-> PRI
  G -.reads.-> PERM
  RW -.uses.-> BR
```

### Request flow for a confirmed edit

```mermaid
sequenceDiagram
  actor A as Item_Author
  participant UI as ThreadView
  participant D as ConfirmDialog
  participant API as PATCH /feedback/:id
  participant G as Permission_Guard
  participant S as Feedback service
  participant DB as PostgreSQL

  A->>UI: Edit, change text, Save
  UI->>UI: validate (title/body limits)
  UI->>D: open Edit_Confirmation
  A->>D: Confirm
  D->>API: {title, body, category, expectedVersion}
  API->>G: auth, membership, item visible, isAuthor
  G-->>API: allowed
  API->>S: applyContentEdit
  S->>DB: tx: UPDATE ... WHERE contentVersion = expected; INSERT Revision
  DB-->>S: updated row
  S-->>API: FeedbackDTO (contentVersion+1, editedAt)
  API-->>UI: 200
  UI->>UI: close dialog and form, show Edited_Marker, announce
```

## Components and Interfaces

### Shared_Package (`packages/shared/src`)

**`environment.ts` (new)**

```ts
export const ENVIRONMENT_VERSION = 1;
export const EnvironmentSchema: z.ZodType<EnvironmentSnapshot>; // strict, bounds of Req 2.2
export type EnvironmentSnapshot = {
  version: 1;
  browserName: string | null; browserVersion: string | null;
  osName: string | null; osVersion: string | null;
  userAgent: string | null;
  viewportWidth: number | null; viewportHeight: number | null;
  screenWidth: number | null; screenHeight: number | null;
  devicePixelRatio: number | null;
  scrollX: number | null; scrollY: number | null;
  language: string | null; timeZone: string | null;
  colorScheme: "light" | "dark" | null;
  touchSupport: boolean | null;
};
/** Returns null for any value the schema rejects (Req 2.9). */
export function parseEnvironmentValue(value: unknown): EnvironmentSnapshot | null;
/** Ordered label/value rows for display; null values become "Unknown" (Req 3.1, 3.2). */
export function environmentRows(env: EnvironmentSnapshot): { label: string; value: string }[];
/** Plain text for the copy control, including the user agent and Canonical_URL (Req 3.4). */
export function environmentText(env: EnvironmentSnapshot | null, canonicalUrl: string, fallbackViewport: Viewport): string;
/** Compared fields whose captured and current values differ (Req 4.10, 4.11). */
export function environmentMismatches(captured: EnvironmentSnapshot, current: CurrentEnvironment): Mismatch[];
export type Mismatch = { field: "browserName" | "browserMajorVersion" | "osName" | "devicePixelRatio" | "colorScheme"; captured: string; current: string };
```

`environmentMismatches` skips a field when either side is null. Browser major version is the part of `browserVersion` before the first `.`.

**`user-agent.ts` (new)** — `parseUserAgent(ua: string): { browserName, browserVersion, osName, osVersion }`, each nullable. Order of checks matters: Edge (`Edg/`) and Opera (`OPR/`) before Chrome, Chrome before Safari, iOS (`iPhone|iPad`) before macOS, ChromeOS (`CrOS`) and Android before Linux.

**`enums.ts`** — add `PRIORITIES = ["None", "Low", "Medium", "High", "Urgent"]`, `SELECTABLE_PRIORITIES` (without None), `PrioritySchema`, `SelectablePrioritySchema`, and `priorityRank`.

**`api-schemas.ts`** changes:

- `CreateFeedbackInput` gains `priority: SelectablePrioritySchema` (required) and `environment: EnvironmentFieldSchema.optional()`.
- `PatchFeedbackInput` becomes a union of two strict shapes, distinguished by the presence of `expectedVersion`:
  - **Triage patch**: any non-empty subset of `status`, `priority` (Selectable only), `anchor`.
  - **Content_Edit**: `title`, `body`, `category`, `expectedVersion` (positive integer), all required. Mixing content fields with triage fields fails validation with all offending field names.
  - An `environment` key fails as an unrecognized key (Req 2.7).
- `EditReplyInput = { body: ReplyBodySchema, expectedVersion }`.
- `FeedbackListQuery` gains `priority: PrioritySchema.optional()`.
- `DeletedListQuery = { cursor?: string }`.
- `FeedbackDTO` gains `priority`, `environment: unknown` (parsed client-side), `pinNumber`, `contentVersion`, `editedAt: string | null`, and, only in Owner reads of Deleted_Items, `deletedAt` and `deletedByName`.
- `ReplyDTO` gains `contentVersion` and `editedAt`.
- New `RevisionDTO = { version, title?, body, category?, editorName, savedAt }` and `DeletedItemDTO` (Req 15.1).

**`feedback-text.ts`** — add `joinFeedbackText(title, body)` that produces `title` alone when the body is empty, otherwise `title + "\n\n" + body`. When the original title was truncated with `…` and the body starts with the full first line (MVP Req 16.11), it returns the body alone, so the round trip through `splitFeedbackText` gives back the same title and body.

**`permissions.ts`** — keep the Role-only `PERMISSIONS` table and add item rules:

```ts
export const ITEM_RULES = {
  "feedback.priority": { minRole: "Member", author: true },
  "feedback.edit":     { minRole: null,     author: true },
  "reply.edit":        { minRole: null,     author: true },
  "feedback.delete":   { minRole: "Owner",  author: true },
  "reply.delete":      { minRole: "Owner",  author: true },
  "feedback.history":  { minRole: "Owner",  author: true },
  "reply.history":     { minRole: "Owner",  author: true },
} as const;
// Allowed when (minRole !== null && roleMeets(role, minRole)) || (author && isAuthor).
export function canOnItem(role: Role, op: ItemOperation, isAuthor: boolean): boolean;
// Role-only operation:
PERMISSIONS["deleted.view"] = "Owner";
```

`minRole: null` means no Role grants the operation, so an Owner who is not the author cannot edit (Req 9.9, 10.7).

**`bridge.ts`** — add workspace-to-Widget `scroll.to` with payload `{ feedbackId, scrollX, scrollY }` (integers 0 to 10,000,000), and Widget-to-workspace `scroll.applied` with `{ feedbackId }`. Both go into `BridgeMessageSchema`, so the existing origin, source, schema and version checks apply (Req 4.16).

### Annotation_Package (`packages/annotation/src`)

- **`environment-collector.ts` (new)** — `collectEnvironment(win: Window, opts?: { hintsTimeoutMs?: number }): Promise<EnvironmentSnapshot>`. It reads only `navigator.userAgent`, `navigator.userAgentData`, `navigator.language`, `navigator.maxTouchPoints`, `screen`, `innerWidth/innerHeight`, `scrollX/scrollY`, `devicePixelRatio`, `matchMedia` and `Intl.DateTimeFormat().resolvedOptions().timeZone`. Each read is wrapped so a throw or missing API yields null (Req 1.7). Values are rounded and clamped into schema bounds; a value that cannot be clamped becomes null, so the output always passes `EnvironmentSchema`. Scroll and viewport are read at submit time, before any `await`, so they reflect what the reviewer saw (Req 1.2).
- **`composer.ts`** — add a Priority `<select>` with None selected, its validation message, and keep Priority across re-anchoring and failures (Req 5.3 to 5.9). On submit it calls `collectEnvironment` and passes `priority` and `environment` to `ApiClient.createFeedback`.
- **`confirm-dialog.ts` (new)** — `openConfirm(ui: UiRoot, opts: { title, message, confirmLabel, destructive }): Promise<boolean>`. It renders a `role="alertdialog"` with `aria-modal` inside the Pinpoint_UI_Root, traps Tab focus, handles Escape, and returns focus to the opener. The returned promise resolves once; the confirm button is disabled after the first click until the caller calls `settle()`.
- **`in-page-panel.ts`** — add Priority badge and control, Priority filter, Edited_Marker, edit forms for Feedback and Replies, delete controls, the history dialog, and the `confirm-dialog` flows. Control visibility uses `canOnItem` with the current User ID from `getMyRole` (extended to return `userId`).
- **`hosts.ts`** — `ApiClient` gains `setPriority`, `editFeedback`, `deleteFeedback`, `editReply`, `deleteReply`, `getFeedbackHistory` and `getReplyHistory`. `PanelFeedbackItem.pinNumber` now comes from `FeedbackDTO.pinNumber`.
- **`pin-renderer.ts`** — `pinLabel(pinNumber, title, status, priority)` returns `Pin N: title, Status, Priority priority` (Req 6.9).
- **`feedback-store.ts`** — use the server `pinNumber` instead of counting by creation order (Req 13.8).
- **Scroll handler** in `init.ts` — on `scroll.to`, call `window.scrollTo(clampScroll(req, range))`, where `range` is `documentElement.scrollWidth - innerWidth` by `scrollHeight - innerHeight`. Then resolve the Anchor, outline the element and activate its Pin without calling `scrollIntoView` (Req 4.7). Finally send `scroll.applied`.

### Widget (`apps/widget/src`)

- **`api-client.ts`** — implement the new `ApiClient` methods with the Review_Token header and the existing timeout and error mapping.
- **`bridge-panel.ts`** — handle `scroll.to` by forwarding to the Annotation_Package handle.

### Pinpoint_App server (`apps/web/src/server`)

- **`guard.ts`** — add `requireItem(principal, projectId, kind, ids, op)`. It loads the item's `authorId` and `deletedAt` once and calls the pure `decideItemAccess`:

  ```ts
  type ItemFacts = { authenticated: boolean; role: Role | null; exists: boolean; deleted: boolean; isAuthor: boolean };
  function decideItemAccess(facts: ItemFacts, op: ItemOperation | Operation, ownerReadsDeleted: boolean): AccessDecision;
  // Order (Req 16.3): 401 → 404 (not member, no such item, or deleted and not (Owner and ownerReadsDeleted)) → 403.
  ```

  `ownerReadsDeleted` is true only for `GET feedback/:id`, both history endpoints and the deleted list (Req 15).
- **`services/feedback.ts`**
  - `createFeedback` assigns `pinNumber` in the transaction: `SELECT COALESCE(MAX(pinNumber), 0) + 1 ... FOR UPDATE` on the Page row, then inserts the Feedback and its Revision 1. A unique violation on `(pageId, pinNumber)` retries once.
  - `patchFeedback` dispatches on the input shape. A triage patch works as today plus `priority`. A Content_Edit calls `applyContentEdit`.
  - `applyContentEdit(row, edit, now)` is pure and returns `{ kind: "noop" } | { kind: "conflict" } | { kind: "update", row, revision }`.
  - `deleteFeedback(repo, projectId, feedbackId, userId, now)` runs `UPDATE ... SET deletedAt, deletedById WHERE id = ? AND deletedAt IS NULL`. Zero rows updated maps to Not_Found_Response.
  - `feedbackFilterWhere` always adds `deletedAt: null` and supports `priority`.
- **`services/replies.ts`** — `editReply` and `deleteReply` mirror Feedback. Every list query adds `deletedAt: null` on the Reply and on its Feedback.
- **`services/revisions.ts` (new)** — `listFeedbackRevisions` and `listReplyRevisions`, ordered by `version` ascending, joined with the editor name.
- **`services/deleted.ts` (new)** — `listDeleted(projectId, cursor)` uses a SQL `UNION ALL` of deleted Feedback and of deleted Replies whose Feedback is visible, ordered by `(deletedAt desc, id desc)` with the existing cursor helper. For each deleted Feedback it attaches its non-deleted Replies (Req 15.8). The grouping step is the pure `groupDeletedItems` function.
- **`services/dashboard.ts`** — `loadStatusCounts`, the `/projects` Open counts and the new `loadUrgent(projectId, limit = 10)` exclude Deleted_Items. `loadUrgent` returns `{ total, items }`, using the pure `selectUrgent` for ordering.
- **`rate-limit.ts`** — new PATCH and DELETE routes are registered as write routes (Req 16.7).

### API routes (`apps/web/app/api/projects/[projectId]`)

| Method and path | Operation | Success |
| --- | --- | --- |
| `POST feedback` | create, now with `priority` and `environment` | 201 |
| `GET feedback?priority=` | list with Priority filter, Deleted_Items excluded | 200 |
| `GET feedback/:feedbackId` | read; Owners can read Deleted_Items | 200 |
| `PATCH feedback/:feedbackId` | triage patch or Content_Edit | 200 |
| `DELETE feedback/:feedbackId` | soft delete | 204 |
| `GET feedback/:feedbackId/history` | Revision_History | 200 |
| `PATCH feedback/:feedbackId/replies/:replyId` | Reply edit | 200 |
| `DELETE feedback/:feedbackId/replies/:replyId` | Reply soft delete | 204 |
| `GET feedback/:feedbackId/replies/:replyId/history` | Reply Revision_History | 200 |
| `GET deleted` | Deleted_View list, Owner only | 200 |

All new routes are Widget routes and use the existing CORS handling (MVP Req 9), with `Access-Control-Allow-Methods` listing `GET, PATCH, DELETE` where implemented. Archived Projects reject edit and delete requests with 409 (Req 13.11, 14.9).

### Pinpoint_App UI (`apps/web`)

- **`src/components/confirm-dialog.tsx` (new)** — `<ConfirmDialog open title description confirmLabel pending onConfirm onCancel returnFocusRef />` on native `<dialog>`. `pending` disables the confirm button (Req 13.13). Escape triggers the `cancel` event, which maps to `onCancel` (Req 9.6, 13.12).
- **`src/components/feedback/thread-view.tsx`** — adds the Priority badge or control, the Environment section, the Recreate_Action link, the Edited_Marker, the edit, delete and history controls, and the edit forms. It takes `currentUserId` and `role` and uses `canOnItem`.
- **`src/components/feedback/environment-section.tsx` (new)** — renders `environmentRows` as a `<dl>` using the `Text` component, with a copy button reusing `CopyButton`.
- **`src/components/feedback/history-viewer.tsx` (new)** — a `<dialog>` listing Revisions newest first, labelled "Current" and "Original" (Req 12.9).
- **`src/components/ui-state/badges.tsx`** — `PriorityBadge` with distinct token colors per value. Urgent adds a `!` glyph and the visually hidden text "urgent" (Req 6.7).
- **`src/components/feedback/feedback-browser.tsx`** and the Review_Workspace sidebar — add the Priority filter and Edited_Marker. `src/lib/feedback-query.ts` handles the `priority` parameter.
- **`app/(dashboard)/projects/[projectId]/page.tsx`** — adds the Urgent_Section under the counts.
- **`app/(dashboard)/projects/[projectId]/feedback/deleted/page.tsx` (new)** — the Deleted_View. The route segment `deleted` is static, so Next.js matches it before `[feedbackId]`. The page checks `can(role, "deleted.view")` and otherwise shows the Owner-only notice (Req 15.5).
- **`review-workspace.tsx` and `src/lib/review-workspace.ts`** — Recreate_Mode state:

  ```ts
  type RecreateState =
    | { kind: "off" }
    | { kind: "loading"; feedbackId: string }
    | { kind: "on"; feedback: FeedbackDTO; viewport: { width: number; height: number }; scroll: { x: number; y: number } | null; mismatches: Mismatch[] }
    | { kind: "notFound" };
  /** Largest uniform scale ≤ 1 at which the captured size fits the available area (Req 4.5). */
  export function fitScale(captured: Size, available: Size): number;
  ```

  The iframe keeps `width` and `height` equal to the Captured_Viewport, and a wrapper applies `transform: scale(s)` with `transform-origin: top left` and sizes itself to the scaled box. After `handshake.ack`, the workspace sends `scroll.to` when a scroll position exists, otherwise `thread.select` (Req 4.6, 4.8). The `recreate` query parameter is synchronised with `router.replace`, so the page does not reload (Req 4.13). Choosing a preset or the exit control resets the state (Req 4.12). The current browser values for mismatch comparison come from `parseUserAgent`/Client Hints, `devicePixelRatio` and `matchMedia` in the workspace window.

## Data Models

### Prisma schema changes

```prisma
enum Priority {
  NONE   @map("None")
  LOW    @map("Low")
  MEDIUM @map("Medium")
  HIGH   @map("High")
  URGENT @map("Urgent")
}

model Feedback {
  // existing fields …
  priority       Priority   @default(NONE)
  /// Environment_Snapshot v1 or null; validated by EnvironmentSchema on write.
  environment    Json?
  /// Stable Pin number on its Page, including Deleted_Items.
  pinNumber      Int
  contentVersion Int        @default(1)
  editedAt       DateTime?
  deletedAt      DateTime?
  deletedById    String?    @db.Uuid
  deletedBy      User?      @relation("FeedbackDeletedBy", fields: [deletedById], references: [id], onDelete: Restrict)
  revisions      Revision[]

  @@unique([pageId, pinNumber])
  @@index([pageId, deletedAt])
  @@index([priority, status])
}

model Reply {
  // existing fields …
  contentVersion Int        @default(1)
  editedAt       DateTime?
  deletedAt      DateTime?
  deletedById    String?    @db.Uuid
  deletedBy      User?      @relation("ReplyDeletedBy", fields: [deletedById], references: [id], onDelete: Restrict)
  revisions      Revision[]
}

model Revision {
  id         String    @id @default(uuid()) @db.Uuid
  feedbackId String?   @db.Uuid
  replyId    String?   @db.Uuid
  version    Int
  title      String?   @db.VarChar(120)
  body       String    @db.VarChar(5000)
  category   Category?
  editorId   String    @db.Uuid
  savedAt    DateTime  @default(now())
  feedback   Feedback? @relation(fields: [feedbackId], references: [id], onDelete: Cascade)
  reply      Reply?    @relation(fields: [replyId], references: [id], onDelete: Cascade)
  editor     User      @relation(fields: [editorId], references: [id], onDelete: Restrict)
  createdAt  DateTime  @default(now())
  updatedAt  DateTime  @default(now()) @updatedAt

  @@unique([feedbackId, version])
  @@unique([replyId, version])
}
```

Prisma enum keys map to shared values only through `enum-map.ts`, as today.

### Migration `feedback_improvements`

One migration, run by `prisma migrate deploy`:

1. Create the `Priority` enum. Add `priority` with default `'None'`, so every existing row gets None (Req 5.2).
2. Add `environment`, `contentVersion` (default 1), `editedAt`, `deletedAt` and `deletedById` to Feedback, and the matching columns to Reply.
3. Add `pinNumber` as nullable. Backfill with `ROW_NUMBER() OVER (PARTITION BY "pageId" ORDER BY "createdAt", id)`. Then set it `NOT NULL` and add the unique index.
4. Create `Revision` with CHECK constraints:
   - `(("feedbackId" IS NULL) <> ("replyId" IS NULL))`: exactly one parent.
   - Feedback revisions have non-null `title` and `category`; Reply revisions have null `title` and `category`.
   - `version >= 1`.
5. Backfill Revision version 1 for every Feedback and Reply from its current content, author and `createdAt` (Req 12.2).
6. CHECK `("deletedAt" IS NULL) = ("deletedById" IS NULL)` on Feedback and Reply.
7. A trigger rejects `UPDATE` and `DELETE` on `Revision` unless the delete comes from a parent cascade. In practice no application path deletes Feedback or Replies, so Revisions are never removed. This enforces Req 12.10 at the database level.

Back up the production database (Neon branch) before deploying, per `docs/deployment.md`.

### Revision invariant

For every Feedback or Reply `x`: the set of `version` values in `x.revisions` is exactly `{1, …, x.contentVersion}`, and the Revision with `version = x.contentVersion` has the same title, body and Category as `x`. `applyContentEdit` and the create path are the only writers, and both write the item and its Revision in one transaction.

## Error Handling

| Condition | Response | Client behavior |
| --- | --- | --- |
| `environment` fails the Environment_Schema on create | 400, `fields: ["environment"]` | Composer shows the generic failure (the Widget built the value, so this indicates a bug) and keeps values. |
| `priority` missing or None on create | 400, `fields: ["priority"]` | Composer already blocks this; error shown beside the Priority selector. |
| `environment` key on PATCH | 400, `fields: ["environment"]` | Not reachable from the UI. |
| Mixed content and triage fields on PATCH | 400 with each offending field | Not reachable from the UI. |
| Content_Edit or Priority change not allowed | 403 | Controls are hidden, so this indicates a Role change mid-session. Show "You can no longer do this" and refetch the Role. |
| `expectedVersion` stale | 409, `code: "version_conflict"`, body includes the current DTO | Close the dialog, keep the entered text, show "Changed elsewhere" with the latest content (Req 9.12). |
| Item deleted, or item not in Project, for a non-Owner | Not_Found_Response | Remove the item from the list and show "This item was deleted." |
| Edit or delete on an archived Project | 409, `code: "project_archived"` | Show the archived message. |
| Delete of an already deleted item | Not_Found_Response | Remove it from the list. |
| Network error or timeout on edit or delete | none | Close the dialog, keep the form or item, show retry (Req 9.13, 13.10). |
| `recreate` parameter invalid or unknown | Workspace state `notFound` | Message "The feedback to recreate was not found", Base_URL loaded (Req 4.14). |
| Client Hints slow or failing | none | Collector falls back to the UA parser after 500 ms (Req 1.8). |
| Stored `environment` invalid | none | `parseEnvironmentValue` returns null; section shows "Environment not captured" (Req 2.9). |
| `pinNumber` unique violation on concurrent create | Retry once inside the service; then 500 | The Composer's generic error path. |

All error bodies use the existing `ErrorResponse` shape and never include stack traces (existing `error-leakage` property).

## Testing Strategy

Tests follow the existing layout: `*.test.ts(x)` for examples, `*.behavior.test.tsx` for component behavior, `*.property.test.ts` for fast-check properties, `pnpm test:db` for database integration, and Playwright in `e2e` for acceptance.

- **Property tests** use **fast-check** (already a dev dependency) with Vitest, at least **100 runs** per property (`{ numRuns: 100 }` or more). Each test file starts with the comment `// Feature: feedback-improvements, Property N: <title>`, following the MVP convention. Arbitraries live beside the existing ones in `packages/shared/test/arbitraries` (`environment.ts`, `priority.ts`) and `apps/web/src/server/__arbitraries__` for item and operation sequences.
- **Example and component tests** cover UI rendering, the confirmation dialogs (open, Escape, cancel focus return, pending disables confirm, one request per confirmation), the Composer Priority selector, the Edited_Marker, the History_Viewer labels, the Environment section, the Urgent_Section empty state and link, Recreate_Mode entry, exit and the not-found state, and the In_Page_Panel controls. jsdom does not implement `HTMLDialogElement.showModal`; the test setup adds a small polyfill that sets `open` and dispatches `cancel` on Escape.
- **UA parser** uses a table of real user agent strings for Chrome, Edge, Firefox, Safari and Opera on Windows, macOS, Linux, Android, iOS and ChromeOS (Req 1.6).
- **Database tests** (`pnpm test:db`): the migration backfills Priority None, `pinNumber` by creation order and Revision 1; the CHECK constraints reject a Revision with both or neither parent; the trigger rejects Revision updates; the create transaction writes Feedback and Revision together; concurrent edits with the same `expectedVersion` produce exactly one success and one 409.
- **Route inventory** test (existing) is extended with the new routes, their methods, minimum operations and rate-limit registration, and asserts that no route writes to `Revision` except the create and edit services (Req 12.10).
- **Acceptance suite** (Playwright) adds: submit Feedback with a chosen Priority on the Demo_Site and see it in the Urgent_Section; edit with confirmation and see the Edited_Marker and history; delete with confirmation as author and as Owner, then find it in the Deleted_View; Recreate from the Dashboard thread opens the workspace at the captured size and scroll position.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system: a formal statement about what the system should do. Properties bridge human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Collected environment is always valid and rounded

*For any* simulated browser state, where each read API may be absent, throw, or return arbitrary numbers (including fractional, negative, huge and NaN values), `collectEnvironment` returns a snapshot that the Environment_Schema accepts; every numeric field in pixels is either null or equals the rounded input; `devicePixelRatio` is either null or equals the input rounded to 2 decimal places; and every field whose API was absent or threw is null.

**Validates: Requirements 1.1, 1.2, 1.3, 1.7**

### Property 2: Environment round trip

*For any* Environment_Snapshot accepted by the Environment_Schema, `EnvironmentSchema.parse(JSON.parse(JSON.stringify(snapshot)))` equals the original snapshot.

**Validates: Requirements 2.1, 2.8**

### Property 3: Environment rejection names the field

*For any* valid snapshot mutated in exactly one field to a value outside its type or bounds, or extended with one unknown key, the Environment_Schema rejects it and the reported issue path names that field or key; and the same value inside a Feedback creation body yields `environment` in `fieldErrors`.

**Validates: Requirements 2.2, 2.4**

### Property 4: Environment display rows and copy text are complete

*For any* Environment_Snapshot, `environmentRows` contains one row for each displayed field in a fixed order, a null field's value is exactly "Unknown", a non-null field's value contains the field's value as text, and `environmentText` contains every row's label and value, the full `userAgent` when non-null, and the Canonical_URL.

**Validates: Requirements 3.1, 3.2, 3.4**

### Property 5: Environment values render as literal text

*For any* Environment_Snapshot whose string fields contain arbitrary characters, including HTML and script markup, the rendered Environment section's text content contains each value verbatim and the section contains no elements other than those the component itself creates.

**Validates: Requirements 3.5**

### Property 6: Recreate scale fits and is maximal

*For any* captured size and available area with positive integer dimensions, `fitScale` returns `s` with `0 < s ≤ 1`, `captured.width × s ≤ available.width` and `captured.height × s ≤ available.height`; `s = 1` when the captured size already fits; and otherwise at least one of the two scaled dimensions equals its available dimension within 0.5 CSS pixels.

**Validates: Requirements 4.5**

### Property 7: Scroll clamping

*For any* requested scroll position and scrollable range with non-negative integers, `clampScroll` returns a position inside `[0, maxX] × [0, maxY]`, equals the request when the request is inside the range, and is idempotent.

**Validates: Requirements 4.6**

### Property 8: Mismatch detection is exact

*For any* captured snapshot and current environment, `environmentMismatches` returns exactly the compared fields (browser name, browser major version, OS name, device pixel ratio, color scheme) whose values are both non-null and differ, each with both values, and returns an empty list when no such field exists.

**Validates: Requirements 4.10, 4.11**

### Property 9: Priority validation

*For any* Feedback creation body that is otherwise valid, the body passes `CreateFeedbackInput` if and only if `priority` is one of Low, Medium, High or Urgent, and a failing body reports `priority` in `fieldErrors`; *for any* triage PATCH body, a `priority` of None or a non-Priority value is rejected with `priority` in `fieldErrors`.

**Validates: Requirements 5.7, 6.3**

### Property 10: Item permission rules match the reference table

*For any* Role, author relation (author or not) and item operation, `canOnItem` returns true exactly when the reference table allows it: Priority change for Owner, Member or author; edit for author only (never for a non-author Owner); delete and history for author or Owner; and `can(role, "deleted.view")` is true only for Owner.

**Validates: Requirements 6.1, 6.2, 9.9, 10.7, 12.5, 13.4, 14.4, 15.2, 16.1**

### Property 11: Access check order with deleted items

*For any* combination of authentication state, Membership, item existence, item deletion, author relation and Role, and *for any* item operation, `decideItemAccess` returns the first failing check in the order 401, Not_Found_Response, 403; a deleted item yields Not_Found_Response for every requester who is not an Owner, and for Owners on every operation except the Owner read operations (Feedback read, history, deleted list).

**Validates: Requirements 10.10, 12.6, 13.5, 13.6, 14.5, 15.6, 16.3**

### Property 12: Filtered lists match the reference model and exclude Deleted_Items

*For any* generated set of Feedback with random Status, Category, Priority, author, Page and deletion state, and *for any* filter combination including `priority`, the service's filtered result equals the reference filter over the non-deleted items in `(createdAt desc, id desc)` order, and every returned item also appears in the unfiltered result for the same Project.

**Validates: Requirements 7.1, 7.3, 13.6, 13.7**

### Property 13: Filter state survives the query string

*For any* filter state over Status, Category, Priority, author and Page (each set or cleared), writing it to the URL query string and reading it back yields the same state, and cleared filters leave no parameter in the query string.

**Validates: Requirements 7.5, 7.6**

### Property 14: Urgent selection

*For any* generated set of Feedback, `selectUrgent(items, 10)` returns `total` equal to the number of non-deleted items with Priority Urgent and Status Open or In progress, and `items` equal to the first `min(10, total)` of those items ordered by creation timestamp newest first.

**Validates: Requirements 8.1, 8.3, 13.7**

### Property 15: Edit form text round trip

*For any* Feedback title and body produced by `splitFeedbackText` from valid Composer text, `splitFeedbackText(joinFeedbackText(title, body))` returns the same title and body.

**Validates: Requirements 9.2, 9.5**

### Property 16: Content_Edit preserves non-content fields

*For any* Feedback row and any valid Content_Edit with a matching `expectedVersion`, `applyContentEdit` returns a row whose Status, resolved timestamp, Priority, Anchor, Environment_Snapshot, Page, author, creation timestamp, `pinNumber` and deletion fields equal the original.

**Validates: Requirements 9.16**

### Property 17: Revision_History invariant over operation sequences

*For any* sequence of operations on one Feedback and its Replies against an in-memory repository, drawn from: content edits with matching, stale or missing `expectedVersion`; no-op edits; Status, Priority and Anchor patches; and Reply edits; after each step the Revision_History of every item contains exactly one Revision for each version from 1 to the item's `contentVersion`, the latest Revision's content equals the item's content, a stale edit changes nothing and reports a conflict, a no-op edit changes nothing, and a non-content patch leaves `contentVersion` and the history unchanged.

**Validates: Requirements 6.4, 9.7, 9.8, 9.10, 10.5, 10.6, 10.8, 12.1, 12.11**

### Property 18: Pin numbers are stable under deletion

*For any* set of Feedback on one Page created in some order, and *for any* subset deleted afterwards, every remaining Feedback keeps the `pinNumber` it had before the deletions, and the Pin numbers of all Feedback on the Page, deleted or not, are exactly 1 to N in creation order.

**Validates: Requirements 13.8**

### Property 19: Deleted_View grouping

*For any* set of Feedback and Replies with random deletion states, `groupDeletedItems` lists every deleted Feedback once as a top-level entry with its non-deleted Replies nested under it; lists every deleted Reply of a non-deleted Feedback once as a top-level entry; lists no Reply of a deleted Feedback at top level; contains no non-deleted item at top level; and orders top-level entries by deleted timestamp newest first.

**Validates: Requirements 15.1, 15.8**
