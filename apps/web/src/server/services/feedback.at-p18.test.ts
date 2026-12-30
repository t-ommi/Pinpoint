// Feature: annotation-tools, Property 18: Requests without new fields behave as before
//
// For any valid mvp `POST` or `PATCH` body (no `area`, `group` or `expectedMarkupVersion`), the
// new service produces the same stored mvp columns and the same response fields as the mvp
// service model, with `area` null. The one exception is that an `anchor` `PATCH` also clears
// `area` and increases `markupVersion`.
//
// **Validates: Requirements 6.2, 6.7, 10.5, 11.5, 16.14**
//
// Both halves run the real `defineRoute` pipeline (body schema, Permission_Guard, service) with a
// real Review_Token against the in-memory Feedback repository, whose `updateFeedback` models the
// Prisma `WHERE` and Markup rules. The expected results come from a small mvp model written here
// from the pinpoint-mvp rules (Status transition Req 20.1 to 20.4, 20.8; reattach Req 28.5; role
// minimums Member for `status`, Reviewer for `anchor` only), not from the new service code.
import {
  CATEGORIES,
  FeedbackBodySchema,
  FeedbackTitleSchema,
  ROLES,
  STATUSES,
  normalizePageUrl,
  parseAnchorValue,
  roleMeets,
} from "@pinpoint/shared";
import type {
  Anchor,
  Category,
  FeedbackDTO,
  Role,
  SelectablePriority,
  Status,
} from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { anchorArb } from "../../../../../packages/shared/test/arbitraries/anchor";
import { areaArb } from "../../../../../packages/shared/test/arbitraries/area";
import { groupArb } from "../../../../../packages/shared/test/arbitraries/group";
import { memoryFeedbackItemReader, memoryFeedbackRepo } from "../../../test/helpers/feedback-repo";
import { unlimitedRateLimiter } from "../../../test/helpers/rate-limiter";
import { toDbCategory, toDbPriority, toDbRole, toDbStatus } from "../enum-map";
import type { RouteDeps } from "../http";
import { issueReviewToken } from "../review-token";
import { feedbackCollectionRoutes, feedbackItemRoutes } from "../routes/feedback";
import { toFeedbackDTO } from "./feedback";
import type { FeedbackRow } from "./feedback";

const secret = "annotation-tools-p18-secret";
const appUrl = "https://app.example.test";
const projectId = "22222222-2222-4222-8222-222222222222";
const pageId = "33333333-3333-4333-8333-333333333333";
const viewerId = "11111111-1111-4111-8111-111111111111";
const site = "https://site.example.test";
const now = new Date("2026-06-01T12:00:00Z");

/** The DTO fields of `pinpoint-mvp`, which existing clients rely on (Req 6.7). */
const MVP_DTO_KEYS = [
  "id",
  "projectId",
  "pageId",
  "canonicalUrl",
  "authorId",
  "authorName",
  "title",
  "body",
  "category",
  "status",
  "anchor",
  "createdAt",
  "resolvedAt",
  // feedback-improvements fields (Req 2.6, 5, 11.5, 13.8).
  "priority",
  "environment",
  "pinNumber",
  "contentVersion",
  "editedAt",
] as const;
type MvpFields = Pick<FeedbackDTO, (typeof MVP_DTO_KEYS)[number]>;

/** The fields this spec adds to every Feedback response (Req 6.5, 16.14, 17.10, 20.2). */
const NEW_DTO_KEYS = ["area", "group", "markupVersion", "markupEditedAt", "canEditMarkup"];

/**
 * The columns of the insert without Markup, with no `area` or `groupItems` key (Req 6.2, 16.14),
 * plus the feedback-improvements columns (Priority, Environment_Snapshot, Pin number).
 */
const MVP_RECORD_KEYS = [
  "pageId",
  "authorId",
  "title",
  "body",
  "category",
  "status",
  "resolvedAt",
  "priority",
  "anchor",
  "environment",
  "pinNumber",
];

function mvpFieldsOf(dto: FeedbackDTO): MvpFields {
  return Object.fromEntries(MVP_DTO_KEYS.map((key) => [key, dto[key]])) as MvpFields;
}

/** The value a JSON client receives, so `-0` and similar values compare as on the wire. */
function wire<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** The Anchor the API stores for `anchor` sent as JSON. */
function parsedWireAnchor(anchor: Anchor): Anchor {
  const parsed = parseAnchorValue(wire(anchor));
  if (!parsed.ok) throw new Error("anchorArb produced an invalid Anchor");
  return parsed.value;
}

function routeDeps(role: Role, repo: ReturnType<typeof memoryFeedbackRepo>): Partial<RouteDeps> {
  return {
    rateLimit: unlimitedRateLimiter,
    now: () => now,
    appUrl: () => appUrl,
    reviewTokenSecret: () => secret,
    readProjectOrigins: async (pid) =>
      pid === projectId ? { baseUrl: `${site}/`, allowedOrigins: [site] } : null,
    readMembership: async (pid, uid) =>
      pid === projectId && uid === viewerId
        ? { role: toDbRole(role), project: { id: projectId, archivedAt: null } }
        : null,
    readResource: async (pid, kind, id) =>
      kind === "feedback" && repo.feedback.some((f) => f.id === id && f.page.projectId === pid),
    // The item guard of the feedback-improvements routes (Req 16.3).
    readItem: memoryFeedbackItemReader(repo),
    logError: () => undefined,
  };
}

async function send(
  handler: (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>,
  method: "POST" | "PATCH",
  path: string,
  params: Record<string, string>,
  body: unknown,
): Promise<Response> {
  const { token } = await issueReviewToken(viewerId, projectId, now, { secret });
  return handler(
    new Request(`${appUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        origin: site,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve(params) },
  );
}

// ---------------------------------------------------------------------------------------------
// Generators

/** Text the mvp title and body schemas accept, possibly with surrounding whitespace. */
const textArb = (max: number) =>
  fc
    .tuple(fc.constantFrom("", " ", "\t", "\n "), fc.string({ minLength: 1, maxLength: max }))
    .map(([pad, s]) => `${pad}${s}${pad}`)
    .filter((s) => s.trim().length > 0 && s.trim().length <= max);

/** A valid mvp create body: no `area` and no `group`; mvp author keys may appear and are dropped. */
const mvpCreateBodyArb = fc.record(
  {
    pageUrl: fc.constantFrom(
      `${site}/`,
      `${site}/pricing?utm_source=x#top`,
      `${site}/a/b?b=2&a=1`,
      `HTTPS://SITE.example.test:443/docs/`,
    ),
    title: textArb(40),
    body: textArb(80),
    category: fc.constantFrom<Category>(...CATEGORIES),
    // Required, never None (feedback-improvements Req 5.6).
    priority: fc.constantFrom<SelectablePriority>("Low", "Medium", "High", "Urgent"),
    anchor: anchorArb,
    authorId: fc.uuid(),
    author: fc.record({ id: fc.uuid(), name: fc.string({ maxLength: 10 }) }),
  },
  { requiredKeys: ["pageUrl", "title", "body", "category", "priority", "anchor"] },
);

const dateArb = fc.date({
  min: new Date("2025-01-01T00:00:00Z"),
  max: new Date("2026-05-31T00:00:00Z"),
  noInvalidDate: true,
});

/**
 * Stored Feedback in any Status, with or without Markup from earlier writes, so an anchor-only
 * `PATCH` meets rows that have an Area and Group_Items to keep or clear.
 */
const storedRowArb: fc.Arbitrary<FeedbackRow> = fc
  .record({
    id: fc.uuid({ version: 4 }),
    isAuthor: fc.boolean(),
    otherAuthorId: fc.uuid({ version: 4 }).filter((id) => id !== viewerId),
    authorName: fc.string({ maxLength: 20 }),
    title: fc.string({ minLength: 1, maxLength: 40 }),
    body: fc.string({ minLength: 1, maxLength: 80 }),
    category: fc.constantFrom(...CATEGORIES),
    status: fc.constantFrom(...STATUSES),
    createdAt: dateArb,
    resolvedAt: dateArb,
    anchor: anchorArb,
    area: fc.option(areaArb, { nil: null }),
    groupItems: fc.option(groupArb, { nil: null }),
    markupVersion: fc.integer({ min: 1, max: 1000 }),
    markupEditedAt: fc.option(dateArb, { nil: null }),
  })
  .map((f): FeedbackRow => ({
    id: f.id,
    pageId,
    authorId: f.isAuthor ? viewerId : f.otherAuthorId,
    title: f.title,
    body: f.body,
    category: toDbCategory(f.category),
    status: toDbStatus(f.status),
    anchor: f.anchor,
    createdAt: f.createdAt,
    resolvedAt: f.status === "Resolved" ? f.resolvedAt : null,
    priority: "NONE",
    environment: null,
    pinNumber: 1,
    contentVersion: 1,
    editedAt: null,
    area: f.area,
    groupItems: f.groupItems,
    markupVersion: f.markupVersion,
    markupEditedAt: f.markupEditedAt,
    page: { projectId, canonicalUrl: `${site}/pricing` },
    author: { name: f.authorName },
  }));

type MvpPatchBody = { status?: Status; anchor?: Anchor };

/** Every mvp `PATCH` shape: `status`, `anchor`, or both (pinpoint-mvp Req 20.5, 28.5). */
const mvpPatchBodyArb: fc.Arbitrary<MvpPatchBody> = fc.oneof(
  fc.record({ status: fc.constantFrom<Status>(...STATUSES) }),
  fc.record({ anchor: anchorArb }),
  fc.record({ status: fc.constantFrom<Status>(...STATUSES), anchor: anchorArb }),
);

const roleArb = fc.constantFrom<Role>(...ROLES);

// ---------------------------------------------------------------------------------------------
// The mvp model

type MvpPatchResult = { status: 403 } | { status: 200; fields: MvpFields };

/** The mvp result of `body` on `before` for a caller with `role`. */
function mvpPatchModel(before: FeedbackDTO, body: MvpPatchBody, role: Role): MvpPatchResult {
  const min: Role = body.status !== undefined ? "Member" : "Reviewer";
  if (!roleMeets(role, min)) return { status: 403 };
  const fields = mvpFieldsOf(before);
  if (body.status !== undefined && body.status !== fields.status) {
    fields.status = body.status;
    fields.resolvedAt = body.status === "Resolved" ? now.toISOString() : null;
  }
  if (body.anchor !== undefined) fields.anchor = parsedWireAnchor(body.anchor);
  return { status: 200, fields };
}

// ---------------------------------------------------------------------------------------------

describe("Property 18: Requests without new fields behave as before", () => {
  it("POST without area or group stores the mvp record and returns the mvp fields", async () => {
    await fc.assert(
      fc.asyncProperty(roleArb, mvpCreateBodyArb, async (role, input) => {
        const repo = memoryFeedbackRepo(
          [{ id: projectId, baseUrl: `${site}/`, allowedOrigins: [site] }],
          { [viewerId]: "Viewer" },
          () => now,
        );
        const { POST } = feedbackCollectionRoutes(repo, routeDeps(role, repo));
        const res = await send(
          POST,
          "POST",
          `/api/projects/${projectId}/feedback`,
          { projectId },
          input,
        );

        expect(res.status).toBe(201);
        const canonical = normalizePageUrl(input.pageUrl);
        expect(canonical.ok).toBe(true);
        if (!canonical.ok) return;
        expect(repo.pages).toHaveLength(1);
        const page = repo.pages[0]!;
        expect(page.canonicalUrl).toBe(canonical.value);

        // The repository got exactly the mvp record: no `area` or `groupItems` key (Req 6.2).
        const anchor = parsedWireAnchor(input.anchor);
        const title = FeedbackTitleSchema.parse(input.title);
        const body = FeedbackBodySchema.parse(input.body);
        expect(repo.created).toHaveLength(1);
        const record = repo.created[0]!;
        expect(Object.keys(record).sort()).toEqual([...MVP_RECORD_KEYS].sort());
        expect(record).toEqual({
          pageId: page.id,
          authorId: viewerId,
          title,
          body,
          category: toDbCategory(input.category),
          status: "OPEN",
          resolvedAt: null,
          priority: toDbPriority(input.priority),
          anchor,
          environment: null,
          pinNumber: 1,
        });

        // The stored row has the new columns at their migration defaults.
        expect(repo.feedback).toHaveLength(1);
        const stored = repo.feedback[0]!;
        expect(stored.area).toBeNull();
        expect(stored.groupItems).toBeNull();
        expect(stored.markupVersion).toBe(1);
        expect(stored.markupEditedAt).toBeNull();

        // The response keeps every mvp field and only adds the new ones (Req 6.7).
        const dto = (await res.json()) as FeedbackDTO;
        expect(Object.keys(dto).sort()).toEqual([...MVP_DTO_KEYS, ...NEW_DTO_KEYS].sort());
        expect(mvpFieldsOf(dto)).toEqual(
          wire<MvpFields>({
            id: stored.id,
            projectId,
            pageId: page.id,
            canonicalUrl: canonical.value,
            authorId: viewerId,
            authorName: "Viewer",
            title,
            body,
            category: input.category,
            status: "Open",
            anchor,
            createdAt: now.toISOString(),
            resolvedAt: null,
            priority: input.priority,
            environment: null,
            pinNumber: 1,
            contentVersion: 1,
            editedAt: null,
          }),
        );
        expect(dto.area).toBeNull();
        expect(dto.group).toBeNull();
        expect(dto.markupVersion).toBe(1);
        expect(dto.markupEditedAt).toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it("PATCH without area, group or expectedMarkupVersion follows the mvp model", async () => {
    await fc.assert(
      fc.asyncProperty(roleArb, storedRowArb, mvpPatchBodyArb, async (role, row, body) => {
        const repo = memoryFeedbackRepo([
          { id: projectId, baseUrl: `${site}/`, allowedOrigins: [site] },
        ]);
        repo.pages.push({ id: pageId, projectId, canonicalUrl: row.page.canonicalUrl });
        repo.feedback.push(row);
        const before = structuredClone(row);
        const viewer = { userId: viewerId, role };
        const beforeDto = toFeedbackDTO(before, viewer);
        const expected = mvpPatchModel(beforeDto, body, role);

        const { PATCH } = feedbackItemRoutes(repo, routeDeps(role, repo));
        const res = await send(
          PATCH,
          "PATCH",
          `/api/projects/${projectId}/feedback/${row.id}`,
          { projectId, feedbackId: row.id },
          body,
        );

        expect(res.status).toBe(expected.status);
        // No write ever carries a Markup_Version condition or a Markup field other than the
        // Anchor, so mvp clients keep the mvp `WHERE` (Req 20.8).
        for (const call of repo.updates) {
          expect(call).not.toHaveProperty("expectedMarkupVersion");
          for (const key of Object.keys(call.update)) expect(["status", "anchor"]).toContain(key);
        }

        if (expected.status === 403) {
          // The mvp error shape, and nothing changed.
          expect(await res.json()).toEqual({
            error: { code: "forbidden", message: "You do not have permission to do this." },
          });
          expect(repo.updates).toHaveLength(0);
          expect(repo.feedback).toEqual([before]);
          return;
        }

        // Stored mvp columns match the model.
        expect(repo.feedback).toHaveLength(1);
        const stored = repo.feedback[0]!;
        expect(wire(mvpFieldsOf(toFeedbackDTO(stored, viewer)))).toEqual(wire(expected.fields));

        // The new columns: an Anchor write clears `area`, keeps the Group_Items and increases
        // the Markup_Version (Req 10.5, 20.3); a Status-only write leaves all of them (Req 20.4).
        const anchorWritten = body.anchor !== undefined;
        expect(stored.area).toEqual(anchorWritten ? null : before.area);
        expect(stored.groupItems).toEqual(before.groupItems);
        expect(stored.markupVersion).toBe(before.markupVersion + (anchorWritten ? 1 : 0));
        expect(stored.markupEditedAt).toEqual(before.markupEditedAt);

        // The response has the mvp fields of the model plus the new fields of the stored row.
        const dto = (await res.json()) as FeedbackDTO;
        expect(Object.keys(dto).sort()).toEqual([...MVP_DTO_KEYS, ...NEW_DTO_KEYS].sort());
        expect(mvpFieldsOf(dto)).toEqual(wire(expected.fields));
        expect(dto).toEqual(wire(toFeedbackDTO(stored, viewer)));
      }),
      { numRuns: 100 },
    );
  });
});
