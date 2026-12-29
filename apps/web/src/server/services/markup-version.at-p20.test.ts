// Feature: annotation-tools, Property 20: Markup_Version follows a counter model
//
// For any sequence of Status changes, Replies, anchor-only reattaches and Markup `PATCH`es
// against an in-memory repository, `markupVersion` equals 1 plus the number of accepted requests
// that contained `anchor`, `area` or `group`. Status changes and Replies leave it unchanged.
//
// **Validates: Requirements 20.1, 20.3, 20.4**
//
// Each generated request goes through `PatchFeedbackInput` (as the route parses it) and then
// `patchFeedback`, or through `createReply`, against the in-memory Feedback repository. A model
// keeps the expected Markup_Version and Status, and predicts which requests are rejected: a
// request that would write, with an `expectedMarkupVersion` other than the stored one.
import { isContentEdit, PatchFeedbackInput, STATUSES } from "@pinpoint/shared";
import type { AreaV1, GroupV1, Status } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { anchorArb } from "../../../../../packages/shared/test/arbitraries/anchor";
import { areaArb } from "../../../../../packages/shared/test/arbitraries/area";
import { groupArb } from "../../../../../packages/shared/test/arbitraries/group";
import { memoryFeedbackRepo } from "../../../test/helpers/feedback-repo";
import { memoryReplyRepo } from "../../../test/helpers/reply-repo";
import { MarkupConflict } from "../errors";
import { patchFeedback } from "./feedback";
import type { FeedbackRow, TriagePatchRequest } from "./feedback";
import { createReply } from "./replies";

const authorId = "11111111-1111-4111-8111-111111111111";
const memberId = "44444444-4444-4444-8444-444444444444";
const projectId = "22222222-2222-4222-8222-222222222222";
const pageId = "33333333-3333-4333-8333-333333333333";
const feedbackId = "55555555-5555-4555-8555-555555555555";
const site = "https://site.example.test";
const viewer = { userId: memberId, role: "Member", archived: false } as const;

/**
 * Which `expectedMarkupVersion` a request sends, resolved against the stored version when it
 * runs: none, the stored one, or a stale one `offset` away from it.
 */
type VersionChoice = { kind: "none" } | { kind: "current" } | { kind: "stale"; offset: number };

const staleArb = fc
  .integer({ min: -5, max: 5 })
  .filter((offset) => offset !== 0)
  .map((offset): VersionChoice => ({ kind: "stale", offset }));
const sentVersionArb: fc.Arbitrary<VersionChoice> = fc.oneof(
  fc.constant<VersionChoice>({ kind: "current" }),
  staleArb,
);
const optionalVersionArb: fc.Arbitrary<VersionChoice> = fc.oneof(
  fc.constant<VersionChoice>({ kind: "none" }),
  sentVersionArb,
);

type Command =
  | { kind: "status"; status: Status; version: VersionChoice }
  | { kind: "reply"; body: string }
  | {
      kind: "reattach";
      anchor: TriagePatchRequest["anchor"];
      status: Status | undefined;
      version: VersionChoice;
    }
  | {
      kind: "markup";
      anchor: TriagePatchRequest["anchor"];
      markup: { area?: AreaV1 | null; group?: GroupV1 | null };
      status: Status | undefined;
      version: VersionChoice;
    };

const statusArb = fc.constantFrom(...STATUSES);
const optionalStatusArb = fc.option(statusArb, { nil: undefined, freq: 4 });

/** `area` and `group`, each absent, null or a value, with at least one present. */
const markupArb = fc
  .record(
    {
      area: fc.oneof(fc.constant(null), areaArb),
      group: fc.oneof(fc.constant(null), groupArb),
    },
    { requiredKeys: [] },
  )
  .filter((m) => m.area !== undefined || m.group !== undefined);

const commandArb: fc.Arbitrary<Command> = fc.oneof(
  fc.record({
    kind: fc.constant("status" as const),
    status: statusArb,
    version: optionalVersionArb,
  }),
  fc.record({
    kind: fc.constant("reply" as const),
    body: fc.string({ minLength: 1, maxLength: 40 }),
  }),
  fc.record({
    kind: fc.constant("reattach" as const),
    anchor: anchorArb,
    status: optionalStatusArb,
    version: optionalVersionArb,
  }),
  fc.record({
    kind: fc.constant("markup" as const),
    anchor: anchorArb,
    markup: markupArb,
    status: optionalStatusArb,
    // The schema requires `expectedMarkupVersion` with `area` or `group` (Req 20.5).
    version: sentVersionArb,
  }),
);

function resolveVersion(choice: VersionChoice, stored: number): number | undefined {
  if (choice.kind === "none") return undefined;
  if (choice.kind === "current") return stored;
  const shifted = stored + choice.offset;
  return shifted >= 1 ? shifted : stored + Math.abs(choice.offset);
}

/** The body as JSON, parsed by the same schema as the route. */
function parsedBody(body: Record<string, unknown>): TriagePatchRequest {
  const result = PatchFeedbackInput.safeParse(JSON.parse(JSON.stringify(body)));
  if (!result.success) throw new Error(`generated body is invalid: ${result.error.message}`);
  if (isContentEdit(result.data)) throw new Error("generated body is a content edit");
  return result.data;
}

const startRow: FeedbackRow = {
  id: feedbackId,
  pageId,
  authorId,
  title: "Hero spacing",
  body: "Too much padding.",
  category: "DESIGN",
  status: "OPEN",
  anchor: {
    version: 1,
    tagName: "section",
    selector: "#hero",
    stableAttributes: { id: "hero" },
    ariaLabel: null,
    textExcerpt: "Welcome",
    relativeX: 0.5,
    relativeY: 0.5,
    viewportWidth: 1280,
    viewportHeight: 800,
  },
  createdAt: new Date("2026-05-01T08:00:00Z"),
  resolvedAt: null,
  priority: "NONE",
  environment: null,
  pinNumber: 1,
  contentVersion: 1,
  editedAt: null,
  area: null,
  groupItems: null,
  // The column default of the annotation-tools migration (Req 20.1).
  markupVersion: 1,
  markupEditedAt: null,
  page: { projectId, canonicalUrl: `${site}/` },
  author: { name: "Ada Author" },
};

function markupFields(row: FeedbackRow) {
  const { anchor, area, groupItems, markupVersion, markupEditedAt } = row;
  return { anchor, area, groupItems, markupVersion, markupEditedAt };
}

describe("Property 20: Markup_Version follows a counter model", () => {
  it("markupVersion is 1 plus the accepted requests with anchor, area or group", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(commandArb, { minLength: 1, maxLength: 12 }), async (commands) => {
        const repo = memoryFeedbackRepo([
          { id: projectId, baseUrl: `${site}/`, allowedOrigins: [] },
        ]);
        repo.pages.push({ id: pageId, projectId, canonicalUrl: `${site}/` });
        repo.feedback.push(structuredClone(startRow));
        const replies = memoryReplyRepo([feedbackId]);

        let modelVersion = 1;
        let modelStatus: Status = "Open";
        let clock = Date.parse("2026-06-01T12:00:00Z");

        for (const command of commands) {
          clock += 1000;
          const now = new Date(clock);
          const before = structuredClone(repo.feedback[0] as FeedbackRow);
          const updatesBefore = repo.updates.length;

          if (command.kind === "reply") {
            await createReply(
              replies,
              { userId: memberId },
              feedbackId,
              { body: command.body },
              now,
            );
            // A Reply writes nothing on the Feedback (Req 20.4).
            expect(repo.feedback[0]).toEqual(before);
            expect(repo.updates).toHaveLength(updatesBefore);
            continue;
          }

          const expectedMarkupVersion = resolveVersion(command.version, modelVersion);
          const status = command.status;
          const raw: Record<string, unknown> = {};
          if (status !== undefined) raw.status = status;
          if (command.kind !== "status") raw.anchor = command.anchor;
          if (command.kind === "markup") Object.assign(raw, command.markup);
          if (expectedMarkupVersion !== undefined)
            raw.expectedMarkupVersion = expectedMarkupVersion;
          const input = parsedBody(raw);

          const hasMarkupKey = command.kind !== "status";
          const writes = hasMarkupKey || (status !== undefined && status !== modelStatus);
          const rejected =
            writes && expectedMarkupVersion !== undefined && expectedMarkupVersion !== modelVersion;

          const outcome = await patchFeedback(repo, projectId, feedbackId, input, now, viewer).then(
            (dto) => ({ ok: true as const, dto }),
            (error: unknown) => ({ ok: false as const, error }),
          );
          const after = repo.feedback[0] as FeedbackRow;

          if (rejected) {
            expect(outcome.ok).toBe(false);
            if (!outcome.ok) expect(outcome.error).toBeInstanceOf(MarkupConflict);
            expect(after).toEqual(before);
            continue;
          }

          expect(outcome.ok).toBe(true);
          if (!outcome.ok) return;
          if (status !== undefined) modelStatus = status;
          // Only an accepted request with `anchor`, `area` or `group` counts (Req 20.3).
          if (hasMarkupKey) modelVersion += 1;

          expect(after.markupVersion).toBe(modelVersion);
          expect(outcome.dto.markupVersion).toBe(modelVersion);
          expect(outcome.dto.status).toBe(modelStatus);
          if (!hasMarkupKey) {
            // A Status change leaves every Markup field alone (Req 20.4).
            expect(markupFields(after)).toEqual(markupFields(before));
          }
        }

        expect(repo.feedback[0]?.markupVersion).toBe(modelVersion);
      }),
      { numRuns: 100 },
    );
  });
});
