// Feature: annotation-tools, Property 22: Legacy readers see valid element Feedback
//
// For any Feedback created or edited through the new API, the DTO passes the mvp Widget's
// `asFeedback` check, its `anchor` passes `parseAnchorValue`, and the mvp FeedbackStore
// (unchanged code path) locates it at the Primary_Item's element when that element exists.
//
// **Validates: Requirements 11.3, 15.11, 16.15, 17.13, 19.9**
//
// The writes go through the real `POST` and `PATCH` route pipelines with a real Review_Token,
// against the in-memory Feedback repository: creation with or without `area` and `group`, then
// Markup edits, anchor-only reattaches and Status changes. The legacy reader is the mvp code as it
// ships today: the Widget's `createApiClient` (whose `listPageFeedback` runs every item through
// `asList(asFeedback)` and fails the whole list when one item fails) and the annotation package's
// `createFeedbackStore`, with the API reached through a `fetch` that hands each request to the
// same route handlers. The store's `resolve` looks Anchors up in a synthetic document that holds
// an element for some Primary_Items and for every Group_Item and Content_Anchor, so a store that
// read the new fields would place the Feedback somewhere else.
//
// Both mvp files are imported by relative path (as the shared arbitraries already are), because
// the DTO builder needs the web app's `@/` alias and Prisma imports, which the widget and
// annotation test configs cannot resolve.
import {
  CATEGORIES,
  STATUSES,
  parseAnchorValue,
  printAnchor,
  type Anchor,
  type AreaV1,
  type Category,
  type FeedbackDTO,
  type GroupV1,
  type Status,
} from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  createFeedbackStore,
  type FeedbackStore,
} from "../../../../../packages/annotation/src/feedback-store";
import { anchorArb } from "../../../../../packages/shared/test/arbitraries/anchor";
import { areaArb } from "../../../../../packages/shared/test/arbitraries/area";
import { groupItemArb } from "../../../../../packages/shared/test/arbitraries/group";
import { createApiClient } from "../../../../widget/src/api-client";
import {
  memoryFeedbackItemReader,
  memoryFeedbackRepo,
  type MemoryFeedbackRepo,
} from "../../../test/helpers/feedback-repo";
import { unlimitedRateLimiter } from "../../../test/helpers/rate-limiter";
import { MAX_BODY_BYTES } from "../http";
import type { RouteDeps, RouteHandler } from "../http";
import { issueReviewToken } from "../review-token";
import { feedbackCollectionRoutes, feedbackItemRoutes } from "../routes/feedback";

const secret = "legacy-readers-property-secret";
const appUrl = "https://app.example.test";
const projectId = "22222222-2222-4222-8222-222222222222";
const memberId = "11111111-1111-4111-8111-111111111111";
const site = "https://site.example.test";
const pageUrl = `${site}/pricing`;
const now = new Date("2026-06-01T12:00:00Z");

// ---------------------------------------------------------------------------------------------
// Generators

/** Groups of 1 or 2 Group_Items, so a request with a large Area per item stays under 64 KB. */
const groupArb: fc.Arbitrary<GroupV1> = fc
  .array(groupItemArb, { minLength: 1, maxLength: 2 })
  .map((items): GroupV1 => ({ version: 1, items }));

/** True when `body` fits the request size limit with room for `expectedMarkupVersion`. */
const fitsBodyLimit = (body: unknown): boolean =>
  new TextEncoder().encode(JSON.stringify(body)).length <= MAX_BODY_BYTES - 64;

type CreatePlan = {
  title: string;
  category: Category;
  anchor: Anchor;
  area: AreaV1 | undefined;
  group: GroupV1 | undefined;
};

/**
 * Creation bodies with or without `area` (which covers shape-only, Arrow-only and Content_Anchor
 * Areas) and with or without `group`, so element Feedback is mixed with the new kinds.
 */
const createPlanArb: fc.Arbitrary<CreatePlan> = fc
  .record({
    title: fc.string({ minLength: 1, maxLength: 30 }).filter((s) => s.trim() !== ""),
    category: fc.constantFrom(...CATEGORIES),
    anchor: anchorArb,
    area: fc.option(areaArb, { nil: undefined }),
    group: fc.option(groupArb, { nil: undefined }),
  })
  .filter((plan) => fitsBodyLimit(plan));

type Edit =
  | { kind: "markup"; anchor: Anchor; area: AreaV1 | null; group: GroupV1 | null | undefined }
  | { kind: "reattach"; anchor: Anchor }
  | { kind: "status"; status: Status };

const editArb: fc.Arbitrary<Edit> = fc.oneof(
  fc
    .record({
      kind: fc.constant("markup" as const),
      anchor: anchorArb,
      area: fc.option(areaArb, { nil: null }),
      // Absent keeps the stored Group_Items; `null` removes them.
      group: fc.option(fc.option(groupArb, { nil: null }), { nil: undefined }),
    })
    .filter((edit) => fitsBodyLimit(edit)),
  fc.record({ kind: fc.constant("reattach" as const), anchor: anchorArb }),
  fc.record({ kind: fc.constant("status" as const), status: fc.constantFrom(...STATUSES) }),
);

type FeedbackPlan = {
  create: CreatePlan;
  edits: Edit[];
  /** Whether the document holds an element for the final Primary_Item Anchor. */
  primaryExists: boolean;
};

const feedbackPlanArb: fc.Arbitrary<FeedbackPlan> = fc.record({
  create: createPlanArb,
  edits: fc.array(editArb, { maxLength: 3 }),
  primaryExists: fc.boolean(),
});

// ---------------------------------------------------------------------------------------------
// Harness

type Harness = {
  repo: MemoryFeedbackRepo;
  collection: { GET: RouteHandler; POST: RouteHandler };
  item: { GET: RouteHandler; PATCH: RouteHandler };
  token: string;
};

async function harness(): Promise<Harness> {
  const repo = memoryFeedbackRepo([{ id: projectId, baseUrl: `${site}/`, allowedOrigins: [] }], {
    [memberId]: "Mia Member",
  });
  const deps: Partial<RouteDeps> = {
    rateLimit: unlimitedRateLimiter,
    now: () => now,
    appUrl: () => appUrl,
    reviewTokenSecret: () => secret,
    readProjectOrigins: async (pid) =>
      pid === projectId ? { baseUrl: `${site}/`, allowedOrigins: [] } : null,
    readMembership: async (pid, uid) =>
      pid === projectId && uid === memberId
        ? { role: "MEMBER", project: { id: projectId, archivedAt: null } }
        : null,
    readResource: async (pid, kind, id) =>
      kind === "feedback" && repo.feedback.some((f) => f.id === id && f.page.projectId === pid),
    // The item guard of the feedback-improvements routes (Req 16.3).
    readItem: memoryFeedbackItemReader(repo),
    logError: () => undefined,
  };
  const { token } = await issueReviewToken(memberId, projectId, now, { secret });
  return {
    repo,
    collection: feedbackCollectionRoutes(repo, deps),
    item: feedbackItemRoutes(repo, deps),
    token,
  };
}

/** One request of the new client to a route handler; returns the status and the parsed body. */
async function send(
  h: Harness,
  handler: RouteHandler,
  method: "POST" | "PATCH",
  path: string,
  params: Record<string, string>,
  body: unknown,
): Promise<{ status: number; json: unknown }> {
  const res = await handler(
    new Request(`${appUrl}/api/projects/${projectId}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${h.token}`,
        origin: site,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve(params) },
  );
  return { status: res.status, json: await res.json() };
}

/**
 * The `fetch` the mvp Widget ApiClient uses: each request goes to the same route handlers. The
 * `Origin` header is the one a browser adds to the Widget's cross-origin request.
 */
function legacyFetch(h: Harness): typeof fetch {
  const collectionPath = `/api/projects/${projectId}/feedback`;
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const headers = new Headers(init?.headers);
    headers.set("origin", site);
    const request = new Request(url, {
      method: init?.method ?? "GET",
      headers,
      body: init?.body ?? null,
    });
    if (url.pathname !== collectionPath) {
      throw new Error(`unexpected legacy request ${request.method} ${url.pathname}`);
    }
    const handler = request.method === "GET" ? h.collection.GET : h.collection.POST;
    return handler(request, { params: Promise.resolve({ projectId }) });
  }) as typeof fetch;
}

function legacyClient(h: Harness) {
  return createApiClient({
    apiOrigin: appUrl,
    projectId,
    fetch: legacyFetch(h),
    getToken: () => h.token,
    onUnauthorized: () => undefined,
  });
}

/** Resolves when the store has left the `loading` state after `setPageUrl`. */
function settled<T>(store: FeedbackStore<T>): Promise<void> {
  if (store.loadState.kind !== "loading") return Promise.resolve();
  return new Promise((resolve) => {
    const off = store.subscribe(() => {
      if (store.loadState.kind !== "loading") {
        off();
        resolve();
      }
    });
  });
}

/** The Anchors of the new fields that a reader of `area` or `group` would use instead. */
function newFieldAnchors(dto: FeedbackDTO): Anchor[] {
  const anchors: Anchor[] = [];
  const area = dto.area as AreaV1 | null | undefined;
  for (const content of area?.contentAnchors ?? []) anchors.push(content.anchor);
  const group = dto.group as GroupV1 | null | undefined;
  for (const item of group?.items ?? []) {
    anchors.push(item.anchor);
    for (const content of item.area?.contentAnchors ?? []) anchors.push(content.anchor);
  }
  return anchors;
}

// ---------------------------------------------------------------------------------------------
// Property

describe("Property 22: Legacy readers see valid element Feedback", () => {
  it("the mvp ApiClient accepts every new DTO and the mvp FeedbackStore places it at its Anchor", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(feedbackPlanArb, { minLength: 1, maxLength: 4 }), async (plans) => {
        const h = await harness();
        const client = legacyClient(h);
        const latest = new Map<string, FeedbackDTO>();

        /** The mvp list read, run after every write: each DTO passes `asFeedback`. */
        const expectLegacyListMatches = async () => {
          const listed = await client.listPageFeedback(pageUrl);
          expect(listed.ok).toBe(true);
          if (!listed.ok) return;
          expect(new Map(listed.data.map((dto) => [dto.id, dto]))).toEqual(latest);
        };

        const ids: string[] = [];
        for (const plan of plans) {
          const { title, category, anchor, area, group } = plan.create;
          const created = await send(
            h,
            h.collection.POST,
            "POST",
            "/feedback",
            { projectId },
            {
              pageUrl,
              title,
              body: "Feedback body",
              category,
              priority: "Medium",
              anchor,
              ...(area !== undefined ? { area } : {}),
              ...(group !== undefined ? { group } : {}),
            },
          );
          expect(created.status).toBe(201);
          let dto = created.json as FeedbackDTO;
          latest.set(dto.id, dto);
          ids.push(dto.id);
          await expectLegacyListMatches();

          for (const edit of plan.edits) {
            const body =
              edit.kind === "status"
                ? { status: edit.status }
                : edit.kind === "reattach"
                  ? { anchor: edit.anchor }
                  : {
                      anchor: edit.anchor,
                      area: edit.area,
                      ...(edit.group !== undefined ? { group: edit.group } : {}),
                      expectedMarkupVersion: dto.markupVersion,
                    };
            const patched = await send(
              h,
              h.item.PATCH,
              "PATCH",
              `/feedback/${dto.id}`,
              { projectId, feedbackId: dto.id },
              body,
            );
            expect(patched.status).toBe(200);
            dto = patched.json as FeedbackDTO;
            latest.set(dto.id, dto);
            await expectLegacyListMatches();
          }
        }

        // The synthetic document: elements for the chosen Primary_Items and for every Anchor
        // in the new fields. Keys are printed Anchors, so key order in the JSON does not matter.
        const elements = new Map<string, { element: string }>();
        plans.forEach((plan, i) => {
          const dto = latest.get(ids[i] as string) as FeedbackDTO;
          for (const other of newFieldAnchors(dto)) {
            const key = printAnchor(other);
            if (!elements.has(key)) elements.set(key, { element: `new-field:${key}` });
          }
        });
        const primaryKeys = new Map<string, string>();
        plans.forEach((plan, i) => {
          const dto = latest.get(ids[i] as string) as FeedbackDTO;
          const parsed = parseAnchorValue(dto.anchor);
          expect(parsed.ok).toBe(true);
          if (!parsed.ok) return;
          const key = printAnchor(parsed.value);
          primaryKeys.set(dto.id, key);
          // Overwrites a new-field element with the same Anchor: it is the same element.
          if (plan.primaryExists) elements.set(key, { element: `primary:${key}` });
        });

        const store = createFeedbackStore<{ element: string }>({
          api: client,
          resolve: (a) => elements.get(printAnchor(a)) ?? null,
        });
        try {
          expect(store.setPageUrl(pageUrl)).toBe(true);
          await settled(store);

          expect(store.loadState).toEqual({ kind: "loaded" });
          const items = store.items();
          expect(items.map((item) => item.feedback.id).sort()).toEqual([...ids].sort());
          plans.forEach((plan, i) => {
            const id = ids[i] as string;
            const item = items.find((entry) => entry.feedback.id === id);
            const dto = latest.get(id) as FeedbackDTO;
            // Element Feedback at the Reference_Anchor: the parsed stored Anchor.
            expect(item?.feedback).toEqual(dto);
            const parsed = parseAnchorValue(dto.anchor);
            expect(item?.anchor).toEqual(parsed.ok ? parsed.value : "invalid anchor");
            const expected = elements.get(primaryKeys.get(id) as string) ?? null;
            if (plan.primaryExists) expect(expected).not.toBeNull();
            expect(item?.target ?? null).toBe(expected);
            expect(store.located.get(id) ?? null).toBe(expected);
          });
        } finally {
          store.destroy();
        }
      }),
      { numRuns: 100 },
    );
  });
});
