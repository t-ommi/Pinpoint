# Design Document: Pinpoint widget MVP

## Overview

Pinpoint lets a signed-in reviewer click an element on a website, write feedback, and save it with an Anchor to that element. Teammates see numbered Pins, reply in threads and change Status. This design covers Requirements 1 to 34: the pnpm Monorepo, the Demo_Site, the Annotation_Package, the `widget.js` integration, the Pinpoint_App (Dashboard, Review_Workspace and API), and the Acceptance_Suite with deployment.

The design is built around three shared contracts that the future browser extension will reuse unchanged:

1. **One Anchor format** (Anchor v1 Zod schema, Anchor_Printer, Anchor_Parser) in `packages/shared`.
2. **One URL_Normalizer** in `packages/shared`.
3. **Four Host_Interfaces** (`AuthProvider`, `ApiClient`, `Storage`, `PanelHost`) through which `packages/annotation` reaches the outside world.

Everything that touches the network, storage or a specific integration lives outside `packages/annotation`.

### Key design decisions

| Decision | Choice | Rationale |
| --- | --- | --- |
| Annotation UI technology | Plain TypeScript DOM code inside a Shadow DOM, with a tiny `el()` helper that only ever sets `textContent` | Keeps `widget.js` well under the 150 KB gzip budget (Req 10.6), has no framework coupling for the extension, and makes safe text rendering the only available path (Req 31.6). `innerHTML` is banned by lint in the package. |
| Dashboard sessions | Auth.js Credentials provider with the `jwt` session strategy, plus a server-side session row keyed by a `sid` claim | Auth.js Credentials does not create database sessions and needs `strategy: "jwt"` ([dev.to summary](https://dev.to/hirodeath/nextauth-v5-sessions-jwt-or-database-untangling-the-adapter-driven-switch-with-a-production-config-43kl)). A pure JWT cannot be revoked at sign-out, which Req 4.6 and 4.12 need. Storing a row per sign-in and checking it on every authenticated request gives revocation. |
| Widget credential | Review_Token: compact JWS (HS256) signed with a key derived from the auth secret, 60-minute expiry, sent as `Authorization: Bearer` | Works cross-site without third-party cookies (Req 8, 9.8). Stateless verification, with Membership re-checked per request (Req 8.5). |
| CORS | Per-request lookup of the Project `allowedOrigins` inside the route handler wrapper, never in `proxy.ts` | Needs a database read. Exact `Origin` echo, `Vary: Origin`, no credentials header (Req 9). |
| Route protection | `proxy.ts` does only an optimistic cookie-presence redirect; Server Components and route handlers do the authoritative check | Next.js 16 renamed `middleware.ts` to `proxy.ts` and recommends it only for light request checks ([Next.js docs](https://nextjs.org/docs/messages/middleware-to-proxy)). |
| Database connections | App runtime uses `DATABASE_URL` (Neon pooled). Prisma CLI uses `DIRECT_URL` through the Prisma config file | Prisma 7 docs describe pointing the Prisma config at the direct URL so Migrate bypasses the pooler, while app traffic uses the pooled URL ([Prisma docs](https://www.prisma.io/docs/orm/v7/core-concepts/supported-databases/postgresql), [Neon guide](https://neon.com/docs/guides/prisma-migrations)). |
| Rate limiting | PostgreSQL table with a per-user advisory lock | No Redis in the stack. Vercel functions are stateless, so in-memory counters would not hold a rolling window (Req 31.4). |
| Token hand-off inside the Review_Workspace | The workspace (same origin as the API, has a Session) requests a Review_Token and sends it in the Bridge handshake acknowledgement | Avoids a popup inside an iframe. The token is only posted to the iframe origin after it is checked against Allowed_Origins (Req 26.2, 26.3). |
| Cursor pagination | Opaque cursor, base64url JSON `{pid, createdAt, id}` plus an HMAC | Lets the API detect cursors not issued for that Project (Req 17.8). |

### Research notes and items to verify before installing

Content was rephrased for compliance with licensing restrictions.

- **Auth.js v5 (next-auth v5)**: Credentials needs `session.strategy = "jwt"`. The unified `auth()` helper works in Server Components and route handlers. Verify the exact v5 callback signatures (`jwt`, `session`, `events.signOut`) and the Prisma adapter model shape for the installed version before implementation. The adapter tables (`Account`, `Session`, `VerificationToken`) are kept for Req 3.1. The `Session` table is reused for the `sid` revocation row.
- **Prisma 7**: Uses a `prisma.config.ts` file and a driver adapter for runtime connections; Node.js 22.12 or later is required according to the [Neon Prisma guide](https://neon.com/docs/guides/prisma). Verify whether `directUrl` in `schema.prisma` is still supported or whether the config file is the only place for the CLI URL. If the project pins Prisma 6, use `url` plus `directUrl` in the datasource block instead.
- **Next.js 16**: `proxy.ts` replaces `middleware.ts`, and the exported function is `proxy`. Verify whether Proxy runs on the Node.js runtime for the installed version. The design does not depend on it, because Proxy does no database work.
- **DOM test environment**: jsdom does not implement `innerText`, because it requires layout ([jsdom issue #1245](https://github.com/jsdom/jsdom/issues/1245)). The Annotation_Package reads visible text through one `readVisibleText()` function that uses `innerText` when the element supports it and falls back to `textContent`. Unit and property tests run under jsdom with the fallback. Layout-dependent behavior (bounding rectangles, Pin positions, hover) is covered by Playwright in Chromium.
- **jose** (JWS signing for Review_Tokens) and **fast-check** (property tests) need current-version checks. Use `jose`'s `SignJWT` and `jwtVerify` with the algorithm list pinned to `HS256`.
- **Widget bundler**: esbuild (or Vite library mode) producing one IIFE file. Verify the chosen tool's current IIFE and CSS-as-string options.

### Requirement gaps found during design

These are design interpretations. They should be confirmed or folded back into requirements.md.

1. **Null `textExcerpt` for empty non-form elements (resolved).** Req 13.4 sets `textExcerpt` to null for an element with no visible text (for example an empty `div` or an icon button). An earlier wording of Req 15.2 let a null `textExcerpt` match only form or `contenteditable` elements, so such an element could never resolve, which broke the round-trip property in 15.7. Req 15.2 and 15.4 now compare the stored `textExcerpt` with the excerpt computed for the candidate by the Req 13.4 and 13.5 rules, where a null stored value matches a candidate whose computed excerpt is null. The design implements this with the same `computeTextExcerpt` function the Anchor_Generator uses. No further requirements change is needed.
2. **Pagination for `GET /feedback?pageUrl=`.** Req 17.3 does not state paging. Pin numbering (Req 18.2) needs every Feedback on the Page, so this mode returns the full list for the Page, ordered by creation time ascending, capped at 500 items (assumed).
3. **Userinfo in page URLs.** Req 7 does not mention `user:pass@`. The URL_Normalizer drops userinfo so credentials are never stored in a Canonical_URL (assumed).
4. **Order of non-auth checks.** Req 6.13 orders 401, 404 and 403. The design places other checks around them as shown in [Request pipeline](#request-pipeline): 413 and the CORS origin 403 first, then 401, then Zod 400, then 404, then role 403, then archived 409, then rate limit 429.

## Architecture

### System context

```mermaid
flowchart LR
    subgraph Browser
        subgraph Reviewed site [Reviewed website - pinpoint-demo.vercel.app]
            W[widget.js<br/>apps/widget]
            AN[packages/annotation<br/>Shadow DOM UI]
            W --> AN
        end
        subgraph App [Pinpoint_App - pinpoint.t-cheung.com]
            D[Dashboard pages]
            RW[Review_Workspace]
            POP[Sign-in popup<br/>/widget-auth]
        end
        RW -- iframe + Bridge postMessage --> W
        POP -- postMessage token --> W
    end
    W -- "HTTPS + Bearer Review_Token<br/>CORS allow-list" --> API
    D -- "same-origin + Session cookie" --> API
    RW -- "same-origin + Session cookie" --> API
    API[Route handlers /api] --> SVC[Service layer + Permission_Guard]
    D --> SVC
    SVC --> PR[Prisma client<br/>DATABASE_URL pooled]
    PR --> DB[(Neon PostgreSQL)]
    MIG[prisma migrate deploy<br/>DIRECT_URL] --> DB
```

### Monorepo layout

```text
Pinpoint/
  apps/
    web/                 Next.js App Router: Dashboard, Review_Workspace, API, serves /widget.js
      app/(auth)/login, register
      app/(dashboard)/projects/..., account
      app/widget-auth/   Sign-in popup that hands a Review_Token to the opener
      app/invite/[token]/
      app/api/...        Route handlers
      src/server/        env, db, auth, guard, services, http helpers, rate limit
      proxy.ts           Optimistic redirect for Dashboard routes
      instrumentation.ts Env validation at server start
    demo/                Static multi-page Demo_Site (Vite or Next static export)
    widget/              Entry that wires Host_Interfaces and builds widget.js (IIFE)
  packages/
    shared/              Zod schemas, enums, permission matrix, Anchor print/parse,
                         URL_Normalizer, origin helpers, Bridge schemas, design tokens
    annotation/          Review_Mode, Highlighter, Click_Interceptor, Anchor_Generator,
                         Anchor_Resolver, Pin_Renderer, Composer, In_Page_Panel
  prisma/
    schema.prisma, migrations/, seed.ts
  prisma.config.ts       CLI datasource = DIRECT_URL
  e2e/                   Playwright Acceptance_Suite
  pnpm-workspace.yaml, tsconfig.base.json, eslint.config.mjs, .prettierrc, .env.example
```

Dependency direction is one-way: `apps/*` may import `packages/*`; `packages/annotation` may import only `packages/shared`; `packages/shared` imports only `zod`. ESLint `no-restricted-imports` enforces this (Req 32.1, 32.3).

Root scripts (Req 1.4 to 1.7) use `pnpm -r --if-present run <task>` for `lint`, `typecheck` and `test`. pnpm prefixes output with the workspace name and exits non-zero if any workspace fails. `format:check` runs `prettier --check .` at the root. `test:e2e` runs Playwright.

### Request pipeline

Every API route handler is wrapped by `defineRoute()`, which runs the steps below in order and stops at the first failure.

```mermaid
flowchart TD
    A[Request] --> B{Body > 64 KB?}
    B -- yes --> R413[413]
    B -- no --> C{Widget route and Origin header present?}
    C -- yes --> C1{Origin allowed for project?}
    C1 -- no --> R403o[403, no CORS headers]
    C1 -- yes --> E
    C -- no --> E{Authenticated?<br/>Bearer token, or Session when same-origin}
    E -- no --> R401[401]
    E -- yes --> F{Zod: path, query, body}
    F -- invalid --> R400[400 + field names]
    F -- ok --> G{Permission_Guard:<br/>member of project?}
    G -- no --> R404[Not_Found_Response]
    G -- yes --> H{Referenced resource in project?}
    H -- no --> R404
    H -- yes --> I{Role >= minRole?}
    I -- no --> R403[403]
    I -- yes --> J{Write on archived project?}
    J -- yes --> R409[409]
    J -- no --> K{Write and rate limit exceeded?}
    K -- yes --> R429[429 + Retry-After]
    K -- no --> L[Handler in transaction]
    L --> M[Response + CORS headers when allowed]
```

Preflight `OPTIONS` requests on Widget routes skip authentication and return 204 with or without CORS headers (Req 9.6, 9.7).

The CORS origin check reads only `Project.allowedOrigins` and `Project.baseUrl` by Project ID. It returns no Project data to the caller. This is the one read that happens before the Permission_Guard, and it is limited to that purpose (Req 6.4 is otherwise respected).

### Widget runtime flow

```mermaid
sequenceDiagram
    participant Host as Host page
    participant W as widget.js
    participant A as Annotation_Package
    participant P as Sign-in popup
    participant API
    Host->>W: script tag loads (data-project-id)
    W->>W: derive API origin from script src
    W->>W: framed by Pinpoint_App? try Bridge handshake
    W->>A: init(projectId, hosts)
    A->>Host: attach Pinpoint_UI_Root (Shadow DOM), launcher
    alt no Review_Token
        A->>W: AuthProvider.signIn()
        W->>P: window.open(/widget-auth?projectId&origin)
        P->>API: POST /review-token (Session)
        P-->>W: postMessage({type:"pinpoint.token"}, hostOrigin)
        W->>W: Storage.set("pinpoint:token:<pid>")
    end
    A->>API: ApiClient.listFeedback(pageUrl)
    API-->>A: Feedback[]
    A->>A: resolve Anchors, render Pins
    Host->>A: click in Review_Mode
    A->>A: intercept, generate Anchor, open Composer
    A->>API: ApiClient.createFeedback(...)
    API-->>A: 201 Feedback
    A->>A: render Pin
```

## Components and Interfaces

### packages/shared

| Module | Exports | Requirements |
| --- | --- | --- |
| `enums.ts` | `ROLES = ["Owner","Member","Reviewer"]`, `STATUSES = ["Open","In progress","Resolved"]`, `CATEGORIES = ["Bug","Design","Suggestion","Accessibility","Content","Other"]`, matching Zod enums and types | 3.9, 32.4 |
| `permissions.ts` | `PERMISSIONS` matrix, `roleRank`, `roleMeets(role, min)`, `can(role, op)` | 6.1 to 6.3, 6.11, 6.12 |
| `url.ts` | `normalizePageUrl(raw): Result<CanonicalUrl, InvalidPageUrl>`, `normalizeOrigin(raw): Result<Origin, InvalidOrigin>`, `originOf(url)`, `isOriginAllowed(origin, baseUrl, allowedOrigins)` | 5.2, 5.4, 7, 9.2 |
| `anchor.ts` | `AnchorV1Schema`, `type Anchor`, `printAnchor(a): string`, `parseAnchor(text): Result<Anchor, AnchorError>`, `parseAnchorValue(unknown)` | 13.8, 14 |
| `api-schemas.ts` | Zod schemas for every request body, path and query, and response DTOs | 17, 19, 20, 21, 22, 23, 31.1 |
| `bridge.ts` | `BRIDGE_PROTOCOL_VERSION = 1`, `BridgeMessageSchema` (discriminated union), `parseBridgeMessage` | 26.1, 26.6, 26.7 |
| `email.ts` | `normalizeEmail(s) = s.trim().toLowerCase()`, `EmailSchema` | 4.1, 4.8, 22.1 |
| `text.ts` | `collapseWhitespace`, `trimmedLength` | 13.4, 16.2, 19.2 |
| `feedback-text.ts` | `splitFeedbackText(text): { title, body }`, `ELLIPSIS` | 16.4, 16.11 |
| `design-tokens.ts` | Token object and `tokensToCssVariables()` | 30.1, 30.7 |
| `result.ts` | `Result<T, E>` type | all parsers |

#### Permission matrix

```ts
export const PERMISSIONS = {
  "feedback.view": "Reviewer",
  "feedback.create": "Reviewer",
  "feedback.reattach": "Reviewer",   // Req 28.5
  "reply.view": "Reviewer",
  "reply.create": "Reviewer",
  "reviewToken.create": "Reviewer",  // Req 8.1
  "feedback.status": "Member",
  "invite.create": "Owner",
  "invite.revoke": "Owner",
  "invite.list": "Owner",
  "membership.list": "Owner",        // Req 23.1 (settings page is Owner-only)
  "membership.changeRole": "Owner",
  "membership.remove": "Owner",
  "project.settings": "Owner",
  "project.archive": "Owner",
} as const satisfies Record<string, Role>;

const RANK = { Owner: 3, Member: 2, Reviewer: 1 } as const;
export const roleMeets = (role: Role, min: Role) => RANK[role] >= RANK[min];
```

The Dashboard, the Review_Workspace sidebar and the In_Page_Panel call `can(role, op)` to decide which controls to render (Req 6.14, 20.6, 27.5).

#### URL_Normalizer algorithm

`normalizePageUrl(raw: string)`:

1. Reject if `raw.length === 0` or `raw.length > 2048` (`InvalidPageUrl`, reason `empty` or `too_long`).
2. Parse with WHATWG `new URL(raw)` and no base. Parsing failure or relative input gives `InvalidPageUrl` (`unparseable`).
3. Reject if `protocol` is not `http:` or `https:` (`unsupported_scheme`).
4. The WHATWG parser already lowercases scheme and host and drops the default port. The normalizer still lowercases the host explicitly so behavior does not depend on parser details.
5. Drop userinfo (assumed, see gaps).
6. Path: take `url.pathname` as produced by the parser (case and trailing slash preserved; empty becomes `/`).
7. Query: take the raw `url.search` without the leading `?`, split on `&`, drop empty segments. For each segment, split at the first `=`, and decode the name with `decodeURIComponent` (on decode failure, compare the raw name). Drop the segment if the decoded name starts with `utm_` or equals `fbclid` or `gclid` (case-sensitive). Stable-sort the remaining segments by decoded name in code-unit order. Join the **raw** segments with `&`. Keeping raw segments avoids re-encoding differences (`%20` versus `+`) and keeps the function idempotent.
8. Output `${protocol}//${host}${pathname}${query ? "?" + query : ""}`. The fragment is never included.

`normalizeOrigin(raw)` accepts only `scheme://host[:port]` with an optional single trailing `/`. It rejects any path, query, fragment, userinfo, `*` or non-http(s) scheme, and returns `scheme://host[:port]` with lowercase scheme and host and no default port (Req 5.2, 5.4, 5.5). `isOriginAllowed(origin, baseUrl, allowedOrigins)` normalizes both sides and compares strings (Req 7.9, 9.2).

#### Anchor format, printer and parser

```ts
const StableAttributes = z.object({
  "data-review-id": z.string().min(1).max(256).optional(),
  "data-testid": z.string().min(1).max(256).optional(),
  id: z.string().min(1).max(256).optional(),
}).strict();

export const AnchorV1Schema = z.object({
  version: z.literal(1),
  tagName: z.string().min(1).max(64),
  selector: z.string().min(1).max(1024),
  stableAttributes: StableAttributes,
  ariaLabel: z.string().max(256).nullable(),
  textExcerpt: z.string().max(120).nullable(),
  relativeX: z.number().min(0).max(1),
  relativeY: z.number().min(0).max(1),
  viewportWidth: z.number().int().min(1).max(100_000),
  viewportHeight: z.number().int().min(1).max(100_000),
}).strict();
```

- `parseAnchor(text)`: reject if UTF-8 byte length (`new TextEncoder().encode(text).length`) exceeds 4096; then `JSON.parse` (failure gives reason `invalid_json`); then check `version` first so a wrong version reports `unsupported_version`; then `safeParse` with `.strict()` (unknown keys give `unknown_field`). Errors carry the first failing path.
- `printAnchor(a)`: build a new object with keys in the fixed order `version, tagName, selector, stableAttributes{data-review-id, data-testid, id}, ariaLabel, textExcerpt, relativeX, relativeY, viewportWidth, viewportHeight`, leaving out absent optional `stableAttributes` keys, then `JSON.stringify` without spacing.
- `-0` is printed by `JSON.stringify` as `0`. The schema accepts both, and the round-trip property compares with `Object.is` after parsing, so generators exclude `-0` or the printer normalizes it to `0`. The design normalizes `-0` to `0` in `printAnchor`.

#### Bridge protocol

Envelope: `{ ns: "pinpoint", v: 1, type: string, payload: object }`. `BridgeMessageSchema` is a `z.discriminatedUnion("type", ...)`, each member with `.strict()` payloads.

| Direction | `type` | Payload | Purpose |
| --- | --- | --- | --- |
| Widget to workspace | `handshake.request` | `{ pageUrl }` | Start handshake (Req 26.8) |
| Workspace to widget | `handshake.ack` | `{ reviewToken, expiresAt }` | Complete handshake, hand over token (Req 26.9) |
| Widget to workspace | `page.changed` | `{ canonicalUrl }` | Navigation inside iframe (Req 25.8) |
| Widget to workspace | `feedback.state` | `{ items: { id, pinNumber, located }[] }` | Located and unlocated state for sidebar badges (Req 28.1) |
| Widget to workspace | `pin.activated` | `{ feedbackId }` | Select thread (Req 25.3) |
| Widget to workspace | `reviewMode.changed` | `{ on, reattachFeedbackId? }` | Keep toolbar toggle in sync (Req 25.5) |
| Widget to workspace | `feedback.created` / `feedback.reattached` | `{ feedbackId }` | Workspace refetches |
| Widget to workspace | `token.request` | `{}` | Widget's token expired or got 401 |
| Workspace to widget | `reviewMode.set` | `{ on }` | Toggle (Req 25.5) |
| Workspace to widget | `thread.select` | `{ feedbackId }` | Scroll, outline, activate Pin (Req 25.4, 25.9) |
| Workspace to widget | `reattach.start` | `{ feedbackId }` | Reattach mode (Req 28.3) |
| Workspace to widget | `feedback.refresh` | `{}` | After Status change or Reply |
| Workspace to widget | `token.update` | `{ reviewToken, expiresAt }` | Answer to `token.request` |

Receive rules (both sides, in order, Req 26.5 to 26.7):

1. `event.origin` must equal the expected origin and `event.source` must equal the expected window. Otherwise discard silently.
2. `parseBridgeMessage(event.data)`. A schema failure is discarded; in development builds a console warning names `type` if it is a string.
3. If `v !== BRIDGE_PROTOCOL_VERSION`, discard. The workspace keeps the handshake as not completed.

Expected origins: the widget expects `appOrigin` (from its script `src`) and `window.parent`. The workspace expects the iframe's `contentWindow`, and an origin that `isOriginAllowed()` accepts for the Project. The workspace records that origin on the first valid `handshake.request` and uses it as the `postMessage` target for every later message. It never uses `*` (Req 26.2 to 26.4).

### packages/annotation

#### Public API

```ts
export interface AuthProvider {
  getToken(): Promise<string | null>;
  signIn(): Promise<SignInResult>;       // "ok" | "popup_blocked" | "cancelled" | "origin_not_allowed"
  clearToken(): Promise<void>;
  onChange(cb: (signedIn: boolean) => void): Unsubscribe;
}
export interface ApiClient {
  listPageFeedback(pageUrl: string): Promise<ApiResult<FeedbackDTO[]>>;
  createFeedback(input: CreateFeedbackInput): Promise<ApiResult<FeedbackDTO>>;
  reattach(feedbackId: string, anchor: Anchor): Promise<ApiResult<FeedbackDTO>>;
  getThread(feedbackId: string): Promise<ApiResult<ThreadDTO>>;
  createReply(feedbackId: string, body: string): Promise<ApiResult<ReplyDTO>>;
  setStatus(feedbackId: string, status: Status): Promise<ApiResult<FeedbackDTO>>;
  getMyRole(): Promise<ApiResult<Role>>;
}
export interface Storage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}
export interface PanelHost {
  kind: "bridge" | "in-page";
  showFeedbackList(items: PanelFeedbackItem[]): void;
  openThread(feedbackId: string): void;
  onThreadSelected(cb: (feedbackId: string) => void): Unsubscribe;
  onReattachRequested(cb: (feedbackId: string) => void): Unsubscribe;
  onReviewModeRequested(cb: (on: boolean) => void): Unsubscribe;
  notifyReviewMode(on: boolean): void;
  notifyFeedbackChanged(ev: FeedbackChangeEvent): void;
}

export interface AnnotationHandle {
  enable(): void;     // idempotent
  disable(): void;    // idempotent
  destroy(): void;    // idempotent, later calls are no-ops
  setPageUrl(rawUrl: string): void;  // called by the integration on SPA navigation
}

export function initAnnotation(opts: {
  projectId: string;
  auth: AuthProvider; api: ApiClient; storage: Storage; panel: PanelHost;
  document?: Document;   // defaults to the global document, injectable for tests
}): AnnotationHandle;
```

`ApiResult<T>` is `{ ok: true; data: T } | { ok: false; kind: "unauthorized" | "forbidden" | "not_found" | "validation" | "conflict" | "rate_limited" | "server" | "network" | "timeout"; message: string; fields?: string[] }`.

`initAnnotation` validates its arguments first and throws `AnnotationInitError` listing every missing one, before touching the DOM (Req 32.6). The package receives its `Document` and uses `document.defaultView` only for DOM and HTML standard members (`getComputedStyle`, `requestAnimationFrame`, `innerWidth`, `innerHeight`, `scrollX`, `scrollY`, `ResizeObserver`, `MutationObserver`, `CSS.escape`).

#### Internal components

```mermaid
flowchart TD
    INIT[initAnnotation] --> ROOT[UiRoot<br/>Shadow DOM host + styles]
    INIT --> RM[ReviewModeController<br/>state: off / select / reattach]
    RM --> HL[Highlighter]
    RM --> CI[ClickInterceptor]
    CI --> AG[AnchorGenerator]
    AG --> CMP[Composer]
    AG --> RA[Reattach flow]
    INIT --> FS[FeedbackStore<br/>page feedback, pin numbers, located map]
    FS --> AR[AnchorResolver]
    AR --> PR[PinRenderer]
    FS --> RW[ResolveWatcher<br/>MutationObserver, 250 ms throttle]
    RW --> AR
    PR --> PL[PositionLoop<br/>scroll/resize/ResizeObserver, rAF]
    INIT --> PANEL[PanelHost adapter]
    IPP[InPagePanel] -.implements via widget.-> PANEL
```

**UiRoot.** A `<pinpoint-root>` custom element host appended to `document.documentElement`, with `attachShadow({ mode: "closed" })`. All styles go in one `<style>` in the shadow root, built from design tokens. `:host { all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483647 }`. Interactive children (launcher, Pins, Composer, panel) set `pointer-events: auto`. The overlay is fixed and outside document flow, so host layout and scroll size do not change (Req 11.3, 18.10). `isInsideUiRoot(node)` checks `node === host || host.contains(node)` and, for events, `event.composedPath().includes(host)`.

**ReviewModeController.** States `off`, `select` and `reattach(feedbackId)`. `enable()` from `off` registers one listener set with `{ capture: true }` on `document` for `pointermove`, `pointerdown`, `mousedown`, `pointerup`, `mouseup`, `click`, `focusin`, `keydown`, plus `pointerleave` on `documentElement` and `scroll` and `resize` on the window. The listener set is held in one `AbortController`; `disable()` calls `abort()`, so removal is complete and synchronous (Req 11.1, 12.4, 12.7). Calling `enable()` while not `off` does nothing.

**Highlighter.** One absolutely positioned `div` inside the fixed overlay with a 2 px outline from tokens. `trackElement(el)` stores the target and schedules one `requestAnimationFrame` that reads `getBoundingClientRect()` and writes `transform` and `width`/`height`. Pointer targets come from `event.target` after the UiRoot check. Because the overlay has `pointer-events: none`, the topmost host element is the event target. Hidden on `pointerleave` of the document (Req 11.2 to 11.8).

**ClickInterceptor.** In the capture listeners: if `isInsideUiRoot(event)`, return without touching the event (Req 12.6). Otherwise, for the five pointer and mouse events call `preventDefault()` and `stopPropagation()` (Req 12.3); `stopImmediatePropagation()` is also called so other document-level capture listeners added later by the host do not run. On primary-button `click`, call `onSelect(target, clientX, clientY)`. On `keydown` Enter where `document.activeElement` is the highlighted host element, prevent and stop, then call `onSelect(el, centerX, centerY)` (Req 12.2). Escape: if a Composer is open, close it; else disable Review_Mode (Req 11.6, 16.7, 28.6). The widget registers its listeners at script load, which is before most host scripts. Listeners on `document` in capture phase run before any target or bubble listener on host elements. Host capture listeners registered on `window` would still run first; this limitation is accepted and covered by the Demo_Site test (Req 34.2).

**AnchorGenerator** (`generateAnchor(el, clickX, clickY, view)`): pure apart from DOM reads.

1. `tagName = el.tagName.toLowerCase()`.
2. `stableAttributes`: add `data-review-id` and `data-testid` if present, non-empty and at most 200 characters. Add `id` if at most 200 characters, it does not match `/\d{4,}/` or `/^:/`, and `doc.querySelectorAll('#' + CSS.escape(id))` outside the UiRoot has length 1 (Req 13.2).
3. `selector = buildUniqueSelector(el)`:
   - Try candidates in order: `[data-review-id="…"]`, `[data-testid="…"]`, `#id`, each prefixed with the tag name, accepted if it matches exactly `el`.
   - Otherwise walk up from `el` to `body`, building steps `tag` plus `:nth-of-type(n)` when siblings share the tag. Stop early when an ancestor has a unique stable attribute or ID, which becomes the root of the path. After each added step, test the descending-combinator chain `a > b > c`; return the first chain whose `querySelectorAll` (excluding UiRoot) is exactly `[el]`.
   - All values pass through `CSS.escape`. If no chain is unique or the result exceeds 1,024 characters, return `SelectorError` (Req 13.3, 13.9).
4. `textExcerpt = computeTextExcerpt(el)`: null for `input`, `textarea`, `select` or `isContentEditable`; else `collapseWhitespace(readVisibleText(el)).trim().slice(0, 120)`, null if empty (Req 13.4, 13.5).
5. `ariaLabel`: `aria-label` attribute, collapsed and trimmed, first 120 characters, null if empty (Req 13.7).
6. `relativeX/Y = computeRelative(click, rect)`: `clamp01((x - left) / width)` rounded with `Math.round(v * 10000) / 10000`; 0.5 when the dimension is 0 (Req 13.6). This is a pure function.
7. `viewportWidth/Height = Math.round(innerWidth/innerHeight)`, clamped to at least 1.
8. Validate: `parseAnchor(printAnchor(anchor))` must succeed. If not, return an error (Req 13.8). A 4 KB overflow is impossible with the field caps (64 + 1,024 + 3 × 256 + 256 + 120 plus keys stays below 4,096 bytes for ASCII, but multi-byte attribute values could exceed it), so the check is real and kept.

**AnchorResolver** (`resolveAnchor(anchor, doc, isExcluded): Element | Unlocated`):

```text
candidates(sel) = querySelectorAll(sel) minus elements inside UiRoot
1. for key in [data-review-id, data-testid, id] where anchor.stableAttributes[key] exists:
     m = candidates(`[${key}="${CSS.escape(value)}"]`)
     if m.length == 1: return m[0]
2. try m = candidates(anchor.selector) catch SyntaxError: m = []
   if m.length == 1
      and m[0].tagName.toLowerCase() == anchor.tagName.toLowerCase()
      and computeTextExcerpt(m[0]) == anchor.textExcerpt: return m[0]
3. if anchor.ariaLabel != null or anchor.textExcerpt != null:
     pool = candidates(CSS.escape(anchor.tagName))
     m = pool.filter(e => (anchor.ariaLabel != null && accessibleLabel(e) == anchor.ariaLabel)
                       || (anchor.textExcerpt != null && computeTextExcerpt(e) == anchor.textExcerpt))
     if m.length == 1: return m[0]
4. return Unlocated
```

`accessibleLabel(e)` uses the same collapse, trim and 120-character rule as the generator for `aria-label`. The resolver never ranks or picks among several candidates (Req 15.1 to 15.6, 15.8). Using `computeTextExcerpt` in steps 2 and 3 follows Req 15.2 and 15.4, which compare the stored `textExcerpt` with the excerpt computed by the Req 13.4 and 13.5 rules, and makes generation and resolution consistent (Req 15.7).

**ResolveWatcher.** A `MutationObserver` on `document.documentElement` (`subtree`, `childList`, `attributes`, `characterData`) ignoring records whose target is inside the UiRoot. It throttles to one pass per 250 ms (leading and trailing). Each pass re-resolves every unlocated Feedback, and checks that every located element is still connected (`el.isConnected`). A disconnected element moves its Feedback to unlocated and removes the Pin (Req 15.9, 15.10, 18.4, 18.8).

**PinRenderer.** One `<button>` per located Feedback in the fixed overlay. Position = `rect.left + relativeX * rect.width`, `rect.top + relativeY * rect.height`, centered with `translate(-50%, -50%)`. `PositionLoop` re-measures in one `requestAnimationFrame` after `scroll` (capture, so nested scroll containers count), `resize`, `ResizeObserver` on each resolved element, and ResolveWatcher passes, which keeps updates well within 100 ms (Req 18.3). `aria-label = "Pin ${n}: ${title}, ${status}"`. Resolved Pins use a different token color plus a check-mark glyph (Req 18.7). Activation by click, Enter or Space calls `panel.openThread(id)` (Req 18.5).

`assignPinNumbers(feedback)`: sort by `(createdAt asc, id asc)` and number from 1. It is pure, and the numbering does not depend on located state (Req 18.2).

**Composer.** A `role="dialog"` form inside the UiRoot. Placement by `placeBeside(rect, size, viewport)`: try right, left, below, above of the element rectangle; clamp into the viewport with an 8 px margin. Pure function. It has one `<textarea name="text">` labelled "Feedback", with a hint "The first line becomes the title." The text must be 1 to 5,000 code points after trim, checked with one error message beside the field. The pure `splitFeedbackText(text)` from shared then produces `{ title, body }` (Req 16.11), and `ComposerInputSchema` (`title` 1 to 120 and `body` 0 to 5,000 after trim) validates the result as a safety check. Within 5,000 code points, the split always fits both limits. The API, database and DTOs keep separate `title` and `body`. It defaults Category to Other, focuses the Feedback field, traps focus, and returns focus to the selected element on close. Submissions go through `api.createFeedback` with `AbortSignal.timeout(15000)` implemented in the widget's `ApiClient` (Req 16). A new selection while open moves the Composer and swaps the Anchor (Req 16.10).

**Reattach flow.** `reattach.start(id)` sets the mode to `reattach(id)` and shows an indicator with the Feedback title. The next selection generates an Anchor and calls `api.reattach(id, anchor)` with a 10-second timeout. On success the mode turns off, the store marks the Feedback located with the new Anchor, and the Pin is rendered with its existing number. On failure the mode stays in reattach and an error is shown (Req 28.3 to 28.9).

**FeedbackStore.** Holds the current Canonical_URL, `FeedbackDTO[]`, Pin numbers and `located: Map<id, Element>`. `setPageUrl(raw)` computes the Canonical_URL. If it is unchanged, nothing happens (Req 7.12). If it changed, the store clears Pins and fetches the new list (Req 7.11). Stored Anchors pass through `parseAnchorValue`. An invalid stored Anchor makes that Feedback unlocated (Req 14.9).

**InPagePanel.** Vanilla DOM panel inside the UiRoot that implements the panel view for the widget: feedback list with "Unlocated" badges, thread view, Reply composer, Status and Category filters, Status control shown according to `can(role, "feedback.status")`, loading, empty and error states, and 30-second polling while `document.visibilityState === "visible"` (Req 19.7, 27.4 to 27.6). It lives in `packages/annotation` because it is integration-neutral DOM UI. It reaches data only through `ApiClient`.

### apps/widget

Responsibilities: read the script tag, derive the API origin, guard against a second instance, wire Host_Interfaces, detect SPA navigation, and choose `PanelHost`.

1. `const script = document.currentScript`. If it is missing, find `script[src$="/widget.js"][data-project-id]`.
2. `apiOrigin = new URL(script.src).origin` if the protocol is `http:` or `https:`. Otherwise log one error and stop (Req 2.4, 2.5).
3. `projectId = script.dataset.projectId?.trim()`. If empty, log one error naming `data-project-id` and stop (Req 10.2).
4. Instance guard: a non-enumerable `Symbol.for("pinpoint.widget")` property on `window`. If present, log one warning and stop (Req 10.5). This global lives in `apps/widget`, not in the Annotation_Package.
5. Hosts:
   - `Storage` uses `sessionStorage` (key `pinpoint:token:${projectId}`), with an in-memory fallback if `sessionStorage` throws (Req 8.6).
   - `ApiClient` uses `fetch(apiOrigin + path, { credentials: "omit", headers: { Authorization: "Bearer …" } })` and `AbortSignal.timeout`. A 401 clears the token, notifies `AuthProvider.onChange(false)` and (in bridge mode) sends `token.request` (Req 8.7, 10.3).
   - `AuthProvider.signIn()` calls `window.open(apiOrigin + "/widget-auth?projectId=…&origin=" + location.origin, "pinpoint-auth", "popup,width=480,height=640")`. A `null` result returns `popup_blocked` (Req 8.11). It listens for `message` with `event.origin === apiOrigin` and `event.source === popup`, validates `{ type: "pinpoint.token", projectId, reviewToken, expiresAt }` with Zod, and ignores anything else (Req 8.10).
   - `PanelHost`: if `window.parent !== window`, send `handshake.request` to `apiOrigin` and wait up to 3 seconds (assumed) for `handshake.ack`. On ack, use the Bridge PanelHost and store the token. Otherwise use the InPagePanel (Req 26.10, 26.11, 27.3).
6. SPA navigation: wrap `history.pushState` and `history.replaceState`, listen to `popstate` and `hashchange`, and also poll `location.href` every 500 ms. Any change calls `handle.setPageUrl(location.href)`. The store's equality check implements Req 7.11 and 7.12.
7. The whole init is in `try/catch`. On error it logs one error, calls `handle.destroy()` if a handle exists, and removes the host element (Req 10.10).

Build: esbuild IIFE, minified, target `es2020`, CSS inlined as a string. A post-build script gzips the output, fails if it is over 150 KB, and copies it to `apps/web/public/widget.js` (Req 10.6).

### apps/web

#### Server modules (`apps/web/src/server`)

| Module | Responsibility |
| --- | --- |
| `env.ts` | Zod schema for `APP_URL`, `DATABASE_URL`, `DIRECT_URL`, `AUTH_SECRET`. `loadEnv(process.env)` returns `Result`. On failure it logs `Missing or invalid environment variables: NAME, NAME` (names only) and calls `process.exit(1)`. Imported from `instrumentation.ts` `register()` and from `next.config.ts`, so both `next build` and `next start` fail early (Req 2.1, 2.7, 2.8). |
| `db.ts` | Prisma client singleton with the PostgreSQL driver adapter on `DATABASE_URL` (Req 2.2). |
| `auth.ts` | Auth.js config: Credentials provider, `session: { strategy: "jwt", maxAge: 30 days }`. The `authorize` callback normalizes the email, loads the user and verifies the password hash. The `jwt` callback on sign-in creates a `Session` row (`sessionToken = sid`, `expires = now + 30 days`) and puts `sid` in the token. `events.signOut` deletes the row. `getCurrentUser()` calls `auth()` and then checks the `Session` row is present and not expired. A missing row means unauthenticated (Req 4.4, 4.6, 4.12). |
| `password.ts` | argon2id via `@node-rs/argon2` (or bcrypt fallback; verify Vercel compatibility of native bindings). Never logs input (Req 4.2). |
| `review-token.ts` | `issueReviewToken(userId, projectId, now)` and `verifyReviewToken(token, projectIdInPath, now)`. Key = HKDF-SHA256(`AUTH_SECRET`, info `"pinpoint-review-token-v1"`). Claims `{ typ: "pinpoint.review", sub, pid, iat, exp, jti }`. Verification rejects a wrong `alg`, a wrong `typ`, `now >= exp`, or `pid !== projectIdInPath` (Req 8.1, 8.3, 8.4). |
| `guard.ts` | `requireMember(ctx, projectId, minRole)` and `requireResource(...)`; see below. |
| `http.ts` | `defineRoute()`, JSON error helpers, `notFound()` (always `{ error: { code: "not_found", message: "Not found" } }` with 404), body cap reader, CORS helpers. |
| `cors.ts` | `corsDecision(originHeader, project)`, `preflightHeaders(methods)`, `applyCors(res, origin)`. |
| `rate-limit.ts` | `checkWriteRateLimit(tx, userId, now)` and pure `decideRateLimit(timestamps, now)`. |
| `cursor.ts` | `encodeCursor({pid, createdAt, id})` and `decodeCursor(s, pid)` with HMAC-SHA256 (key from `AUTH_SECRET` via HKDF, info `"pinpoint-cursor-v1"`). |
| `services/*` | `projects`, `feedback`, `replies`, `invites`, `memberships`, `dashboard`. Each service function takes an authorized `GuardContext` and runs its writes in `prisma.$transaction`. Server Components call the same services, so the Dashboard and the API share authorization. |

#### Permission_Guard

```ts
type Principal = { userId: string; via: "session" | "review-token"; tokenProjectId?: string };

async function requireMember(p: Principal, projectId: string, minRole: Role, tx = prisma) {
  const m = await tx.membership.findUnique({
    where: { projectId_userId: { projectId, userId: p.userId } },
    select: { role: true, project: { select: { id: true, archivedAt: true } } },
  });
  if (!m) throw new NotFound();              // non-member and missing project look the same
  if (!roleMeets(fromDbRole(m.role), minRole)) throw new Forbidden();
  return { projectId, role: fromDbRole(m.role), archived: m.project.archivedAt != null };
}
```

`defineRoute()` calls `requireMember` with `minRole = "Reviewer"` first (membership gives 404). Then it calls the route's `loadResource` (for example `feedback.findFirst({ where: { id, page: { projectId } } })`), where a miss gives 404. Then it compares against the operation's `minRole` (403). This keeps the order 401, 404, 403 (Req 6.4 to 6.8, 6.13). Membership is read at request time for Review_Token requests too (Req 8.5, 23.2, 23.3).

#### Route handlers

All paths below are under `/api`. "Widget" marks Widget routes, which accept a Review_Token and apply CORS (Req 9.1).

| Method and path | Op (min Role) | Widget | Notes |
| --- | --- | --- | --- |
| `POST /auth/register` | none | no | Creates User, signs in. Generic duplicate error (Req 4.1, 4.3, 4.10) |
| `GET, POST /auth/[...nextauth]` | none | no | Auth.js handlers |
| `PATCH /account` | session | no | Update name (Req 4.9, 4.11) |
| `GET /projects` | session | no | Lists for Dashboard (also used by server components directly) |
| `POST /projects` | session | no | Project + Owner Membership in one transaction (Req 5.1 to 5.3, 5.10) |
| `PATCH /projects/:pid` | project.settings | no | Name, Base_URL, Allowed_Origins (Req 5.4, 5.5) |
| `POST /projects/:pid/archive` | project.archive | no | Sets `archivedAt` (Req 5.6) |
| `POST /projects/:pid/review-token` | reviewToken.create | no (session only) | 409 if archived (Req 8.1, 8.2, 5.7) |
| `GET /projects/:pid/me` | feedback.view | yes | Returns the caller's Role for control visibility |
| `GET /projects/:pid/feedback` | feedback.view | yes | `pageUrl` mode, or list mode with filters and cursor (Req 17.3, 17.4, 17.7, 17.8, 21) |
| `POST /projects/:pid/feedback` | feedback.create | yes | Upsert Page and create Feedback in one transaction (Req 17.1, 17.2, 7.9, 7.10, 14.7, 14.8) |
| `GET /projects/:pid/feedback/:fid` | feedback.view | yes | With author name and Reply count (Req 17.5) |
| `PATCH /projects/:pid/feedback/:fid` | status: feedback.status; anchor only: feedback.reattach | yes | Body `{ status?, anchor? }`, at least one field. If `status` is present the min Role is Member (Req 20, 28.5, 28.8) |
| `GET /projects/:pid/feedback/:fid/replies` | reply.view | yes | Ordered `(createdAt, id)` ascending (Req 19.4) |
| `POST /projects/:pid/feedback/:fid/replies` | reply.create | yes | Trimmed body (Req 19.2, 19.3) |
| `GET /projects/:pid/invites` | invite.list | no | Pending, unexpired only (Req 22.9) |
| `POST /projects/:pid/invites` | invite.create | no | Returns Invite_Link once (Req 22.1, 22.10) |
| `DELETE /projects/:pid/invites/:iid` | invite.revoke | no | Deletes (Req 22.8) |
| `GET /invites/:token` | session | no | Shows project name and Role, or the generic invalid error (Req 22.6, 22.11) |
| `POST /invites/:token/accept` | session | no | Transactional accept (Req 22.3, 22.5 to 22.7) |
| `GET /projects/:pid/memberships` | membership.list | no | (Req 23.1) |
| `PATCH /projects/:pid/memberships/:mid` | membership.changeRole | no | Last-owner protection (Req 23.2, 23.4, 23.6) |
| `DELETE /projects/:pid/memberships/:mid` | membership.remove | no | Last-owner protection (Req 23.3, 23.4) |

Archived Projects reject `POST feedback`, `POST replies` and `POST review-token` with 409 (Req 5.7). Reattach and Status changes on archived Projects are also rejected with 409 (assumed; keeps archived Projects read-only).

#### Feedback creation transaction

```text
validate body (Zod) -> canonical = normalizePageUrl(pageUrl) (400 invalid page URL)
-> isOriginAllowed(originOf(canonical), project) (400 origin not allowed)
-> anchor = parseAnchorValue(body.anchor) (400 invalid anchor)
-> $transaction:
     page = page.upsert({ where: { projectId_canonicalUrl }, create, update: {} })
     feedback = feedback.create({ pageId, authorId: principal.userId, status: OPEN, resolvedAt: null, anchor })
-> 201 FeedbackDTO
```

`authorId` comes only from the principal. The Feedback and Reply body schemas are `.strict()` but declare `authorId` and `author` as optional `z.unknown()` keys, and the parsed value is passed through `omit({ authorId, author })` before it reaches the service. A request that includes an author field therefore succeeds, and the field has no effect (Req 6.9). Any other unknown key still fails with 400 (Req 31.1, 31.2).

#### Status transition

`applyStatusChange(current: {status, resolvedAt}, next: Status, now): {status, resolvedAt}` is a pure function in `services/feedback.ts`:

- `next === current.status`: return `current` unchanged (Req 20.8).
- `next === "Resolved"`: `{ status: next, resolvedAt: now }` (Req 20.2).
- otherwise: `{ status: next, resolvedAt: null }` (Req 20.3).

The handler writes the result with one `update` whose `where` includes the expected current Status, so two concurrent changes cannot leave `resolvedAt` inconsistent. A database `CHECK ((status = 'Resolved') = (resolved_at IS NOT NULL))` constraint, added in a migration, also enforces Req 20.4.

#### Invite flow

- Create: `token = randomBytes(32)` encoded base64url; `tokenHash = sha256(token)` hex; `expiresAt = now + 7 days`; `invitedEmail = normalizeEmail(email)`. Response includes `inviteLink = ${APP_URL}/invite/${token}`, returned only here (Req 22.1).
- Lookup: `findUnique({ tokenHash: sha256(token) })`. `classifyInvite(invite, now)` returns `invalid` when the invite is missing, accepted, or `expiresAt <= now`. All invalid cases return 410 with `{ error: { code: "invite_invalid", message: "This invite link is invalid or has expired." } }` (Req 22.6). The status code 410 is assumed.
- Accept (transaction): lock the Invite row with `SELECT … FOR UPDATE` and re-classify. Compare `normalizeEmail(user.email)` with `invitedEmail`; a mismatch returns 403 (Req 22.5). Then `membership.upsert` with `update: {}` keeps an existing Role (Req 22.7), and the handler sets `acceptedAt = now`.
- `/invite/[token]` page: an unauthenticated visitor is sent to `/login?callbackUrl=/invite/<token>` (Req 22.4). A signed-in user sees the Project name, the Role and an Accept button (Req 22.11).

#### Last-owner protection

Role changes and removals run in a transaction that first takes `SELECT id FROM "Project" WHERE id = $1 FOR UPDATE`. That serializes all membership changes for one Project. Then the handler computes `ownersAfter = owners - (target is Owner && change removes Owner ? 1 : 0)` and rejects with 409 if it is 0 (Req 23.4). The pure function `wouldLeaveNoOwner(memberships, change)` is tested separately.

#### Rate limiting

Table `RateLimitHit(id, userId, createdAt)`. `checkWriteRateLimit` runs inside the write's transaction:

1. `SELECT pg_advisory_xact_lock(hashtext($userId))`.
2. Read timestamps for `userId` with `createdAt > now - 60s`, ordered ascending.
3. `decideRateLimit(timestamps, now)`: if `count >= 30`, return `{ allowed: false, retryAfter: clamp(ceil((timestamps[count-30] + 60s - now) / 1s), 1, 60) }`; otherwise `{ allowed: true }`.
4. If allowed, insert a hit. Otherwise throw `RateLimited` and roll back, so nothing is written (Req 31.4, 31.5).
5. Delete hits older than 60 seconds for that user in the same transaction.

Covered endpoints: `POST feedback`, `PATCH feedback`, `POST replies`, `POST/DELETE invites`, and `POST review-token`.

#### CORS

```ts
function corsDecision(origin: string | null, project: { baseUrl: string; allowedOrigins: string[] } | null) {
  if (origin == null) return { kind: "no-origin" };                     // Req 9.9
  if (!project || !isOriginAllowed(origin, project.baseUrl, project.allowedOrigins))
    return { kind: "denied" };                                          // Req 9.4, 9.7
  return { kind: "allowed", origin };                                   // echo exact header value
}
```

- Allowed non-preflight: add `Access-Control-Allow-Origin: <origin>` and `Vary: Origin` (Req 9.3).
- Denied non-preflight: 403 with no ACAO and no handler run (Req 9.4).
- Preflight allowed: 204 with ACAO, `Vary: Origin`, `Access-Control-Allow-Methods` = the methods exported by that route file, `Access-Control-Allow-Headers: Authorization, Content-Type`, `Access-Control-Max-Age: 600` (Req 9.6).
- Preflight denied: 204 with no `Access-Control-Allow-*` (Req 9.7).
- `Access-Control-Allow-Credentials` and `*` are never set (Req 9.5).
- Principal selection: if `Origin` is present and differs from `APP_URL`'s origin, only the Bearer token counts and cookies are ignored (Req 9.8). Same-origin requests may use the Session or a Bearer token.

Req 9.2 is satisfied by `isOriginAllowed`. Req 7.9 also allows the Base_URL origin; Allowed_Origins is initialized to the Base_URL origin (Req 5.2), so the two checks agree by default. The CORS check uses the same function so they cannot drift.

#### Dashboard and Review_Workspace pages

- `proxy.ts`: for Dashboard paths, if no Auth.js session cookie exists, redirect to `/login?callbackUrl=<path+search>`.
- `(dashboard)/layout.tsx`: `const user = await getCurrentUser()`. If there is none, redirect the same way. This covers expired and signed-out sessions (Req 4.7, 4.12).
- `safeCallbackPath(input, appOrigin)`: accept only strings that start with `/`, do not start with `//` or `/\`, and for which `new URL(input, appOrigin).origin === appOrigin`; return `/projects` otherwise (Req 4.7). This is a pure function.
- Pages are dynamic (`export const dynamic = "force-dynamic"` or `connection()`; verify the Next.js 16 idiom), so counts are computed per request (Req 24.8).
- `/projects/[projectId]/*` layouts call `requireMember(…, "Reviewer")` and call `notFound()` on failure, which renders the same 404 page for missing and foreign Projects (Req 24.7, 25.7).
- Project list: one query with `_count` of Open Feedback per Project, sorted by `lower(name)`. Search filtering runs client-side with the pure `filterProjects(list, query)` (Req 24.1, 24.2).
- Feedback page: server-side fetch with filters read from `searchParams`. Grouping uses the pure `groupByPage(items)`. Filter changes call `router.replace` with an updated query string built by the pure `filtersToQuery(filters)` (Req 21.3, 21.7, 24.4).
- Review_Workspace: a Client Component with toolbar, iframe (`src` = Base_URL, or the Feedback's Canonical_URL when opened from a thread, Req 24.5), sidebar and viewport presets (1280, 768, 375). The Bridge controller requests a Review_Token from `/api/projects/:pid/review-token` before replying to the handshake. The fallback timer is 10 seconds from iframe `src` assignment (Req 27.1). A late valid handshake removes the fallback (Req 27.7).
- Status controls and Reply composers on the Dashboard and workspace render through `can(role, op)` (Req 20.6).
- Back buttons: a shared `BackButton` (`src/components/back-button.tsx`) renders an outline `Button` with `asChild` around a `next/link` `Link` and a Lucide `ArrowLeft` icon with `aria-hidden`. The Feedback, Settings and Review_Workspace pages link "Back to project" to `/projects/[projectId]`, and the Feedback thread page links "Back to Feedback" to the Feedback list. They are links rather than `router.back()`, so they work on pages opened from a shared URL (Req 24.9).
- `/widget-auth` page: requires a Session (redirects to `/login?callbackUrl=…` otherwise). It checks the `origin` query parameter with `isOriginAllowed` against the Project on the server. If allowed, it issues a Review_Token and renders a client script that calls `window.opener.postMessage(msg, origin)` and closes. If not, it shows the error from Req 8.9.
- Security headers on Pinpoint_App pages: `Content-Security-Policy` with `frame-src` limited to `https:` and `http://localhost:*` in development, `frame-ancestors 'none'` for the App (the App is never framed), and `X-Content-Type-Options: nosniff`.

### apps/demo

A static site (Vite multi-page) with `index.html` and `about.html`. Each page has a nav bar, a footer and the Widget_Snippet injected at build time from `VITE_PINPOINT_PROJECT_ID` and `VITE_PINPOINT_WIDGET_URL` (Req 33.5). If either is missing, a visible banner names it and no script is added (Req 33.6). The home page has:

- `<a class="cta" data-review-id="hero-cta" href="/about.html">`. Its click handler writes the click to `#click-log` and stores a flag in `sessionStorage`, so the effect is visible after navigation (Req 33.3).
- A form whose submit handler calls `preventDefault` and shows `#form-confirmation` (Req 33.4).
- With the `?pinpoint-test=remove-cta` query switch, a script removes the CTA before first paint (Req 33.7, 33.8). The switch is also exposed as a `window.__demo.removeCta()` test hook for removal after load (Req 34.10).

`vercel.json` sets `Content-Security-Policy: frame-ancestors 'self' <APP_ORIGIN>` and no `X-Frame-Options` (Req 33.10). The app origin is set through Vercel environment configuration, not in source (Req 2.6).

### Design tokens and logo

`packages/shared/src/design-tokens.ts`:

```ts
export const tokens = {
  color: { surface: "#FFFFFF", surfaceMuted: "#F4F5F7", accent: "#1F4FD8", accentFg: "#FFFFFF",
           text: "#111827", textMuted: "#4B5563", border: "#D1D5DB", focus: "#1F4FD8",
           status: { open: "#1F4FD8", inProgress: "#B45309", resolved: "#047857" },
           category: { /* six distinct colors, each with >= 3:1 against surface */ } },
  border: { width: "1px" },
  focusRing: { width: "2px" },
  fontSize: { xs: "12px", sm: "14px", base: "16px", lg: "18px", xl: "24px", "2xl": "30px" },
} as const;
```

`apps/web` maps tokens to CSS variables consumed by the Tailwind theme and shadcn/ui components. `packages/annotation` turns the same tokens into the shadow root stylesheet (Req 30.1, 30.5, 30.7). Color pairs are checked by a unit test that computes WCAG contrast ratios (Req 29.6).

`packages/shared/assets/pinpoint-logo.svg` is an original map-pin path filled with `accent` and a white inner circle. It is used as `apps/web/app/icon.svg` (favicon, Req 30.3) and is inlined into the widget launcher (Req 30.4).

## Data Models

### Prisma schema outline

Verify Prisma 7 generator and datasource syntax at install time.

```prisma
generator client { provider = "prisma-client" }      // verify name for installed Prisma version
datasource db   { provider = "postgresql" }          // URLs come from prisma.config.ts / driver adapter

enum Role     { OWNER @map("Owner")  MEMBER @map("Member")  REVIEWER @map("Reviewer") }
enum Status   { OPEN @map("Open")  IN_PROGRESS @map("In progress")  RESOLVED @map("Resolved") }
enum Category { BUG @map("Bug") DESIGN @map("Design") SUGGESTION @map("Suggestion")
                ACCESSIBILITY @map("Accessibility") CONTENT @map("Content") OTHER @map("Other") }

model User {
  id            String   @id @default(uuid()) @db.Uuid
  name          String   @db.VarChar(100)
  email         String   @unique @db.VarChar(254)      // normalized
  emailVerified DateTime?
  image         String?
  passwordHash  String
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt
  accounts      Account[]
  sessions      Session[]
  memberships   Membership[]
  ownedProjects Project[] @relation("ProjectOwner")
  feedback      Feedback[]
  replies       Reply[]
}

model Project {
  id             String    @id @default(uuid()) @db.Uuid
  ownerId        String    @db.Uuid
  owner          User      @relation("ProjectOwner", fields: [ownerId], references: [id], onDelete: Restrict)
  name           String    @db.VarChar(100)
  baseUrl        String    @db.VarChar(2048)
  allowedOrigins String[]
  archivedAt     DateTime?
  createdAt      DateTime  @default(now())
  updatedAt      DateTime  @updatedAt
  memberships    Membership[]
  pages          Page[]
  invites        Invite[]
}

model Membership {
  id        String   @id @default(uuid()) @db.Uuid
  projectId String   @db.Uuid
  userId    String   @db.Uuid
  role      Role
  project   Project  @relation(fields: [projectId], references: [id], onDelete: Cascade)
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  @@unique([projectId, userId])
  @@index([userId])
}

model Page {
  id           String   @id @default(uuid()) @db.Uuid
  projectId    String   @db.Uuid
  canonicalUrl String   @db.VarChar(2048)
  title        String?  @db.VarChar(300)
  project      Project  @relation(fields: [projectId], references: [id], onDelete: Cascade)
  feedback     Feedback[]
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt
  @@unique([projectId, canonicalUrl])
}

model Feedback {
  id         String    @id @default(uuid()) @db.Uuid
  pageId     String    @db.Uuid
  authorId   String    @db.Uuid
  title      String    @db.VarChar(120)
  body       String    @db.VarChar(5000)
  category   Category
  status     Status    @default(OPEN)
  anchor     Json                      // Anchor v1, validated by Anchor_Parser
  resolvedAt DateTime?
  page       Page      @relation(fields: [pageId], references: [id], onDelete: Cascade)
  author     User      @relation(fields: [authorId], references: [id], onDelete: Restrict)
  replies    Reply[]
  createdAt  DateTime  @default(now())
  updatedAt  DateTime  @updatedAt
  @@index([pageId, createdAt])
  @@index([createdAt(sort: Desc), id(sort: Desc)])
}

model Reply {
  id         String   @id @default(uuid()) @db.Uuid
  feedbackId String   @db.Uuid
  authorId   String   @db.Uuid
  body       String   @db.VarChar(5000)
  feedback   Feedback @relation(fields: [feedbackId], references: [id], onDelete: Cascade)
  author     User     @relation(fields: [authorId], references: [id], onDelete: Restrict)
  createdAt  DateTime @default(now())
  updatedAt  DateTime @updatedAt
  @@index([feedbackId, createdAt, id])
}

model Invite {
  id           String    @id @default(uuid()) @db.Uuid
  projectId    String    @db.Uuid
  invitedEmail String    @db.VarChar(254)
  role         Role                          // Member or Reviewer, enforced by API and CHECK
  tokenHash    String    @unique @db.Char(64)
  expiresAt    DateTime
  acceptedAt   DateTime?
  project      Project   @relation(fields: [projectId], references: [id], onDelete: Cascade)
  createdAt    DateTime  @default(now())
  updatedAt    DateTime  @updatedAt
}

model RateLimitHit {
  id        String   @id @default(uuid()) @db.Uuid
  userId    String   @db.Uuid
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
  @@index([userId, createdAt])
}

// Auth.js Prisma adapter models (Account, Session, VerificationToken), with UUID ids,
// createdAt and updatedAt added. Verify required fields against the installed adapter.
model Session {
  id           String   @id @default(uuid()) @db.Uuid
  sessionToken String   @unique              // holds the JWT `sid`
  userId       String   @db.Uuid
  expires      DateTime
  user         User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt
}
```

Notes:

- Prisma `@default(now())` becomes a database `DEFAULT CURRENT_TIMESTAMP` (Req 3.2). `@updatedAt` is set by Prisma Client on every update. All writes go through Prisma, so this meets Req 3.2. A trigger is not added.
- The Prisma `@map` values make the database enum labels match the Glossary exactly (Req 3.9). `apps/web/src/server/enum-map.ts` holds the only mapping between Prisma keys and shared values, typed as `Record<SharedStatus, PrismaStatus>` so it cannot drift silently (Req 32.4).
- Hand-written SQL in migrations adds:
  - `CHECK ((status = 'Resolved') = ("resolvedAt" IS NOT NULL))` on Feedback (Req 20.4).
  - `CHECK (jsonb_typeof(anchor -> 'version') = 'number')` on Feedback (Req 3.7).
  - `CHECK (role <> 'Owner')` on Invite (Req 22.10).
- Deleting a Membership never touches Feedback or Replies, because those reference User, not Membership (Req 23.3).
- `prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --exit-code` runs in CI against a shadow database to prove Req 3.11. The hand-written CHECK constraints are invisible to the Prisma schema diff, so they do not show as drift.

### Seed

`prisma/seed.ts` upserts by natural keys: users by email (`owner@`, `member@`, `reviewer@` on `example.test`), the Project by a fixed UUID with `baseUrl = DEMO_URL` from env, Memberships by `(projectId, userId)`, and the Page by `(projectId, canonicalUrl)`. Feedback rows use fixed UUIDs with `upsert`, three items across Open and Resolved (Req 3.12, 3.13).

### DTOs (packages/shared)

```ts
type FeedbackDTO = {
  id: string; projectId: string; pageId: string; canonicalUrl: string;
  authorId: string; authorName: string;
  title: string; body: string; category: Category; status: Status;
  anchor: unknown;              // parsed client-side with parseAnchorValue (Req 14.9)
  createdAt: string; resolvedAt: string | null; replyCount?: number;
};
type ReplyDTO = { id: string; feedbackId: string; authorId: string; authorName: string; body: string; createdAt: string };
type ListResponse<T> = { items: T[]; nextCursor?: string };
type ErrorResponse = { error: { code: string; message: string; fields?: string[] } };
```

### Request schemas (packages/shared)

| Schema | Fields |
| --- | --- |
| `RegisterInput` | `name` trimmed 1..100, `email` (`EmailSchema`: at most 254, exactly one `@`, non-empty parts), `password` 8..128 |
| `CreateProjectInput` | `name` trimmed 1..100, `baseUrl` absolute http(s) at most 2,048 |
| `UpdateProjectInput` | above plus `allowedOrigins` array of 1..20 `OriginSchema`, deduplicated after normalization |
| `CreateFeedbackInput` | `pageUrl` string at most 2,048, `title` trimmed 1..120, `body` trimmed 0..5,000, `category` enum, `anchor` unknown (parsed with the Anchor_Parser) |
| `PatchFeedbackInput` | `status?` enum, `anchor?`; refine: at least one present |
| `CreateReplyInput` | `body` trimmed 1..5,000 |
| `FeedbackListQuery` | `pageUrl?`, `status?`, `category?`, `authorId?` uuid, `pageId?` uuid, `cursor?`; each key at most once (checked on `URLSearchParams.getAll(key).length`) |
| `CreateInviteInput` | `email`, `role` in `["Member","Reviewer"]` |
| `ChangeRoleInput` | `role` enum |

All object schemas are `.strict()`.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Redundant candidates were consolidated before this list was written. Schema bound checks from several requirements are merged into Property 3. The canonical-form checks of Req 7.1 to 7.5 are merged into Property 11. Token-message and Bridge-message filtering share Property 15. Resolver criteria 15.1, 15.6 and 15.7 are merged into Property 27. Interception and listener idempotence (Req 11.1, 12.1 to 12.7) are one model-based property (Property 19). Criteria classified as examples, integration or smoke checks are covered in the [Testing Strategy](#testing-strategy). Pure functions named here are defined in [Components and Interfaces](#components-and-interfaces).

### Configuration, accounts and permissions

### Property 1: Environment validation names exactly the bad variables

*For any* environment map built by removing, emptying or corrupting a random subset of `APP_URL`, `DATABASE_URL`, `DIRECT_URL` and `AUTH_SECRET` (including non-http(s) `APP_URL` values), `loadEnv` succeeds if and only if the subset is empty, and on failure its logged message lists exactly the names in the subset and contains none of the variable values.

**Validates: Requirements 2.1, 2.7, 2.8**

### Property 2: Widget API origin derivation

*For any* script `src` string, `deriveApiOrigin(src)` returns `new URL(src).origin` when `src` is an absolute `http` or `https` URL, and returns an error otherwise.

**Validates: Requirements 2.4, 2.5**

### Property 3: Bounded text inputs are accepted exactly within their limits

*For any* string `s` and each bounded field (registration and account name 1 to 100, Project name 1 to 100, Feedback title 1 to 120, Feedback body 0 to 5,000, Reply body 1 to 5,000, password 8 to 128, email at most 254), the field's Shared_Package schema accepts `s` if and only if the length of `s` after trimming (no trimming for password) is within the field's bounds, and on acceptance the parsed value equals the trimmed string.

**Validates: Requirements 4.1, 4.9, 4.10, 4.11, 5.1, 5.3, 16.2, 16.9, 19.2, 19.3**

### Property 4: Invalid request fields are reported by name

*For any* valid request object for a Shared_Package request schema and any single mutation of one field (removal of a required field, wrong type, out-of-bounds value, unknown extra key, or invalid enum value such as an Invite Role of Owner), validation fails and the reported field list contains the mutated field's name.

**Validates: Requirements 17.6, 20.7, 21.4, 22.10, 23.6, 31.1, 31.2**

### Property 5: Sign-in return path never leaves the app

*For any* input string, `safeCallbackPath(input, appOrigin)` returns either `/projects` or a string that starts with a single `/` and resolves to `appOrigin`, and whose resolved path does not start with `//`; it returns the input unchanged whenever the input is a relative path on `appOrigin` that does not start with `//`, `/\`, `/%2F` or `/%5C` (any case), contains no control characters, and does not resolve to a path starting with `//`.

**Validates: Requirements 4.7**

### Property 6: Email normalization is idempotent and case-insensitive

*For any* email string `e`, `normalizeEmail(normalizeEmail(e)) === normalizeEmail(e)`, and for any variation of `e` in letter case or surrounding whitespace the normalized results are equal.

**Validates: Requirements 4.8, 22.1**

### Property 7: Origin normalization and comparison

*For any* `http` or `https` origin, `normalizeOrigin` returns a value with lowercase scheme and host and no default port, is idempotent, and `isOriginAllowed(o, baseUrl, list)` is true exactly when the normalized `o` equals the normalized origin of `baseUrl` or of some entry in `list`. *For any* origin string with a path, query, fragment, wildcard or non-http(s) scheme, `normalizeOrigin` returns an error. *For any* list of valid origins, the saved Allowed_Origins contain no duplicates after normalization.

**Validates: Requirements 5.2, 5.4, 5.5, 7.9, 9.2**

### Property 8: Permission matrix follows the Role order

*For any* Role `r` and operation `op` in `PERMISSIONS`, `can(r, op)` is true exactly when `rank(r) >= rank(PERMISSIONS[op])`, where rank orders Owner > Member > Reviewer, and `roleMeets` is reflexive and transitive.

**Validates: Requirements 6.1, 6.2, 6.3, 6.11, 6.12**

### Property 9: Access checks apply in a fixed order

*For any* combination of authentication state (none, valid Session, valid or invalid Review_Token), Membership (absent, or any Role), resource ownership (same Project, other Project, missing) and required minimum Role, `decideAccess` returns 401 if unauthenticated, otherwise the Not_Found_Response if the User is not a member or the resource is not in the path Project, otherwise 403 if the Role is below the minimum, otherwise "allowed", and the handler body runs only for "allowed".

**Validates: Requirements 6.4, 6.5, 6.6, 6.7, 6.8, 6.10, 6.13, 8.5**

### Property 10: Author always comes from the principal

*For any* Feedback or Reply creation input, including inputs that carry arbitrary `authorId` or `author` values, the record passed to the repository has `authorId` equal to the principal's User ID.

**Validates: Requirements 6.9**

### URL normalization

### Property 11: Canonical form

*For any* valid absolute `http` or `https` URL `u`, `normalizePageUrl(u)` contains no `#`; contains no Tracking_Parameter and no `?` when no other parameter remains; has a lowercase scheme and host and no default port; keeps the path as parsed (with `/` for an empty path); keeps every non-tracking raw query segment; and lists those segments sorted by decoded name in code-unit order, with equal names in their input order.

**Validates: Requirements 7.1, 7.2, 7.3, 7.4, 7.5**

### Property 12: Normalization is idempotent

*For any* valid absolute `http` or `https` URL `u`, `normalizePageUrl(normalizePageUrl(u)) === normalizePageUrl(u)`.

**Validates: Requirements 7.6**

### Property 13: Equivalent URLs share one Canonical_URL

*For any* valid absolute `http` or `https` URL `u` and any combination of these perturbations: adding or changing a fragment, adding Tracking_Parameters, reordering parameters with different names, changing scheme or host letter case, and adding the default port, `normalizePageUrl` of the perturbed URL equals `normalizePageUrl(u)`.

**Validates: Requirements 7.7**

### Property 14: Invalid page URLs give a typed error

*For any* string that is empty, relative, unparseable, has a non-http(s) scheme, or is longer than 2,048 characters, `normalizePageUrl` returns an `InvalidPageUrl` error and no Canonical_URL.

**Validates: Requirements 7.8, 7.10**

### Property 15: Cross-window messages are accepted only from the expected sender

*For any* message event with a random `origin`, random `source` window and random `data`, the widget token listener and both Bridge endpoints invoke a handler only when the origin equals the expected origin, the source equals the expected window, the data passes its Zod schema, and (for the Bridge) the protocol version equals 1; otherwise no handler runs, stored tokens are unchanged and no reply is posted.

**Validates: Requirements 8.10, 26.5, 26.6, 26.7**

### Property 16: Page changes trigger fetches only on Canonical_URL change

*For any* sequence of raw URLs passed to `FeedbackStore.setPageUrl`, the number of Feedback list requests equals the number of positions where the Canonical_URL differs from the previous one, and Pins from the previous Page are cleared exactly at those positions.

**Validates: Requirements 7.11, 7.12**

### Review tokens and CORS

### Property 17: Review_Token verification

*For any* User ID, Project ID and issue time `t`, a token from `issueReviewToken` verifies with the same User ID and Project ID and `exp = t + 60 min` for every check time `now < exp` and path Project ID equal to the token's; and verification fails for `now >= exp`, for any other path Project ID, and for any token with a changed byte in its header, payload or signature.

**Validates: Requirements 8.1, 8.3, 8.4**

### Property 18: CORS headers

*For any* `Origin` header value (or none), Project (or none) and request kind (preflight or not), the generated response has `Access-Control-Allow-Origin` exactly when the origin is allowed for the Project, with a value equal to the header byte for byte and with `Vary: Origin`; never has `Access-Control-Allow-Origin: *` or `Access-Control-Allow-Credentials`; returns 204 for every preflight, with the allow-methods, allow-headers and max-age headers only when allowed; and returns 403 for a non-preflight request whose origin is present and not allowed.

**Validates: Requirements 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.9**

### Review_Mode and interception

### Property 19: Interception follows Review_Mode state

*For any* random host DOM tree with host listeners on random elements, and any sequence of `enable`, `disable`, and synthetic `pointerdown`, `mousedown`, `pointerup`, `mouseup` and `click` events on random host elements: while Review_Mode is on, no host listener receives these events, each default action is prevented, and each primary click produces exactly one Anchor_Generator call; while Review_Mode is off, every host listener receives the event and no default is prevented; and at every point the number of document listeners registered by the Annotation_Package is 0 when off and one set when on.

**Validates: Requirements 11.1, 12.1, 12.3, 12.4, 12.5, 12.7**

### Property 20: Handle lifecycle is idempotent and destroy is complete

*For any* sequence of `enable`, `disable` and `destroy` calls on an `AnnotationHandle`, no call throws, the Review_Mode state matches a simple model (on after enable, off after disable, off forever after destroy), and after `destroy` the host DOM contains no Pinpoint element and dispatched host events reach their original listeners.

**Validates: Requirements 32.5, 32.7, 32.8**

### Anchors

### Property 21: Generated Anchors are valid and their selector is unique

*For any* random document and any host element in it for which generation succeeds, the Anchor has `version` 1, `tagName` equal to the element's lowercase tag name, `stableAttributes` containing only `data-review-id`, `data-testid` and a unique, non-generated `id` each of at most 200 characters, a `selector` of at most 1,024 characters for which `querySelectorAll` returns exactly the selected element, and `printAnchor` output of at most 4,096 bytes that `parseAnchor` accepts.

**Validates: Requirements 13.1, 13.2, 13.3, 13.8**

### Property 22: Text excerpt and label rules

*For any* element kind and text or `aria-label` content, `computeTextExcerpt` returns null for `input`, `textarea`, `select` and `contenteditable` elements and for text that is empty after whitespace collapsing; otherwise it returns the whitespace-collapsed, trimmed text cut to its first 120 characters. The same collapse, trim and 120-character rule, with null for empty results, holds for `ariaLabel`. No form element's current value appears in any Anchor field.

**Validates: Requirements 13.4, 13.5, 13.7**

### Property 23: Relative click position

*For any* rectangle (including zero width or height) and click point, `computeRelative` returns values in [0, 1] with at most 4 decimal places; returns 0.5 for a zero dimension; and otherwise equals the clamped `(click - origin) / size` rounded to 4 decimal places.

**Validates: Requirements 13.6**

### Property 24: Anchor print and parse round trip

*For any* valid Anchor object `a`, `parseAnchor(printAnchor(a))` succeeds with an object equal to `a`, and `printAnchor(parseAnchor(printAnchor(a)))` is identical to `printAnchor(a)`. *For any* two equal Anchor objects built with different key insertion orders, `printAnchor` produces identical text.

**Validates: Requirements 14.1, 14.2, 14.3, 14.5, 14.6**

### Property 25: Anchor parser rejects invalid input

*For any* valid Anchor JSON text mutated by removing a required field, changing a field's type, moving a value outside its bound, adding an unknown field, setting `version` to any value other than 1, padding beyond 4,096 UTF-8 bytes, or corrupting the JSON syntax, `parseAnchor` returns a typed error naming the field or reason and no Anchor.

**Validates: Requirements 14.4, 14.8, 28.8**

### Property 26: Invalid stored Anchors become unlocated without data loss

*For any* list of Feedback whose stored Anchors are a random mix of valid and invalid values, the FeedbackStore keeps every Feedback, marks each Feedback with an invalid Anchor as unlocated, and renders no Pin for it.

**Validates: Requirements 14.9**

### Anchor resolution

### Property 27: Generate then resolve returns the original element

*For any* random document and any host element for which the Anchor_Generator produces an Anchor, `resolveAnchor` on the unchanged document returns that same element, and it still returns that element after copies of any elements are inserted inside the Pinpoint_UI_Root.

**Validates: Requirements 15.1, 15.6, 15.7**

### Property 28: Ambiguity yields unlocated

*For any* document in which every resolution step for an Anchor matches two or more elements (for example, a duplicated subtree with no unique stable attribute), `resolveAnchor` returns an unlocated result.

**Validates: Requirements 15.4, 15.8**

### Property 29: The resolver never guesses

*For any* document and any Anchor (including Anchors with invalid selector syntax), `resolveAnchor` does not throw, and whenever it returns an element, that element is the single match of one resolver step: the single element with a recorded stable attribute value, or the single selector match whose tag name and computed excerpt equal the stored values, or the single same-tag element whose label or excerpt equals a non-null stored value.

**Validates: Requirements 15.2, 15.3, 15.5**

### Composer, feedback lists and Pins

### Property 30: Composer placement stays in the viewport

*For any* viewport size, element rectangle and Composer size that fits within the viewport minus margins, `placeBeside` returns a position whose Composer rectangle lies fully inside the viewport and touches or is adjacent to one side of the element rectangle when space allows.

**Validates: Requirements 16.1**

### Property 31: Cursor pagination is complete and ordered

*For any* set of Feedback with random creation timestamps (including ties) and IDs, following cursors from the first page to the end returns every Feedback exactly once, each page holds at most 50 items, the concatenation is ordered by creation time descending then ID descending, and the last page has no cursor. *For any* cursor modified in any byte or presented for a different Project, `decodeCursor` fails.

**Validates: Requirements 17.4, 17.8, 21.1**

### Property 32: Pin numbering is stable

*For any* list of Feedback for a Page, in any input order and with any assignment of located or unlocated state, `assignPinNumbers` assigns the numbers 1 to n exactly once each, in ascending order of `(createdAt, id)`, and the number of each Feedback does not depend on located state or input order.

**Validates: Requirements 18.2, 18.8, 28.7**

### Property 33: Pin position

*For any* element rectangle and Anchor fractions `relativeX` and `relativeY`, `pinPosition(rect, anchor)` equals `(rect.left + relativeX * rect.width, rect.top + relativeY * rect.height)`.

**Validates: Requirements 18.1, 18.3**

### Property 34: Thread ordering

*For any* list of Replies with random timestamps (including ties) and IDs, the thread ordering function returns them ordered by creation time ascending and then by ID ascending, and returns a permutation of the input.

**Validates: Requirements 19.1, 19.4**

### Status, filters and reattachment

### Property 35: resolvedAt is set exactly when Resolved

*For any* starting Feedback state that satisfies the invariant and any sequence of Status changes with increasing server times, after each `applyStatusChange` the resolved timestamp is non-null exactly when the Status is Resolved; a change into Resolved sets it to that request's time; a change out of Resolved sets it to null; and a change to the current Status leaves Status and resolved timestamp unchanged.

**Validates: Requirements 20.1, 20.2, 20.3, 20.4, 20.8**

### Property 36: PATCH minimum Role depends on the Status field

*For any* PATCH body, `minRoleForPatch(body)` is Member when the body contains `status` and Reviewer when it contains only `anchor`; so for any Reviewer request containing `status`, the access decision is 403 and the Feedback is unchanged.

**Validates: Requirements 20.5, 28.5**

### Property 37: Reattach changes only the Anchor

*For any* Feedback and any valid Anchor, `applyReattach(feedback, anchor)` returns a Feedback equal to the input in title, body, Category, Status, author, creation timestamp and resolved timestamp, with the Anchor replaced by the new one.

**Validates: Requirements 28.5**

### Property 38: Filters match a predicate model and return a subset

*For any* random set of Feedback across Pages of a Project (including Unlocated_Feedback) and any combination of `status`, `category`, `authorId` and `pageId` values, the filter function returns exactly the Feedback that satisfy every supplied value, and every returned item also appears in the unfiltered result.

**Validates: Requirements 21.1, 21.2, 28.2**

### Property 39: Filter state and query string round trip

*For any* filter state with each filter set or cleared, `queryToFilters(filtersToQuery(f))` equals `f`, the query string uses the API parameter names, and it contains no key for a cleared filter.

**Validates: Requirements 21.3, 21.7**

### Invites, memberships and the Dashboard

### Property 40: Invite token storage

*For any* created Invite, the stored token hash equals the SHA-256 hex of the token in the Invite_Link, the token has at least 32 random bytes, and no stored field contains the plaintext token.

**Validates: Requirements 3.10, 22.1**

### Property 41: Invite acceptance decision

*For any* Invite state (missing, accepted, expired, valid), current time and accepting User email, `decideInviteAccept` returns the same generic invalid result for every missing, accepted or expired Invite regardless of email; returns 403 for a valid Invite whose email differs after normalization; and returns "accept" only for a valid Invite with a matching email. The pending Invite list contains exactly the Invites with no accepted timestamp and an expiry later than the current time.

**Validates: Requirements 22.3, 22.5, 22.6, 22.9**

### Property 42: A Project always keeps an Owner

*For any* set of Memberships with at least one Owner and any Role change or removal, `wouldLeaveNoOwner` is true exactly when applying the change leaves zero Owners; and applying only the changes it allows never produces a Project with zero Owners.

**Validates: Requirements 23.4**

### Property 43: Project list and search

*For any* set of Projects and Memberships for a User, the Dashboard list builder returns exactly the non-archived Projects where the User has a Membership, sorted by case-insensitive name; and *for any* search text, `filterProjects` returns the full list when the text is empty or whitespace, and otherwise exactly the items whose name or Base_URL contains the trimmed text case-insensitively.

**Validates: Requirements 5.8, 24.1, 24.2**

### Property 44: Counts and grouping are consistent

*For any* list of Feedback, `countByStatus` gives a total equal to the list length and to the sum of the Open, In progress and Resolved counts; and `groupByPage` returns groups sorted by Canonical_URL ascending, Feedback within each group newest first, and a union of all groups equal to the input.

**Validates: Requirements 24.3, 24.4, 25.1**

### Bridge, abuse limits and safe output

### Property 45: Bridge messages round trip

*For any* valid Bridge message of any type, `parseBridgeMessage(structuredClone(msg))` succeeds with a value equal to `msg`, and the `type` discriminator of every message schema is unique.

**Validates: Requirements 26.1**

### Property 46: Rolling-window rate limit

*For any* sorted sequence of a User's previous write timestamps and any current time, `decideRateLimit` allows the request exactly when fewer than 30 timestamps fall within the 60 seconds before the current time, and when it rejects, `retryAfter` is an integer from 1 to 60 after which the request would be allowed.

**Validates: Requirements 31.4, 31.5**

### Property 47: User strings render as literal text

*For any* string, including HTML and script markup such as `<img src=x onerror=alert(1)>`, rendering it through the Annotation_Package `el()` helper or a Dashboard text component produces a node whose text content equals the string and which has no element descendants created from the string.

**Validates: Requirements 19.8, 31.6**

### Property 48: Error responses never leak internals

*For any* thrown error whose message, stack or properties contain random secrets (SQL text, Prisma error codes, environment values, password hashes, token values), `toErrorResponse` returns a body containing only a known error code, a generic message and optional field names, and the body contains none of the secret strings.

**Validates: Requirements 31.7, 31.8**

### Property 49: Splitting Feedback text keeps every character and fits the title limit

*For any* string `text`, `splitFeedbackText(text)` returns a trimmed title of at most 120 code points and a trimmed body. When the title was not cut, the non-whitespace characters of the title followed by the body equal those of `text`, in order. When it was cut and ends in `…`, the non-whitespace characters of the body alone equal those of `text`.

**Validates: Requirements 16.11**

## Error Handling

### API error model

Every error body has the shape `{ error: { code, message, fields? } }`. `toErrorResponse(err)` maps typed errors to responses. Anything else becomes 500 with `{ code: "internal", message: "Something went wrong." }`. The full error goes to server logs with a request ID and no request body; the response carries only the request ID in an `X-Request-Id` header (Req 31.7, 31.8).

| Condition | Status | `code` | Requirements |
| --- | --- | --- | --- |
| Body over 64 KB (Content-Length or streamed count) | 413 | `payload_too_large` | 31.3 |
| Widget route, origin not allowed or Project missing | 403 | `origin_not_allowed` | 9.4 |
| No valid Session or Review_Token; token expired, malformed, bad signature or wrong Project | 401 | `unauthorized` | 6.10, 8.4 |
| Zod failure on path, query or body | 400 | `validation_failed` + `fields` | 17.6, 21.4, 31.2 |
| Invalid page URL | 400 | `invalid_page_url` | 7.10 |
| Page origin not allowed | 400 | `page_origin_not_allowed` | 7.9 |
| Invalid Anchor | 400 | `invalid_anchor` + `fields` | 14.8, 28.8 |
| Cursor not issued for the Project | 400 | `validation_failed`, `fields: ["cursor"]` | 17.8 |
| Not a member, missing Project, resource in another Project or missing | 404 | `not_found` (identical body) | 6.5, 6.8, 21.5 |
| Role below minimum; Invite email mismatch | 403 | `forbidden` | 6.6, 22.5 |
| Archived Project write; last-Owner change | 409 | `project_archived` / `last_owner` | 5.7, 23.4 |
| Invite missing, expired, accepted or revoked | 410 | `invite_invalid` (identical body) | 22.6, 22.8 |
| Rate limit exceeded | 429 + `Retry-After` | `rate_limited` | 31.4 |
| Unhandled error | 500 | `internal` | 31.8 |

Partial writes are prevented by running every multi-row write in `prisma.$transaction` (Project and Owner Membership, Page upsert and Feedback, Invite accept, membership changes, rate-limit hit with the write). A thrown error rolls the whole transaction back (Req 5.10, 31.8). Unique-constraint violations from Prisma (`P2002`) on registration map to the generic registration error (Req 4.3). On Page upsert races, the upsert is retried once.

### Client error handling

- **Widget `ApiClient`** maps responses to `ApiResult` kinds: 401 `unauthorized` (clear token, show sign-in, Req 8.7), 403 `forbidden`, 404 `not_found`, 400 `validation`, 409 `conflict`, 429 `rate_limited` (message includes the wait time), 5xx `server`, fetch rejection `network`, abort `timeout` (15 seconds for Feedback and Replies, 10 seconds for reattach).
- **Composer**: on any failure it stays open with values intact, re-enables submit and shows the message in a live region (Req 16.6, 29.10).
- **Reattach**: on failure it stays in reattach mode, keeps the "Unlocated" badge and shows the error (Req 28.9).
- **Dashboard and workspace**: React Query-style request state per area (or a small `useRequest` hook; choose one at implementation). Each area renders loading, empty, error with retry, and success (Req 29.1 to 29.3, 29.8). Status changes use optimistic UI and roll back to the saved Status on error (Req 20.9). Reply failures keep the input text (Req 19.6).
- **Widget bootstrap**: every failure path logs exactly one console message and leaves the host page untouched (Req 2.5, 10.2, 10.5, 10.10).
- **Sign-in popup**: a blocked popup shows the "allow popups" message and keeps sign-in available (Req 8.11). A disallowed origin shows an error in the popup and sends no token (Req 8.9).
- **Bridge**: invalid messages are dropped silently, with a development-only warning (Req 26.6). A missing handshake after 10 seconds shows the embed fallback (Req 27.1).
- **Anchor generation failure**: an error toast inside the Pinpoint_UI_Root, Composer closed, Review_Mode kept on (Req 13.9).

### Startup and deployment failures

- Missing or invalid environment variables stop `next build` and server start with a non-zero exit and log names only (Req 2.7, 2.8).
- The Vercel build command is `pnpm prisma migrate deploy && pnpm --filter web build`. `migrate deploy` uses `DIRECT_URL` through the Prisma config. A failed migration fails the build, so Vercel keeps serving the previous deployment (Req 34.11, 34.12). Migrations must be backward-compatible with the running version (expand, then contract), because the database changes before traffic switches.

Preview deployments point `DATABASE_URL` and `DIRECT_URL` at a Neon branch, so preview migrations never touch the production branch.

## Testing Strategy

### Layers

| Layer | Tool | Scope |
| --- | --- | --- |
| Property tests | Vitest + fast-check | Pure logic in `packages/shared`, `packages/annotation` (jsdom) and `apps/web/src/server` (pure functions and services with in-memory repositories). Properties 1 to 48. |
| Unit and example tests | Vitest (jsdom for DOM code, React Testing Library for Dashboard components) | Specific examples, error paths and UI states listed below. |
| Database integration tests | Vitest against a disposable PostgreSQL (Neon branch per CI run, or local Docker) | Constraints, transactions, seed idempotence, migrations diff, concurrency of last-Owner and rate limit. |
| End-to-end | Playwright (Chromium) | Acceptance_Suite (Req 34) and layout-dependent behavior: highlight geometry, Pin positions after scroll and resize, Bridge, embed fallback, keyboard access, axe accessibility scan. |
| Static checks | ESLint, TypeScript `strict`, Prettier, custom scripts | Package boundaries, forbidden APIs, hard-coded domains, bundle size. |

### Property-based testing configuration

- Library: **fast-check** with Vitest (verify the current major version and the `@fast-check/vitest` integration before installing). Property testing is not implemented from scratch.
- Each correctness property is implemented by a **single** property-based test.
- Each property test runs at least **100 iterations** (`fc.assert(prop, { numRuns: 100 })` or higher). DOM-heavy properties (19, 21, 27 to 29) keep 100 runs with bounded tree sizes (at most 40 elements, depth at most 6).
- Each test carries a tag comment in this format:
  `// Feature: pinpoint-mvp, Property 12: Normalization is idempotent`
- Failing seeds are printed by fast-check and recorded in the test as regression examples when fixed.

#### Generators

- **URLs**: scheme from `http`/`https` in random case, host from `fc.domain()` in random case, optional port (including 80 and 443), path segments with mixed case and optional trailing slash, query segments mixing tracking names (`utm_*`, `fbclid`, `gclid`), near-misses (`UTM_source`, `fbclid2`), duplicate names, empty values and percent-encoded characters, and an optional fragment.
- **Anchors**: records built from the schema bounds, including boundary lengths, `null` values, multi-byte strings and `relativeX`/`relativeY` at 0 and 1.
- **Documents**: random trees of common tags (`div`, `section`, `a`, `button`, `span`, `input`, `li`) with random classes, optional `id` values (unique, duplicated, generated-looking such as `:r1:` or `id-12345`), optional `data-review-id`/`data-testid`, optional `aria-label` and random text, including duplicated subtrees for ambiguity.
- **Feedback sets**: random timestamps with forced ties, UUIDs, Status, Category, author and Page IDs.
- **Event sequences**: interleavings of enable, disable, destroy and synthetic pointer events.

### Example and unit tests (non-property criteria)

- **Widget bootstrap** (jsdom): missing or whitespace project ID (Req 10.2), non-http `src` (2.5), second script tag (10.5), init failure cleanup (10.10), hosts wired before launcher is interactive (10.4), sign-in state in launcher (10.7, 10.8), `sessionStorage` key and no other storage writes (8.6), 401 handling (8.7), blocked popup (8.11).
- **Review_Mode**: Escape behavior (11.6, 16.7, 28.6), events inside the UiRoot untouched (12.6), Enter on focused element (12.2), outline hidden for UiRoot targets and on pointer leave (11.4, 11.8).
- **Composer**: the Feedback field, its hint and default Category (16.1, 16.2), focus on open and return on close (16.3, 29.9), payload sent through `ApiClient` with raw URL and the split title and body, including one-line text with an empty body and a cut long first line (16.4, 16.11), blank and over-long text errors (16.9), each top-level element setting the token font family (16.8), success and every failure kind (16.5, 16.6), moving to a new selection (16.10), generation failure (13.9).
- **Pins**: button semantics and `aria-label` (18.6), resolved style and glyph (18.7), activation by click, Enter and Space (18.5), Status update in place (18.9).
- **ResolveWatcher**: fake timers prove at most one pass per 250 ms and that retries stop after resolution (15.9, 15.10).
- **Bridge**: `postMessage` spies show no `*` target (26.2, 26.4), handshake sequence and token hand-off (26.8 to 26.10), fallback to the In_Page_Panel without ack (26.11, 27.3), workspace refuses handshake from a disallowed origin (26.3), fallback timer and late handshake (27.1, 27.2, 27.7).
- **In_Page_Panel and Dashboard components**: thread rendering (19.1), reply success and failure (19.5, 19.6), polling every 30 seconds only while visible (19.7), Reviewer sees read-only Status (20.6), Status rollback on error (20.9), loading, empty, filtered-empty and error-with-retry states (21.6, 29.1 to 29.3, 29.8), live-region announcements (29.10), Role-based controls (6.14, 27.5), invite link copy (22.2), snippet text (5.9).
- **Design tokens**: contrast ratios of every defined text and control pair (29.6), at most 6 font sizes in 12 to 30 px (30.1), distinct badge colors (30.6).
- **Password hashing**: hash differs from input, verifies, and never appears in logs (4.2).

### Database integration tests

Run against a migrated empty database:

- Foreign key and uniqueness rejections (3.3 to 3.6, 23.5); the Feedback `resolvedAt` CHECK (20.4); the Invite Role CHECK.
- `prisma migrate diff ... --exit-code` returns 0 (3.11).
- Seed run twice gives the same row counts (3.12, 3.13).
- Project creation transaction with an injected failure saves nothing (5.10).
- Feedback creation finds or creates one Page per Canonical_URL; invalid page URL, disallowed origin and invalid Anchor write nothing (7.9, 7.10, 14.7, 14.8, 17.1, 17.2).
- `pageUrl` list mode and empty results (17.3, 17.7); Reply ordering in SQL (19.4).
- Cross-project ID mixing returns the Not_Found_Response for Feedback, Replies, Invites, Memberships and `pageId` filters (6.7, 6.8, 21.5, 23.7).
- Archived Project writes return 409 (5.7); archived list filter (5.8).
- Review_Token after Membership removal gives 404, after downgrade gives 403 (8.5, 23.2, 23.3).
- Invite accept for an existing member keeps the Role (22.7); revoked invite is invalid (22.8).
- Two concurrent "demote last Owner" requests: exactly one succeeds or both fail, never zero Owners (23.4).
- 31 writes within 60 seconds: the 31st gets 429 and writes nothing (31.4); a 500 from an injected fault leaves no rows (31.8).
- Session revocation: after sign-out or row expiry a Dashboard request redirects to `/login` (4.6, 4.12).

### Static and build checks

- ESLint config for `packages/annotation`: `no-restricted-globals` (`fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `localStorage`, `sessionStorage`, `indexedDB`, `chrome`), `no-restricted-properties` (`navigator.sendBeacon`, `document.cookie`, `window.*` outside an allowlist), `no-restricted-syntax` for `innerHTML`, `outerHTML` and `insertAdjacentHTML`, and `no-restricted-imports` for `apps/*` (Req 32.1 to 32.3). A fixture test lints a file containing each forbidden use and expects each to be reported with its line.
- `scripts/check-no-duplicates.ts` fails if `"In progress"`, `"Accessibility"` or a URL normalization function appears outside `packages/shared` and generated Prisma code (Req 32.4).
- `scripts/check-no-domains.ts` fails if `pinpoint.t-cheung.com` or `pinpoint-demo.vercel.app` appears in source files (Req 2.6).
- `scripts/check-widget-size.ts` fails if gzipped `widget.js` exceeds 150 KB (Req 10.6).
- `.env.example` check: every key read by `env.ts` is listed with a placeholder (Req 1.8).

### Acceptance_Suite (Playwright)

Located in `e2e/`, run with `pnpm test:e2e`, Chromium only (Req 34.14). The base URLs come from `E2E_APP_URL` and `E2E_DEMO_URL`, so the same suite runs locally and against production (Req 34.13). Each run creates Users and Projects with a run ID suffix (Req 34.15).

| Test | Requirements |
| --- | --- |
| Register, sign out, sign in, create Project with Demo_Site origin, see it listed | 34.1 |
| Review_Mode hover outline and click opens Composer without navigation or handler effect | 34.2, 11.2, 12.1 |
| Submitted Feedback has correct author, Project, Page and selector (checked through the API) | 34.3 |
| Pin inside the CTA rectangle after reload, and within 100 ms after scroll and resize | 34.4, 18.1, 18.3 |
| Review_Mode off: nav link and CTA handler work, no Composer | 34.5, 12.5 |
| Invited Member accepts, reads thread, replies | 34.6 |
| Owner resolves; Status and resolved timestamp persist after reload | 34.7 |
| Non-member and mixed-ID requests get the Not_Found_Response | 34.8 |
| Reviewer gets 403 for Status change and Invite creation, data unchanged | 34.9 |
| CTA removed: Feedback is Unlocated, readable, reattached, and the Pin persists after reload | 34.10, 28 |
| Production checks: HTTPS, ACAO for the Demo_Site origin, no ACAO for a foreign origin, `Secure` and `HttpOnly` Session cookie | 34.13 |
| Review_Workspace: handshake, sidebar entries, Pin to thread, thread to element, toggle, navigation, presets, Unlocated selection | 25.1 to 25.9 |
| Embed fallback with a page that sends `frame-ancestors 'none'` | 27.1, 27.2 |
| Keyboard traversal, focus ring visibility, axe scan, no horizontal scroll from 360 to 1920 px | 29.4, 29.5, 29.7 |
| Highlighter does not change host rectangles or scroll size | 11.3, 18.10 |
| Widget styles isolated from host CSS and vice versa | 10.9, 16.8 |

The widget MVP counts as complete only when criteria 34.1 to 34.10 and 34.13 pass in one run against the deployed domains (Req 34.14). The README documents Project creation, snippet install, Allowed_Origins setup and starting a review (Req 34.16).
