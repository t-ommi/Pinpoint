// Feature: feedback-improvements, Property 11: Access check order with deleted items
//
// **Validates: Requirements 10.10, 12.6, 13.5, 13.6, 14.5, 15.6, 16.3**
//
// `decideItemAccess` is checked against a reference model written independently of guard.ts:
// the first failed check in the order 401, Not_Found_Response, 403 (then 409 for writes on an
// archived Project). A Deleted_Item is a missing resource for every non-Owner, and for an Owner
// on every operation except the Owner read operations (Feedback read, both history endpoints,
// the deleted list). `requireItem` is then checked with recording readers against the same model.
import { ITEM_RULES, PERMISSIONS, ROLES } from "@pinpoint/shared";
import type { ItemOperation, Operation, Role } from "@pinpoint/shared";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { toDbRole } from "./enum-map";
import { ApiError } from "./errors";
import { accessError, decideItemAccess, requireItem } from "./guard";
import type { AccessDecision, ItemReaders, ItemRow, Principal } from "./guard";

const RUNS = { numRuns: 100 };

// ---------------------------------------------------------------------------------------------
// Reference model

const RANK: Record<Role, number> = { Reviewer: 1, Member: 2, Owner: 3 };

/** Who may perform each operation: a minimum Role (or none), and whether authors may. */
const RULES: Record<ItemOperation | Operation, { min: Role | null; author: boolean }> = {
  // Item operations (Req 16.1)
  "feedback.priority": { min: "Member", author: true },
  "feedback.edit": { min: null, author: true },
  "reply.edit": { min: null, author: true },
  "feedback.delete": { min: "Owner", author: true },
  "reply.delete": { min: "Owner", author: true },
  "feedback.history": { min: "Owner", author: true },
  "reply.history": { min: "Owner", author: true },
  // Role-only operations
  "feedback.view": { min: "Reviewer", author: false },
  "feedback.create": { min: "Reviewer", author: false },
  "feedback.reattach": { min: "Reviewer", author: false },
  "reply.view": { min: "Reviewer", author: false },
  "reply.create": { min: "Reviewer", author: false },
  "reviewToken.create": { min: "Reviewer", author: false },
  "feedback.status": { min: "Member", author: false },
  "invite.create": { min: "Owner", author: false },
  "invite.revoke": { min: "Owner", author: false },
  "invite.list": { min: "Owner", author: false },
  "membership.list": { min: "Owner", author: false },
  "membership.changeRole": { min: "Owner", author: false },
  "membership.remove": { min: "Owner", author: false },
  "project.settings": { min: "Owner", author: false },
  "project.archive": { min: "Owner", author: false },
  "deleted.view": { min: "Owner", author: false },
};

/** The operations whose routes let an Owner read a Deleted_Item (Req 12.6, 15.6). */
const OWNER_READS: ReadonlySet<string> = new Set([
  "feedback.view",
  "feedback.history",
  "reply.history",
  "deleted.view",
]);

type Facts = {
  authenticated: boolean;
  role: Role | null;
  exists: boolean;
  deleted: boolean;
  isAuthor: boolean;
  write: boolean;
  archived: boolean;
};

function model(
  f: Facts,
  op: ItemOperation | Operation,
  ownerReadsDeleted: boolean,
): AccessDecision {
  if (!f.authenticated) return "unauthorized";
  if (f.role === null || !f.exists) return "not_found";
  if (f.deleted && !(f.role === "Owner" && ownerReadsDeleted)) return "not_found";
  const rule = RULES[op];
  const permitted =
    (rule.min !== null && RANK[f.role] >= RANK[rule.min]) || (rule.author && f.isAuthor);
  if (!permitted) return "forbidden";
  if (f.write && f.archived) return "project_archived";
  return "allowed";
}

// ---------------------------------------------------------------------------------------------
// Arbitraries

const ALL_OPS = [
  ...(Object.keys(ITEM_RULES) as ItemOperation[]),
  ...(Object.keys(PERMISSIONS) as Operation[]),
];
const operation = fc.constantFrom<ItemOperation | Operation>(...ALL_OPS);
const roleOrNone = fc.option(fc.constantFrom<Role>(...ROLES), { nil: null });
const facts = fc.record<Facts>({
  authenticated: fc.boolean(),
  role: roleOrNone,
  exists: fc.boolean(),
  deleted: fc.boolean(),
  isAuthor: fc.boolean(),
  write: fc.boolean(),
  archived: fc.boolean(),
});

// ---------------------------------------------------------------------------------------------
// decideItemAccess

describe("Property 11: decideItemAccess", () => {
  it("covers every operation in the reference rules", () => {
    expect(new Set(ALL_OPS)).toEqual(new Set(Object.keys(RULES)));
  });

  it("returns the first failed check for every combination of facts and operations", () => {
    fc.assert(
      fc.property(facts, operation, fc.boolean(), (f, op, ownerReadsDeleted) => {
        expect(decideItemAccess(f, op, ownerReadsDeleted)).toBe(model(f, op, ownerReadsDeleted));
      }),
      RUNS,
    );
  });

  it("hides a deleted item from non-Owners and from Owners outside the Owner reads", () => {
    fc.assert(
      fc.property(facts, operation, (f, op) => {
        // Routes pass ownerReadsDeleted only for the Owner read operations.
        const ownerReadsDeleted = OWNER_READS.has(op);
        const d = { ...f, authenticated: true, exists: true, deleted: true };
        const decision = decideItemAccess(d, op, ownerReadsDeleted);
        if (d.role !== "Owner" || !ownerReadsDeleted) {
          expect(decision).toBe("not_found");
        } else {
          expect(decision).not.toBe("not_found");
        }
      }),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// requireItem with recording readers

const projectId = "22222222-2222-4222-8222-222222222222";
const userId = "11111111-1111-4111-8111-111111111111";
const otherUserId = "55555555-5555-4555-8555-555555555555";
const feedbackId = "44444444-4444-4444-8444-444444444444";
const replyId = "66666666-6666-4666-8666-666666666666";
const now = new Date("2026-01-01T00:00:00Z");

describe("Property 11: requireItem", () => {
  it("throws the first failed check and reads the item once, only for members", async () => {
    await fc.assert(
      fc.asyncProperty(
        roleOrNone,
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.constantFrom<"feedback" | "reply">("feedback", "reply"),
        operation,
        fc.boolean(),
        fc.constantFrom<Principal["via"]>("session", "review-token"),
        async (role, exists, deleted, isAuthor, write, archived, kind, op, ownerReads, via) => {
          const reads = { membership: 0, item: 0 };
          const row: ItemRow | null = exists
            ? { authorId: isAuthor ? userId : otherUserId, deletedAt: deleted ? now : null }
            : null;
          const readers: ItemReaders = {
            readMembership: async (pid, uid) => {
              reads.membership += 1;
              return pid === projectId && uid === userId && role !== null
                ? {
                    role: toDbRole(role),
                    project: { id: projectId, archivedAt: archived ? now : null },
                  }
                : null;
            },
            readItem: async () => {
              reads.item += 1;
              return row;
            },
          };
          const principal: Principal =
            via === "session" ? { userId, via } : { userId, via, tokenProjectId: projectId };
          const expected = model(
            { authenticated: true, role, exists, deleted, isAuthor, write, archived },
            op,
            ownerReads,
          );

          let outcome: "allowed" | ApiError;
          try {
            const ctx = await requireItem(
              principal,
              projectId,
              kind,
              kind === "reply" ? { feedbackId, replyId } : { feedbackId },
              op,
              { ownerReadsDeleted: ownerReads, write },
              readers,
            );
            expect(ctx).toEqual({ projectId, role, archived, isAuthor, deleted });
            outcome = "allowed";
          } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            outcome = err;
          }

          if (expected === "allowed") {
            expect(outcome).toBe("allowed");
          } else {
            const want = accessError(expected);
            expect(outcome).toBeInstanceOf(ApiError);
            expect((outcome as ApiError).status).toBe(want.status);
            expect((outcome as ApiError).code).toBe(want.code);
          }
          expect(reads.membership).toBe(1);
          expect(reads.item).toBe(role === null ? 0 : 1);
        },
      ),
      RUNS,
    );
  });
});
