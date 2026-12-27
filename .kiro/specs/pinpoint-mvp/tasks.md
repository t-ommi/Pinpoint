# Implementation Plan: Pinpoint widget MVP

## Overview

The plan follows the phases of the merged MVP plan and builds the smallest end-to-end slice early. Shared contracts come first (URL_Normalizer, Anchor format, permission matrix, Bridge schemas), then the database, the Demo_Site, the Annotation_Package and `widget.js` with a first Feedback API slice, so that a Pin survives a reload on the Demo_Site before authentication and the Dashboard exist. Later phases add Auth.js, the full Permission_Guard and CORS, collaboration features, the Dashboard and Review_Workspace, hardening, and the Acceptance_Suite with Vercel deployment.

Implementation language is TypeScript throughout, as in the design. Property tests use fast-check with Vitest, at least 100 runs each, tagged `// Feature: pinpoint-mvp, Property N: <title>`.

## Tasks

- [x] 1. Set up the monorepo and tooling
  - [x] 1.1 Scaffold the pnpm workspace and root tooling
    - Create `pnpm-workspace.yaml` registering `apps/web`, `apps/demo`, `apps/widget`, `packages/annotation`, `packages/shared`; create the root `prisma/` directory and the `e2e/` directory
    - Create minimal `package.json` per workspace, `tsconfig.base.json` with `strict: true` extended by every workspace, `eslint.config.mjs` (flat config covering all workspaces), `.prettierrc` and `.prettierignore`
    - Add root scripts: `lint`, `typecheck`, `test` (all `pnpm -r --if-present run <task>`), `format:check` (`prettier --check .`), `test:e2e` (Playwright, Chromium project only)
    - Add Vitest config per workspace (jsdom environment for `packages/annotation` and `apps/widget`), install `fast-check`, add a root `playwright.config.ts` reading `E2E_APP_URL` and `E2E_DEMO_URL`
    - Scaffold `apps/web` as a Next.js App Router app with Tailwind and shadcn/ui initialized
    - Create `.env.example` with placeholder values for `APP_URL`, `DATABASE_URL`, `DIRECT_URL`, `AUTH_SECRET`, `DEMO_URL`, `VITE_PINPOINT_PROJECT_ID`, `VITE_PINPOINT_WIDGET_URL`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8_

  - [x] 1.2 Add repository static check scripts
    - `scripts/check-no-domains.ts`: fail with file and line when `pinpoint.t-cheung.com` or `pinpoint-demo.vercel.app` appears in source files (excluding env files, deployment config and test fixtures)
    - `scripts/check-no-duplicates.ts`: fail when `"In progress"`, `"Accessibility"` or a URL normalization function is declared outside `packages/shared` and generated Prisma code
    - Wire both into the root `lint` script
    - _Requirements: 2.6, 32.4, 1.4, 1.5_

  - [x] 1.3 Write unit tests for the static check scripts
    - Fixture files with a hard-coded domain and a duplicated Status list must make the scripts exit non-zero and name the file and line
    - _Requirements: 1.5, 1.6, 2.6, 32.4_

- [x] 2. Build the shared package contracts
  - [x] 2.1 Implement enums, Result type, text and email helpers
    - `packages/shared/src/enums.ts` with `ROLES`, `STATUSES`, `CATEGORIES`, Zod enums and types; `result.ts`; `text.ts` (`collapseWhitespace`, `trimmedLength`); `email.ts` (`normalizeEmail`, `EmailSchema`: at most 254 characters, exactly one `@`, non-empty parts)
    - _Requirements: 3.9, 4.1, 4.8, 13.4, 22.1, 32.4_

  - [x] 2.2 Write property test for email normalization
    - **Property 6: Email normalization is idempotent and case-insensitive**
    - **Validates: Requirements 4.8, 22.1**

  - [x] 2.3 Implement the permission matrix
    - `permissions.ts` with `PERMISSIONS` (including `feedback.reattach`, `reviewToken.create`, `membership.list`), `roleRank`, `roleMeets`, `can`
    - _Requirements: 6.1, 6.2, 6.3, 6.11, 6.12, 8.1, 28.5_

  - [x] 2.4 Write property test for the permission matrix
    - **Property 8: Permission matrix follows the Role order**
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.11, 6.12**

  - [x] 2.5 Implement the URL_Normalizer and origin helpers
    - `url.ts`: `normalizePageUrl` (steps 1 to 8 of the design, including userinfo removal and raw-segment stable sort), `normalizeOrigin`, `originOf`, `isOriginAllowed`, typed `InvalidPageUrl` and `InvalidOrigin` errors
    - Build URL generators in `packages/shared/test/arbitraries/url.ts` (mixed-case scheme and host, default and custom ports, tracking and near-miss parameters, duplicate names, empty values, percent-encoding, fragments)
    - _Requirements: 5.2, 5.4, 5.5, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.8, 9.2_

  - [x] 2.6 Write property test for the canonical form
    - **Property 11: Canonical form**
    - **Validates: Requirements 7.1, 7.2, 7.3, 7.4, 7.5**

  - [x] 2.7 Write property test for normalization idempotence
    - **Property 12: Normalization is idempotent**
    - **Validates: Requirements 7.6**

  - [x] 2.8 Write property test for equivalent URLs
    - **Property 13: Equivalent URLs share one Canonical_URL**
    - **Validates: Requirements 7.7**

  - [x] 2.9 Write property test for invalid page URLs
    - **Property 14: Invalid page URLs give a typed error**
    - **Validates: Requirements 7.8, 7.10**

  - [x] 2.10 Write property test for origin normalization and comparison
    - **Property 7: Origin normalization and comparison**
    - **Validates: Requirements 5.2, 5.4, 5.5, 7.9, 9.2**

  - [x] 2.11 Implement the Anchor schema, printer and parser
    - `anchor.ts`: `AnchorV1Schema` (strict, bounds from Req 14.2), `printAnchor` (fixed key order, `-0` normalized to `0`), `parseAnchor` (4,096-byte UTF-8 cap, `invalid_json`, `unsupported_version`, `unknown_field`, first failing path), `parseAnchorValue`
    - Build Anchor generators in `packages/shared/test/arbitraries/anchor.ts` (boundary lengths, nulls, multi-byte strings, 0 and 1 fractions)
    - _Requirements: 3.7, 13.8, 14.1, 14.2, 14.3, 14.4, 14.5, 14.6_

  - [x] 2.12 Write property test for the Anchor round trip
    - **Property 24: Anchor print and parse round trip**
    - **Validates: Requirements 14.1, 14.2, 14.3, 14.5, 14.6**

  - [x] 2.13 Write property test for Anchor parser rejection
    - **Property 25: Anchor parser rejects invalid input**
    - **Validates: Requirements 14.4, 14.8, 28.8**

  - [x] 2.14 Implement request schemas and DTOs
    - `api-schemas.ts`: `RegisterInput`, `CreateProjectInput`, `UpdateProjectInput`, `CreateFeedbackInput` (ignored `authorId`/`author` keys), `PatchFeedbackInput`, `CreateReplyInput`, `FeedbackListQuery` (single-occurrence check), `CreateInviteInput`, `ChangeRoleInput`, `ComposerInputSchema`; `FeedbackDTO`, `ReplyDTO`, `ListResponse`, `ErrorResponse`; a `fieldErrors()` helper that returns invalid field names
    - _Requirements: 4.1, 4.10, 5.1, 5.3, 5.4, 5.5, 6.9, 16.2, 17.6, 19.2, 19.3, 20.7, 21.4, 22.10, 23.6, 31.1_

  - [x] 2.15 Write property test for bounded text inputs
    - **Property 3: Bounded text inputs are accepted exactly within their limits**
    - **Validates: Requirements 4.1, 4.9, 4.10, 4.11, 5.1, 5.3, 16.2, 16.9, 19.2, 19.3**

  - [x] 2.16 Write property test for invalid field reporting
    - **Property 4: Invalid request fields are reported by name**
    - **Validates: Requirements 17.6, 20.7, 21.4, 22.10, 23.6, 31.1, 31.2**

  - [x] 2.17 Implement the Bridge message schemas
    - `bridge.ts`: `BRIDGE_PROTOCOL_VERSION = 1`, envelope `{ ns, v, type, payload }`, discriminated union for every message type in the design table, `parseBridgeMessage`
    - _Requirements: 26.1, 26.6, 26.7_

  - [x] 2.18 Write property test for Bridge message round trip
    - **Property 45: Bridge messages round trip**
    - **Validates: Requirements 26.1**

- [x] 3. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Create the database schema, migrations and seed
  - [x] 4.1 Write the Prisma schema and initial migration
    - `prisma/schema.prisma` with User, Project, Membership, Page, Feedback, Reply, Invite, RateLimitHit and the Auth.js adapter models (UUID ids, `createdAt`, `updatedAt`), enums with `@map` labels matching the Glossary, unique and foreign key constraints from the design
    - `prisma.config.ts` pointing the CLI at `DIRECT_URL`
    - Initial migration plus hand-written SQL: Feedback `resolvedAt` CHECK, Anchor `version` CHECK, Invite `role <> 'Owner'` CHECK
    - `apps/web/src/server/enum-map.ts` as the only Prisma-to-shared enum mapping
    - _Requirements: 2.3, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 20.4, 22.10, 23.5_

  - [x] 4.2 Implement environment loading and the database client
    - `apps/web/src/server/env.ts` (`loadEnv` returning `Result`, logs names only, `process.exit(1)` on failure), called from `instrumentation.ts` and `next.config.ts`
    - `apps/web/src/server/db.ts` Prisma client singleton with the PostgreSQL driver adapter on `DATABASE_URL`
    - Add a check that every key read by `env.ts` is listed in `.env.example`
    - _Requirements: 1.8, 2.1, 2.2, 2.7, 2.8_

  - [x] 4.3 Write property test for environment validation
    - **Property 1: Environment validation names exactly the bad variables**
    - **Validates: Requirements 2.1, 2.7, 2.8**

  - [x] 4.4 Implement the idempotent seed script
    - `prisma/seed.ts` upserting 3 Users (one per Role), 1 Project with `baseUrl = DEMO_URL`, 3 Memberships, 1 Page and 3 Feedback items across Open and Resolved, all by natural keys or fixed UUIDs
    - _Requirements: 3.12, 3.13_

  - [x] 4.5 Write database integration tests for schema integrity
    - Foreign key and uniqueness rejections, `resolvedAt` and Invite Role CHECKs, `prisma migrate diff --exit-code` returns 0, seed run twice gives identical row counts
    - _Requirements: 3.3, 3.4, 3.5, 3.6, 3.11, 3.12, 3.13, 20.4, 23.5_

- [x] 5. Build the demo site
  - [x] 5.1 Implement the Vite multi-page Demo_Site
    - `apps/demo`: `index.html` and `about.html` with nav bar, footer and the Widget_Snippet injected at build time from `VITE_PINPOINT_PROJECT_ID` and `VITE_PINPOINT_WIDGET_URL`; a visible notice naming a missing value and no snippet when either is absent
    - Hero CTA `a[data-review-id="hero-cta"]` with a click handler writing to `#click-log` and a `sessionStorage` flag; a form whose submit handler prevents reload and shows `#form-confirmation`
    - `?pinpoint-test=remove-cta` switch that removes the CTA before first paint, and a `window.__demo.removeCta()` test hook
    - `apps/demo/vercel.json` with `Content-Security-Policy: frame-ancestors 'self' <APP_ORIGIN>` from environment configuration and no `X-Frame-Options`
    - _Requirements: 33.1, 33.2, 33.3, 33.4, 33.5, 33.6, 33.7, 33.8, 33.10, 2.6_

  - [x] 5.2 Write unit tests for the Demo_Site
    - Snippet injection and missing-config notice, CTA click log, form confirmation, test switch on and off
    - _Requirements: 33.3, 33.4, 33.5, 33.6, 33.7, 33.8_

- [x] 6. Build the annotation package core
  - [x] 6.1 Implement Host_Interfaces, initialization, UiRoot and the handle
    - `packages/annotation/src/hosts.ts` with `AuthProvider`, `ApiClient`, `Storage`, `PanelHost`, `ApiResult`
    - `init.ts` with `initAnnotation` validating all arguments before touching the DOM (`AnnotationInitError` naming each missing one), returning `AnnotationHandle` with idempotent `enable`, `disable`, `destroy`, `setPageUrl`
    - `ui-root.ts`: `<pinpoint-root>` host with closed shadow root, fixed `pointer-events: none` overlay, `isInsideUiRoot`; `dom.ts` with an `el()` helper that only sets `textContent`; `styles.ts` with a provisional stylesheet (replaced by design tokens in task 14.1)
    - _Requirements: 10.9, 11.3, 16.8, 18.10, 31.6, 32.1, 32.5, 32.6, 32.7, 32.8_

  - [x] 6.2 Enforce annotation package boundaries in ESLint
    - `no-restricted-globals`, `no-restricted-properties`, `no-restricted-syntax` (`innerHTML`, `outerHTML`, `insertAdjacentHTML`) and `no-restricted-imports` (`apps/*`) for `packages/annotation`
    - Add a fixture test that lints a file containing each forbidden use and expects each violation reported with its line
    - _Requirements: 32.1, 32.2, 32.3_

  - [x] 6.3 Write property test for the handle lifecycle
    - **Property 20: Handle lifecycle is idempotent and destroy is complete**
    - **Validates: Requirements 32.5, 32.7, 32.8**

  - [x] 6.4 Implement the ReviewModeController and Highlighter
    - States `off`, `select`, `reattach(feedbackId)`; one capture-phase listener set held in one `AbortController`; `enable` while on is a no-op
    - Highlighter outline (2 px) updated in one `requestAnimationFrame` on pointer move, focus, scroll and resize; hidden for UiRoot targets and on pointer leave; Escape with no Composer turns Review_Mode off
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 12.4_

  - [x] 6.5 Implement the ClickInterceptor
    - Prevent and stop the five pointer and mouse events on host elements; primary click calls `onSelect(target, clientX, clientY)`; Enter on the highlighted focused element calls `onSelect` with its center; events inside the UiRoot pass through untouched
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7_

  - [x] 6.6 Write property test for interception and Review_Mode state
    - **Property 19: Interception follows Review_Mode state**
    - **Validates: Requirements 11.1, 12.1, 12.3, 12.4, 12.5, 12.7**

  - [x] 6.7 Write unit tests for Review_Mode behavior
    - Escape behavior, events inside the UiRoot untouched, Enter on focused element, outline hidden for UiRoot targets and on pointer leave
    - _Requirements: 11.4, 11.6, 11.8, 12.2, 12.6_

  - [x] 6.8 Implement the Anchor_Generator
    - `readVisibleText`, `computeTextExcerpt`, `ariaLabel` rule, pure `computeRelative`, `buildUniqueSelector` (stable-attribute candidates, then `nth-of-type` chain, `CSS.escape`, 1,024-character cap), `generateAnchor` with `parseAnchor(printAnchor(...))` validation and a `SelectorError` result
    - Build random document generators in `packages/annotation/test/arbitraries/dom.ts` (at most 40 elements, depth at most 6, unique, duplicated and generated-looking IDs, duplicated subtrees)
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7, 13.8, 13.9_

  - [x] 6.9 Write property test for generated Anchors
    - **Property 21: Generated Anchors are valid and their selector is unique**
    - **Validates: Requirements 13.1, 13.2, 13.3, 13.8**

  - [x] 6.10 Write property test for text excerpt and label rules
    - **Property 22: Text excerpt and label rules**
    - **Validates: Requirements 13.4, 13.5, 13.7**

  - [x] 6.11 Write property test for relative click position
    - **Property 23: Relative click position**
    - **Validates: Requirements 13.6**

  - [x] 6.12 Implement the Anchor_Resolver
    - `resolveAnchor(anchor, doc, isExcluded)` with the stable-attribute, selector (try/catch on syntax errors), and tag-plus-label-or-excerpt steps; never ranks candidates; excludes the UiRoot
    - _Requirements: 15.1, 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 15.8_

  - [x] 6.13 Write property test for generate-then-resolve
    - **Property 27: Generate then resolve returns the original element**
    - **Validates: Requirements 15.1, 15.6, 15.7**

  - [x] 6.14 Write property test for ambiguity
    - **Property 28: Ambiguity yields unlocated**
    - **Validates: Requirements 15.4, 15.8**

  - [x] 6.15 Write property test for the no-guess rule
    - **Property 29: The resolver never guesses**
    - **Validates: Requirements 15.2, 15.3, 15.5**

- [x] 7. Build Pins, the feedback store, the watcher and the Composer
  - [x] 7.1 Implement the FeedbackStore and Pin numbering
    - Current Canonical_URL, Feedback list, `located` map; `setPageUrl` fetches only on Canonical_URL change and clears previous Pins; stored Anchors through `parseAnchorValue` (invalid ones become unlocated); pure `assignPinNumbers` by `(createdAt, id)`
    - _Requirements: 7.11, 7.12, 14.9, 18.2_

  - [x] 7.2 Write property test for page-change fetches
    - **Property 16: Page changes trigger fetches only on Canonical_URL change**
    - **Validates: Requirements 7.11, 7.12**

  - [x] 7.3 Write property test for invalid stored Anchors
    - **Property 26: Invalid stored Anchors become unlocated without data loss**
    - **Validates: Requirements 14.9**

  - [x] 7.4 Write property test for Pin numbering
    - **Property 32: Pin numbering is stable**
    - **Validates: Requirements 18.2, 18.8, 28.7**

  - [x] 7.5 Implement the PinRenderer and PositionLoop
    - One `<button>` per located Feedback in the fixed overlay, pure `pinPosition`, `aria-label` with number, title and Status, resolved color plus check glyph, activation by click, Enter and Space through `panel.openThread`; re-measure on capture `scroll`, `resize`, `ResizeObserver` in one `requestAnimationFrame`; in-place Status updates
    - _Requirements: 18.1, 18.3, 18.5, 18.6, 18.7, 18.9, 18.10_

  - [x] 7.6 Write property test for Pin position
    - **Property 33: Pin position**
    - **Validates: Requirements 18.1, 18.3**

  - [x] 7.7 Implement the ResolveWatcher
    - `MutationObserver` on the document element ignoring UiRoot records, 250 ms leading and trailing throttle, retry unlocated Feedback, detect disconnected located elements and move them to unlocated with Pin removal
    - _Requirements: 15.9, 15.10, 18.4, 18.8_

  - [x] 7.8 Write unit tests for the watcher and Pin semantics
    - Fake timers prove at most one pass per 250 ms and retries stop after resolution; Pin button semantics, `aria-label`, resolved style, activation keys, Status update in place
    - _Requirements: 15.9, 15.10, 18.4, 18.5, 18.6, 18.7, 18.9_

  - [x] 7.9 Implement the Composer
    - `role="dialog"` form inside the UiRoot with title, body, Category (default Other), submit and cancel; pure `placeBeside` with 8 px margin; validation through `ComposerInputSchema` with per-field messages and focus on the first invalid field; submit disabled until response; success closes and adds the Pin; failure keeps values and shows the reason; cancel and Escape return focus to the selected element; a new selection moves the Composer and swaps the Anchor; focus trap; Anchor generation error message with Composer closed
    - _Requirements: 13.9, 16.1, 16.2, 16.3, 16.4, 16.5, 16.6, 16.7, 16.9, 16.10, 29.9_

  - [x] 7.10 Write property test for Composer placement
    - **Property 30: Composer placement stays in the viewport**
    - **Validates: Requirements 16.1**

  - [x] 7.11 Write unit tests for the Composer
    - Fields and default Category, focus on open and return on close, payload with raw URL and trimmed values, success and every failure kind, moving to a new selection, generation failure
    - _Requirements: 13.9, 16.3, 16.4, 16.5, 16.6, 16.7, 16.9, 16.10_

- [x] 8. Ship widget.js with the first Feedback API slice
  - [x] 8.1 Implement the widget bootstrap and Host_Interface wiring
    - `apps/widget/src/main.ts`: find the script, pure `deriveApiOrigin`, read and trim `data-project-id`, `Symbol.for("pinpoint.widget")` instance guard, `sessionStorage` Storage with key `pinpoint:token:<projectId>` and in-memory fallback, `fetch` ApiClient (`credentials: "omit"`, Bearer header, `AbortSignal.timeout`, `ApiResult` mapping, 401 clears token), an AuthProvider that reads the stored token (popup sign-in added in task 10.10), the InPagePanel-less PanelHost stub, SPA navigation detection, launcher states, try/catch cleanup
    - esbuild IIFE build, `scripts/check-widget-size.ts` (150 KB gzip limit), copy to `apps/web/public/widget.js`
    - _Requirements: 2.4, 2.5, 7.11, 8.6, 8.7, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9, 10.10_

  - [x] 8.2 Write property test for API origin derivation
    - **Property 2: Widget API origin derivation**
    - **Validates: Requirements 2.4, 2.5**

  - [x] 8.3 Write unit tests for the widget bootstrap
    - Missing or whitespace project ID, non-http `src`, second script tag, init failure cleanup, hosts wired before the launcher is interactive, sign-in state in the launcher, `sessionStorage` key and no other storage writes, 401 handling
    - _Requirements: 2.5, 8.6, 8.7, 10.2, 10.4, 10.5, 10.7, 10.8, 10.10_

  - [x] 8.4 Implement the route pipeline skeleton and Review_Tokens
    - `apps/web/src/server/http.ts`: `defineRoute()` with the 64 KB body cap (413), Zod validation with field names (400), `toErrorResponse`, `notFound()` with the fixed body, CORS echo for allowed origins using `isOriginAllowed` with `Vary: Origin`
    - `review-token.ts`: `issueReviewToken` and `verifyReviewToken` with `jose` HS256, HKDF-derived key, claims `{ typ, sub, pid, iat, exp, jti }`, 60-minute expiry
    - Minimal `guard.ts` `requireMember` for Bearer principals; `scripts/dev-review-token.ts` that mints a token for a seeded User in development only
    - _Requirements: 6.5, 8.1, 8.3, 8.4, 9.3, 9.8, 31.2, 31.3_

  - [x] 8.5 Write property test for Review_Token verification
    - **Property 17: Review_Token verification**
    - **Validates: Requirements 8.1, 8.3, 8.4**

  - [x] 8.6 Implement the first Feedback endpoints
    - `services/feedback.ts` create transaction (Page upsert plus Feedback with Status Open, author from principal, retry once on upsert race); `GET /api/projects/:pid/feedback?pageUrl=` (full Page list ascending, cap 500, empty list for unknown Page), `POST /api/projects/:pid/feedback` (invalid page URL, disallowed origin and invalid Anchor give 400), `GET /api/projects/:pid/me`
    - _Requirements: 6.9, 7.9, 7.10, 14.7, 14.8, 17.1, 17.2, 17.3, 17.6, 17.7_

  - [x] 8.7 Write property test for author assignment
    - **Property 10: Author always comes from the principal**
    - **Validates: Requirements 6.9**

  - [x] 8.8 Wire the widget slice into the app and the Demo_Site
    - Serve `/widget.js` from `apps/web/public`, add the `widget` build to the web build, point the local Demo_Site env at the local `widget.js` and seeded Project, connect the Annotation_Package Composer and PinRenderer to the widget ApiClient
    - _Requirements: 10.6, 16.4, 16.5, 18.1, 33.5_

  - [x] 8.9 Write the slice end-to-end test
    - Playwright: with a dev Review_Token in `sessionStorage`, enable Review_Mode on the Demo_Site, click the hero CTA, submit Feedback, reload, and assert the Pin is inside the CTA rectangle
    - _Requirements: 34.3, 34.4_

- [x] 9. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 10. Add authentication, the full Permission_Guard, projects, review tokens and CORS
  - [x] 10.1 Implement Auth.js and registration
    - `password.ts` (argon2id via `@node-rs/argon2`, bcrypt fallback), `auth.ts` (Credentials provider, `jwt` strategy, 30-day `maxAge`, `Session` row keyed by `sid`, `events.signOut` deletes the row, `getCurrentUser` checks the row), `POST /api/auth/register` with the generic duplicate error and P2002 mapping
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.8, 4.10, 4.12_

  - [x] 10.2 Implement auth pages, route protection and the account page
    - `/login` and `/register` pages keeping entered values and clearing passwords, sign-out control, `proxy.ts` optimistic redirect, `(dashboard)/layout.tsx` authoritative redirect, pure `safeCallbackPath`, `/account` page with `PATCH /api/account`
    - _Requirements: 4.4, 4.5, 4.6, 4.7, 4.9, 4.11, 4.12, 24.6_

  - [x] 10.3 Write property test for the sign-in return path
    - **Property 5: Sign-in return path never leaves the app**
    - **Validates: Requirements 4.7**

  - [x] 10.4 Write unit tests for authentication
    - Hash differs from input and verifies, password never logged, identical generic errors for unknown email and wrong password, duplicate registration error
    - _Requirements: 4.2, 4.3, 4.5_

  - [x] 10.5 Complete the Permission_Guard and principal selection
    - Pure `decideAccess` implementing 401, 404, 403 order; `requireMember` and `requireResource` with request-time Membership reads; principal selection in `defineRoute` (Bearer only when `Origin` differs from the app origin, Session or Bearer when same-origin); archived-Project 409 for write operations
    - _Requirements: 5.7, 6.4, 6.5, 6.6, 6.7, 6.8, 6.10, 6.13, 8.5, 9.8_

  - [x] 10.6 Write property test for access check order
    - **Property 9: Access checks apply in a fixed order**
    - **Validates: Requirements 6.4, 6.5, 6.6, 6.7, 6.8, 6.10, 6.13, 8.5**

  - [x] 10.7 Complete CORS handling for Widget routes
    - `cors.ts` with `corsDecision`, `preflightHeaders(methods)`, `applyCors`; `OPTIONS` handlers on every Widget route (204, allowed methods per route, `Authorization, Content-Type`, max age 600); denied non-preflight 403 without ACAO; never `*` or credentials
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.9_

  - [x] 10.8 Write property test for CORS headers
    - **Property 18: CORS headers**
    - **Validates: Requirements 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.9**

  - [x] 10.9 Implement project services and routes
    - `services/projects.ts` and routes: `GET`/`POST /api/projects` (Project plus Owner Membership in one transaction, Allowed_Origins initialized to the Base_URL origin), `PATCH /api/projects/:pid` (1 to 20 normalized, deduplicated origins), `POST /api/projects/:pid/archive`
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.10_

  - [x] 10.10 Implement Review_Token issue and the sign-in popup
    - `POST /api/projects/:pid/review-token` (Session only, 409 when archived), `/widget-auth` page checking `origin` with `isOriginAllowed` and posting `pinpoint.token` to the opener with that exact target origin; widget `AuthProvider.signIn` with `window.open`, `popup_blocked` result and a Zod-validated token listener filtered by origin and source
    - Remove the development token script dependency from the widget path
    - _Requirements: 5.7, 8.1, 8.2, 8.8, 8.9, 8.10, 8.11_

  - [x] 10.11 Write unit tests for the sign-in popup flow
    - Blocked popup message with sign-in kept available, disallowed origin shows the error and sends no token, token messages from other origins ignored
    - _Requirements: 8.9, 8.10, 8.11_

  - [x] 10.12 Write database integration tests for auth and projects
    - Archived Project writes return 409 and archived list filter, Project creation with injected failure saves nothing, Review_Token after Membership removal gives 404 and after downgrade gives 403, Dashboard request after sign-out or Session row expiry redirects to `/login`
    - _Requirements: 4.6, 4.12, 5.7, 5.8, 5.10, 8.5_

- [x] 11. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 12. Add threads, replies, status, filters, invites and membership
  - [x] 12.1 Implement the Feedback list mode and detail endpoint
    - `cursor.ts` (`encodeCursor`, `decodeCursor` with HKDF-derived HMAC key bound to the Project ID); list mode with `status`, `category`, `authorId`, `pageId` filters ordered by `(createdAt desc, id desc)`, 50 per page; pure filter predicate shared with tests; foreign `pageId` gives the Not_Found_Response; `GET /api/projects/:pid/feedback/:fid` with author name and Reply count
    - _Requirements: 17.4, 17.5, 17.8, 21.1, 21.4, 21.5, 28.2_

  - [x] 12.2 Write property test for cursor pagination
    - **Property 31: Cursor pagination is complete and ordered**
    - **Validates: Requirements 17.4, 17.8, 21.1**

  - [x] 12.3 Write property test for filters
    - **Property 38: Filters match a predicate model and return a subset**
    - **Validates: Requirements 21.1, 21.2, 28.2**

  - [x] 12.4 Implement Replies
    - `services/replies.ts` and `GET`/`POST /api/projects/:pid/feedback/:fid/replies` with trimmed body, author from principal, server timestamp, ordering `(createdAt, id)` ascending through a pure `orderThread`
    - _Requirements: 6.9, 19.2, 19.3, 19.4_

  - [x] 12.5 Write property test for thread ordering
    - **Property 34: Thread ordering**
    - **Validates: Requirements 19.1, 19.4**

  - [x] 12.6 Implement Status changes and reattach on PATCH
    - `PATCH /api/projects/:pid/feedback/:fid` with pure `applyStatusChange`, `minRoleForPatch` and `applyReattach`; conditional update on the expected current Status; Anchor validated with the Anchor_Parser
    - _Requirements: 20.1, 20.2, 20.3, 20.4, 20.5, 20.7, 20.8, 28.5, 28.8_

  - [x] 12.7 Write property test for the resolved timestamp invariant
    - **Property 35: resolvedAt is set exactly when Resolved**
    - **Validates: Requirements 20.1, 20.2, 20.3, 20.4, 20.8**

  - [x] 12.8 Write property test for PATCH minimum Role
    - **Property 36: PATCH minimum Role depends on the Status field**
    - **Validates: Requirements 20.5, 28.5**

  - [x] 12.9 Write property test for reattach
    - **Property 37: Reattach changes only the Anchor**
    - **Validates: Requirements 28.5**

  - [x] 12.10 Implement Invites
    - `services/invites.ts` and routes: create (32 random bytes, SHA-256 hash, 7-day expiry, Invite_Link returned once), list pending, revoke by delete, `GET /api/invites/:token`, `POST /api/invites/:token/accept` (row lock, pure `classifyInvite` and `decideInviteAccept`, 410 generic body, 403 email mismatch, upsert keeping existing Role); `/invite/[token]` page with sign-in redirect and accept control
    - _Requirements: 3.10, 22.1, 22.3, 22.4, 22.5, 22.6, 22.7, 22.8, 22.9, 22.10, 22.11_

  - [x] 12.11 Write property test for Invite token storage
    - **Property 40: Invite token storage**
    - **Validates: Requirements 3.10, 22.1**

  - [x] 12.12 Write property test for Invite acceptance
    - **Property 41: Invite acceptance decision**
    - **Validates: Requirements 22.3, 22.5, 22.6, 22.9**

  - [x] 12.13 Implement Membership management
    - `services/memberships.ts` and routes: list, change Role, remove; Project row `FOR UPDATE` lock and pure `wouldLeaveNoOwner` (409); foreign Membership IDs give the Not_Found_Response; Feedback and Replies kept on removal
    - _Requirements: 23.1, 23.2, 23.3, 23.4, 23.5, 23.6, 23.7, 23.8_

  - [x] 12.14 Write property test for last-Owner protection
    - **Property 42: A Project always keeps an Owner**
    - **Validates: Requirements 23.4**

  - [x] 12.15 Write database integration tests for collaboration
    - Cross-project ID mixing for Feedback, Replies, Invites, Memberships and `pageId`; Reply ordering in SQL; Invite accept for an existing member; revoked Invite invalid; two concurrent "demote last Owner" requests never leave zero Owners
    - _Requirements: 6.7, 6.8, 19.4, 21.5, 22.7, 22.8, 23.4, 23.7_

- [x] 13. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 14. Build the Dashboard, Review_Workspace, Bridge, fallback, reattach and UI polish
  - [x] 14.1 Implement design tokens and the logo
    - `packages/shared/src/design-tokens.ts` and `tokensToCssVariables()`; Tailwind and shadcn/ui theme mapped to the CSS variables; replace the provisional annotation stylesheet with token-based styles; original `pinpoint-logo.svg` used as `apps/web/app/icon.svg` and inlined in the launcher
    - _Requirements: 30.1, 30.2, 30.3, 30.4, 30.5, 30.7_

  - [x] 14.2 Write unit tests for design tokens
    - WCAG contrast ratios for every defined text and control pair, at most 6 font sizes in 12 to 30 px, distinct Status and Category badge colors
    - _Requirements: 29.6, 30.1, 30.6_

  - [x] 14.3 Implement shared Dashboard UI-state components
    - Loading indicator with accessible name, empty state (item type plus one Role-permitted action), error with retry, filtered-empty state with clear-filters control, live-region announcer, `StatusBadge`, `CategoryBadge`, a `useRequest` hook with a 15-second timeout
    - _Requirements: 29.1, 29.2, 29.3, 29.8, 29.10, 30.6_

  - [x] 14.4 Implement the project list, new project and overview pages
    - `/projects` with pure list builder, `filterProjects` search and archived filter; `/projects/new` form keeping values on error; `/projects/[projectId]` with `countByStatus`; dynamic rendering; layout `requireMember` with `notFound()`
    - _Requirements: 5.3, 5.8, 5.10, 24.1, 24.2, 24.3, 24.6, 24.7, 24.8_

  - [x] 14.5 Write property test for project list and search
    - **Property 43: Project list and search**
    - **Validates: Requirements 5.8, 24.1, 24.2**

  - [x] 14.6 Implement the feedback page and thread view
    - `/projects/[projectId]/feedback` with pure `groupByPage`, `filtersToQuery` and `queryToFilters` with `router.replace`; thread view (plain-text bodies, Status control or read-only text by `can()`, optimistic Status with rollback, Reply composer keeping text on failure, 30-second polling while visible); Review_Workspace link with the Page Canonical_URL and selected thread
    - _Requirements: 6.14, 19.1, 19.5, 19.6, 19.7, 19.8, 20.6, 20.9, 21.3, 21.6, 21.7, 24.4, 24.5_

  - [x] 14.7 Write property test for filter query round trip
    - **Property 39: Filter state and query string round trip**
    - **Validates: Requirements 21.3, 21.7**

  - [x] 14.8 Write property test for counts and grouping
    - **Property 44: Counts and grouping are consistent**
    - **Validates: Requirements 24.3, 24.4, 25.1**

  - [x] 14.9 Implement the Project settings page
    - Settings form with Allowed_Origins editor and per-entry validation, Widget_Snippet from `APP_URL`, Membership list with Role change and removal, Invite form with Invite_Link copy button and confirmation, pending Invite list without tokens, archive control; Owner-only controls through `can()`
    - _Requirements: 5.4, 5.5, 5.6, 5.9, 6.14, 22.2, 22.9, 23.1_

  - [x] 14.10 Write unit tests for Dashboard components
    - Snippet text, Role-based controls, Reviewer read-only Status, Status rollback, Reply success and failure, polling only while visible, loading, empty, filtered-empty and error-with-retry states, live-region announcements, Invite_Link copy
    - _Requirements: 5.9, 6.14, 19.5, 19.6, 19.7, 20.6, 20.9, 21.6, 22.2, 29.1, 29.2, 29.3, 29.8, 29.10_

  - [x] 14.11 Implement the Bridge endpoints
    - Shared receive filter (origin, source window, schema, protocol version, development-only warning) used by the widget Bridge PanelHost and the workspace Bridge controller; widget sends `handshake.request` to the app origin when framed, waits 3 seconds for `handshake.ack`, then uses the Bridge PanelHost or falls back; workspace records the iframe origin only if `isOriginAllowed` accepts it and never posts with `*`; `token.request` and `token.update` handling
    - _Requirements: 26.2, 26.3, 26.4, 26.5, 26.6, 26.7, 26.8, 26.9, 26.10, 26.11, 27.3_

  - [x] 14.12 Write property test for message filtering
    - **Property 15: Cross-window messages are accepted only from the expected sender**
    - **Validates: Requirements 8.10, 26.5, 26.6, 26.7**

  - [x] 14.13 Implement the Review_Workspace page
    - `/projects/[projectId]/review` Client Component: toolbar (Project name, current Canonical_URL, Review_Mode toggle, Open count), iframe from Base_URL or the selected Feedback's Page, sidebar entries with Pin number, title, Category, Status and "Unlocated" badge, Pin-to-thread and thread-to-element selection, navigation updates, viewport presets 1280/768/375, Review_Token fetch before `handshake.ack`, 10-second embed fallback with open-in-new-tab button, late-handshake recovery
    - _Requirements: 24.5, 25.1, 25.2, 25.3, 25.4, 25.5, 25.6, 25.7, 25.8, 25.9, 27.1, 27.2, 27.7_

  - [x] 14.14 Write unit tests for the Bridge and workspace
    - `postMessage` spies show no `*` target, handshake sequence and token hand-off, fallback to the In_Page_Panel without ack, disallowed iframe origin refused, fallback timer, late handshake removes the fallback
    - _Requirements: 26.2, 26.3, 26.4, 26.8, 26.9, 26.10, 26.11, 27.1, 27.2, 27.7_

  - [x] 14.15 Implement the In_Page_Panel
    - `packages/annotation/src/in-page-panel.ts` inside the UiRoot: Feedback list with "Unlocated" badges, thread view, Reply composer, Status and Category filters, Status control by `can(role, "feedback.status")`, loading, empty and error states, 30-second polling while visible; wired as the widget's in-page PanelHost
    - _Requirements: 19.1, 19.7, 19.8, 27.3, 27.4, 27.5, 27.6, 28.1, 28.2, 29.1, 29.2, 29.3, 29.8_

  - [x] 14.16 Implement unlocated display and the reattach flow
    - Reattach mode in the ReviewModeController with an indicator showing the Feedback title, next selection sends only the Anchor through `api.reattach` with a 10-second timeout, Escape exits without a request, success re-renders the Pin with its existing number, failure keeps the badge and stays in reattach mode; reattach controls in the workspace sidebar (`reattach.start`) and the In_Page_Panel; `feedback.state` messages for sidebar badges; unlocated thread selection leaves scroll and Pins unchanged
    - _Requirements: 25.9, 28.1, 28.3, 28.4, 28.6, 28.7, 28.9_

  - [x] 14.17 Write unit tests for reattach
    - Indicator shown, no Composer opened, Escape sends nothing, success removes the badge and renders the Pin, failure and timeout keep reattach mode
    - _Requirements: 28.3, 28.4, 28.6, 28.7, 28.9_

  - [x] 14.18 Complete keyboard and layout accessibility
    - Token-based 2 px focus ring with 3:1 contrast on all Dashboard, workspace and annotation controls, accessible names on icon-only controls, focus trap and focus return for dialogs, responsive layouts without horizontal scroll from 360 to 1920 px
    - _Requirements: 29.4, 29.5, 29.7, 29.9_

- [x] 15. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 16. Harden validation, rate limits and safe rendering
  - [x] 16.1 Implement write rate limiting
    - `rate-limit.ts` with pure `decideRateLimit` and `checkWriteRateLimit` (advisory lock, rolling 60-second window, insert hit, prune old hits) inside the write transaction; wired into `defineRoute` for `POST`/`PATCH` Feedback, `POST` Replies, `POST`/`DELETE` Invites and `POST` review-token; 429 with `Retry-After`
    - _Requirements: 31.4, 31.5_

  - [x] 16.2 Add a safe-text rendering guard to the web app
    - ESLint rule banning `dangerouslySetInnerHTML` in `apps/web`; a `Text` component for user strings; audit Project names, User names, Feedback titles and bodies, Reply bodies, `textExcerpt` and Invite emails
    - _Requirements: 19.8, 31.6_

  - [x] 16.3 Write property test for rolling-window rate limiting
    - **Property 46: Rolling-window rate limit**
    - **Validates: Requirements 31.4, 31.5**

  - [x] 16.4 Audit request validation and error responses
    - Confirm every route validates path, query and body with Shared_Package schemas before any database read; streamed-body byte count for the 413 cap; `toErrorResponse` with request ID header, generic 500, and server logs without request bodies
    - _Requirements: 31.1, 31.2, 31.3, 31.7, 31.8_

  - [x] 16.5 Write property test for safe rendering
    - **Property 47: User strings render as literal text**
    - **Validates: Requirements 19.8, 31.6**

  - [x] 16.6 Write property test for error response leakage
    - **Property 48: Error responses never leak internals**
    - **Validates: Requirements 31.7, 31.8**

  - [x] 16.7 Write database integration tests for abuse limits
    - 31 writes within 60 seconds: the 31st gets 429 and writes nothing; an injected fault returns 500 and leaves no rows
    - _Requirements: 31.4, 31.8_

- [x] 17. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 18. Build the acceptance suite and deployment
  - [x] 18.1 Set up Acceptance_Suite fixtures
    - Playwright fixtures for run-unique emails and names, API helpers for Users, Projects and Invites, Chromium-only project, base URLs from `E2E_APP_URL` and `E2E_DEMO_URL`
    - _Requirements: 34.14, 34.15_

  - [x] 18.2 Write acceptance tests for the core review flow
    - Register, sign out, sign in, create Project and see it listed; Review_Mode hover outline and click opens the Composer with no navigation or handler effect; submitted Feedback author, Project, Page and selector checked through the API; Pin inside the CTA after reload and within 100 ms after scroll and resize; Review_Mode off lets navigation and the CTA handler run
    - _Requirements: 34.1, 34.2, 34.3, 34.4, 34.5_

  - [x] 18.3 Write acceptance tests for collaboration and access control
    - Invited Member accepts, reads the thread and replies; Owner resolves and Status plus resolved timestamp persist after reload; non-member and mixed-ID requests get the Not_Found_Response; Reviewer gets 403 for Status change and Invite creation with data unchanged; CTA removal produces Unlocated_Feedback that stays readable, is reattached and keeps its Pin after reload
    - _Requirements: 34.6, 34.7, 34.8, 34.9, 34.10_

  - [x] 18.4 Write the production checks test
    - HTTPS for Dashboard, API and `widget.js`; ACAO equals the Demo_Site origin for Demo_Site requests and is absent for a foreign origin; Session cookie has `Secure` and `HttpOnly`
    - _Requirements: 34.13_

  - [x] 18.5 Write supplementary end-to-end tests
    - Review_Workspace handshake, sidebar, Pin-to-thread, thread-to-element, toggle, navigation, presets and unlocated selection; embed fallback with a `frame-ancestors 'none'` page; keyboard traversal, focus ring, axe scan, no horizontal scroll from 360 to 1920 px; Highlighter leaves host rectangles and scroll size unchanged; style isolation both ways
    - _Requirements: 10.9, 11.3, 16.8, 18.10, 25.1, 25.2, 25.3, 25.4, 25.5, 25.6, 25.8, 25.9, 27.1, 27.2, 29.4, 29.5, 29.7_

  - [x] 18.6 Configure Vercel deployment
    - `apps/web/vercel.json` (or project settings file) with build command `pnpm prisma migrate deploy && pnpm --filter web build`, security headers (`frame-ancestors 'none'`, `frame-src`, `nosniff`); Demo_Site Vercel config as a separate project; Neon branch env for previews; all domains supplied through environment configuration
    - _Requirements: 2.3, 2.6, 33.9, 33.10, 34.11, 34.12_

  - [x] 18.7 Write the README setup guide
    - Steps to create a Project, copy and install the Widget_Snippet, add the website origin to Allowed_Origins, and start a review in the Review_Workspace; local development and test commands
    - _Requirements: 34.16_

- [x] 19. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 20. Post-MVP fixes: Composer font, one Feedback field and back buttons
  - [x] 20.1 Set the token font family on each top-level shadow root element
    - Composer, notice and reattach indicator set `font-family: var(--pp-font-family-sans)` themselves, like the panel and Pins; `styles.test.ts` checks every top-level element
    - _Requirements: 16.8_
  - [x] 20.2 Combine the Composer title and description into one Feedback field
    - `splitFeedbackText` in `packages/shared/src/feedback-text.ts`; `LIMITS.feedbackBody.min` is 0; the Composer has one `textarea name="text"` labelled "Feedback" with a hint, validates 1 to 5,000 code points and sends the split title and body; Composer tests and the E2E specs fill the single field. Replaces the separate title and body fields of task 7.9
    - _Requirements: 16.1, 16.2, 16.3, 16.4, 16.6, 16.9, 16.10, 16.11, 17.1_
  - [x] 20.3 Write property test for splitting Feedback text
    - **Property 49: Splitting Feedback text keeps every character and fits the title limit**
    - **Validates: Requirements 16.11**
  - [x] 20.4 Add back buttons to the project pages
    - Shared `BackButton` (outline button, left arrow, `next/link`) on the Review_Workspace, Feedback list and Settings pages ("Back to project") and the Feedback thread page ("Back to Feedback")
    - _Requirements: 24.9_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP. The Acceptance_Suite tasks 18.2 to 18.4 are not optional, because Requirement 34 defines MVP completion by those tests passing.
- Each property test lives in its own file named `<module>.p<N>.test.ts` (for example `url.p12.test.ts`), so that property tasks in the same wave never write to the same file.
- Task 8.4 adds a development-only token script so the first slice works before Auth.js exists. Task 10.10 replaces that path with the real popup sign-in; the script must refuse to run when `NODE_ENV` is `production`.
- Task 6.1 uses a provisional stylesheet; task 14.1 replaces it with design-token styles.
- Database integration tests need a disposable PostgreSQL (Neon branch or local Docker) reachable through `DATABASE_URL` and `DIRECT_URL`.
- Items the design marks "verify before installing" (Auth.js v5 callbacks, Prisma 7 config and generator names, Next.js 16 `proxy.ts`, jose, fast-check, esbuild IIFE options) should be checked at the start of the task that installs them.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "2.1"] },
    { "id": 2, "tasks": ["1.3", "2.2", "2.3", "2.5", "2.11", "2.17"] },
    { "id": 3, "tasks": ["2.4", "2.6", "2.7", "2.8", "2.9", "2.10", "2.12", "2.13", "2.14", "2.18"] },
    { "id": 4, "tasks": ["2.15", "2.16", "4.1", "5.1", "6.1"] },
    { "id": 5, "tasks": ["4.2", "5.2", "6.2", "6.3", "6.4", "6.8"] },
    { "id": 6, "tasks": ["4.3", "4.4", "6.5", "6.9", "6.10", "6.11", "6.12"] },
    { "id": 7, "tasks": ["4.5", "6.6", "6.7", "6.13", "6.14", "6.15", "7.1"] },
    { "id": 8, "tasks": ["7.2", "7.3", "7.4", "7.5", "7.9"] },
    { "id": 9, "tasks": ["7.6", "7.7", "7.10", "7.11"] },
    { "id": 10, "tasks": ["7.8", "8.1", "8.4"] },
    { "id": 11, "tasks": ["8.2", "8.3", "8.5", "8.6"] },
    { "id": 12, "tasks": ["8.7", "8.8"] },
    { "id": 13, "tasks": ["8.9", "10.1"] },
    { "id": 14, "tasks": ["10.2", "10.4", "10.5"] },
    { "id": 15, "tasks": ["10.3", "10.6", "10.7"] },
    { "id": 16, "tasks": ["10.8", "10.9", "10.10"] },
    { "id": 17, "tasks": ["10.11", "10.12", "12.1", "12.4"] },
    { "id": 18, "tasks": ["12.2", "12.3", "12.5", "12.6", "12.10", "12.13"] },
    { "id": 19, "tasks": ["12.7", "12.8", "12.9", "12.11", "12.12", "12.14"] },
    { "id": 20, "tasks": ["12.15", "14.1"] },
    { "id": 21, "tasks": ["14.2", "14.3", "14.11"] },
    { "id": 22, "tasks": ["14.4", "14.6", "14.9", "14.12", "14.15"] },
    { "id": 23, "tasks": ["14.5", "14.7", "14.8", "14.10", "14.13"] },
    { "id": 24, "tasks": ["14.14", "14.16"] },
    { "id": 25, "tasks": ["14.17", "14.18"] },
    { "id": 26, "tasks": ["16.1", "16.2"] },
    { "id": 27, "tasks": ["16.3", "16.4"] },
    { "id": 28, "tasks": ["16.5", "16.6", "16.7"] },
    { "id": 29, "tasks": ["18.1", "18.6"] },
    { "id": 30, "tasks": ["18.2", "18.3", "18.4", "18.7"] },
    { "id": 31, "tasks": ["18.5"] },
    { "id": 32, "tasks": ["20.1", "20.2", "20.4"] },
    { "id": 33, "tasks": ["20.3"] }
  ]
}
```
