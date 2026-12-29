// Feature: feedback-improvements, Property 18: Pin numbers are stable under deletion
//
// For any set of Feedback on one Page created in some order, and for any subset deleted
// afterwards, every remaining Feedback keeps the `pinNumber` it had before the deletions, and
// the Pin numbers of all Feedback on the Page, deleted or not, are exactly 1 to N in creation
// order.
//
// **Validates: Requirements 13.8**
//
// Runs the real `createFeedback` and `deleteFeedback` against the in-memory repository, whose
// `nextPinNumber` reads every Feedback of the Page, Deleted_Items included, like the SQL
// `COALESCE(MAX(pinNumber), 0) + 1`. Creations and deletions are interleaved, so a Feedback
// created after a deletion is also checked, and a second Page checks that numbering is per Page.
import type { Anchor } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { memoryFeedbackRepo } from "../../../test/helpers/feedback-repo";
import { createFeedback, deleteFeedback, listPageFeedback } from "./feedback";

const projectId = "22222222-2222-4222-8222-222222222222";
const author = "11111111-1111-4111-8111-111111111111";
const owner = "33333333-3333-4333-8333-333333333333";
const site = "https://site.example.test";
const pageUrls = [`${site}/pricing`, `${site}/about`] as const;
const start = new Date("2026-01-01T00:00:00Z").getTime();

const anchor: Anchor = {
  version: 1,
  tagName: "button",
  selector: "#cta",
  stableAttributes: { id: "cta" },
  ariaLabel: null,
  textExcerpt: "Get started",
  relativeX: 0.5,
  relativeY: 0.25,
  viewportWidth: 1280,
  viewportHeight: 800,
};

type Op = { kind: "create"; page: 0 | 1 } | { kind: "delete"; pick: number; byOwner: boolean };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.constantFrom<0 | 1>(0, 1).map((page) => ({ kind: "create", page }) as Op),
  },
  {
    weight: 2,
    arbitrary: fc
      .record({ pick: fc.nat({ max: 1000 }), byOwner: fc.boolean() })
      .map(({ pick, byOwner }) => ({ kind: "delete", pick, byOwner }) as Op),
  },
);

describe("Property 18: Pin numbers are stable under deletion", () => {
  it("keeps every Pin number and numbers all Feedback 1 to N in creation order", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 30 }), async (ops) => {
        let tick = 0;
        const repo = memoryFeedbackRepo(
          [{ id: projectId, baseUrl: `${site}/`, allowedOrigins: [] }],
          { [author]: "Ann", [owner]: "Olga" },
          () => new Date(start + tick * 60_000),
        );
        // Created Feedback IDs per Page, in creation order.
        const created: [string[], string[]] = [[], []];
        const deleted = new Set<string>();
        // The Pin number each Feedback got when it was created.
        const pinAtCreation = new Map<string, number>();

        for (const op of ops) {
          tick += 1;
          if (op.kind === "create") {
            const dto = await createFeedback(
              repo,
              { userId: author, role: "Member", projectId },
              {
                pageUrl: pageUrls[op.page],
                title: `Feedback ${tick}`,
                body: "Body",
                category: "Bug",
                priority: "Medium",
                anchor,
              },
            );
            created[op.page].push(dto.id);
            pinAtCreation.set(dto.id, dto.pinNumber);
          } else {
            const all = [...created[0], ...created[1]];
            if (all.length === 0) continue;
            const id = all[op.pick % all.length]!;
            const actor = { userId: op.byOwner ? owner : author, archived: false };
            const at = new Date(start + tick * 60_000);
            if (deleted.has(id)) {
              await expect(deleteFeedback(repo, projectId, id, actor, at)).rejects.toMatchObject({
                status: 404,
              });
            } else {
              await deleteFeedback(repo, projectId, id, actor, at);
              deleted.add(id);
            }
          }

          for (const page of [0, 1] as const) {
            const ids = created[page];
            // Every Feedback of the Page, deleted or not, has Pin number = creation position.
            ids.forEach((id, index) => {
              const stored = repo.feedback.find((f) => f.id === id);
              expect(stored?.pinNumber).toBe(index + 1);
              expect(pinAtCreation.get(id)).toBe(index + 1);
            });
            const stored = repo.feedback
              .filter((f) => f.page.canonicalUrl === pageUrls[page])
              .map((f) => f.pinNumber)
              .sort((a, b) => a - b);
            expect(stored).toEqual(ids.map((_, i) => i + 1));

            // The Visible_Feedback read keeps the Pin numbers they had before any deletion.
            const visible = await listPageFeedback(repo, projectId, pageUrls[page], {
              userId: owner,
              role: "Owner",
            });
            expect(visible.map((f) => f.id)).toEqual(ids.filter((id) => !deleted.has(id)));
            for (const f of visible) expect(f.pinNumber).toBe(pinAtCreation.get(f.id));
          }
        }
      }),
      { numRuns: 150 },
    );
  });
});
