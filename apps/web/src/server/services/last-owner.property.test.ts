// Feature: pinpoint-mvp, Property 42: A Project always keeps an Owner
//
// For any set of Memberships with at least one Owner and any Role change or removal,
// `wouldLeaveNoOwner` is true exactly when applying the change leaves zero Owners; and applying
// only the changes it allows never produces a Project with zero Owners.
//
// **Validates: Requirements 23.4**
//
// The pure check is compared with an Owner-counting reference model. The route part runs random
// change and remove sequences through the real Membership routes and in-memory repository,
// signed in as a current Owner of the target Project, and checks the outcome of every step.
import { ROLES } from "@pinpoint/shared";
import type { ErrorResponse, Role } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { memoryMembershipRepo } from "../../../test/helpers/membership-repo";
import type { MemoryMember } from "../../../test/helpers/membership-repo";
import { toDbRole } from "../enum-map";
import type { RouteDeps } from "../http";
import { membershipRoutes } from "../routes/memberships";
import { applyMembershipChange, wouldLeaveNoOwner } from "./memberships";
import type { MembershipChange, MembershipRoleFact } from "./memberships";

const roleArb = fc.constantFrom<Role>(...ROLES);

/** Owners left after `change`, counted without `applyMembershipChange`. */
function ownersAfter(memberships: readonly MembershipRoleFact[], change: MembershipChange): number {
  let owners = 0;
  for (const m of memberships) {
    if (m.id !== change.membershipId) {
      if (m.role === "Owner") owners += 1;
    } else if (change.kind === "changeRole") {
      if (change.role === "Owner") owners += 1;
    }
    // A removed Membership contributes nothing.
  }
  return owners;
}

const changeArb = (ids: readonly string[]): fc.Arbitrary<MembershipChange> => {
  // Mostly target existing Memberships, sometimes an ID that is not in the list.
  const idArb = fc.oneof(
    { weight: 4, arbitrary: ids.length > 0 ? fc.constantFrom(...ids) : fc.constant("absent") },
    { weight: 1, arbitrary: fc.constant("absent") },
  );
  return fc.oneof(
    fc.record({ kind: fc.constant("remove" as const), membershipId: idArb }),
    fc.record({ kind: fc.constant("changeRole" as const), membershipId: idArb, role: roleArb }),
  );
};

const factsArb = fc
  .array(roleArb, { minLength: 0, maxLength: 8 })
  .map((roles) => roles.map((role, i) => ({ id: `m${i}`, role })));

describe("Property 42: A Project always keeps an Owner", () => {
  it("wouldLeaveNoOwner is true exactly when the change leaves zero Owners", () => {
    fc.assert(
      fc.property(
        factsArb.chain((facts) => fc.tuple(fc.constant(facts), changeArb(facts.map((f) => f.id)))),
        ([facts, change]) => {
          const expected = ownersAfter(facts, change) === 0;
          expect(wouldLeaveNoOwner(facts, change)).toBe(expected);
          // The decision agrees with the state applyMembershipChange produces.
          const after = applyMembershipChange(facts, change);
          expect(after.filter((m) => m.role === "Owner").length).toBe(ownersAfter(facts, change));
          // With at least one Owner before, an allowed change keeps at least one.
          if (facts.some((f) => f.role === "Owner") && !wouldLeaveNoOwner(facts, change)) {
            expect(after.some((m) => m.role === "Owner")).toBe(true);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  // -------------------------------------------------------------------------------------------
  // Through the routes

  const appUrl = "https://app.example.test";
  const projects = [
    "55555555-5555-4555-8555-555555555555",
    "66666666-6666-4666-8666-666666666666",
  ] as const;
  const uuid = (prefix: string, i: number) =>
    `${prefix}-aaaa-4aaa-8aaa-${i.toString(16).padStart(12, "0")}`;

  type Step = { project: 0 | 1; target: number; change: { remove: true } | { role: Role } };

  // Each Project starts with one guaranteed Owner plus random extra Memberships.
  const projectRolesArb = fc
    .array(roleArb, { minLength: 0, maxLength: 5 })
    .map((extra) => ["Owner" as Role, ...extra]);

  const stepArb: fc.Arbitrary<Step> = fc.record({
    project: fc.constantFrom<0 | 1>(0, 1),
    target: fc.nat({ max: 20 }),
    change: fc.oneof(
      fc.constant({ remove: true as const }),
      roleArb.map((role) => ({ role })),
    ),
  });

  it("route changes keep an Owner, reject with 409 unchanged, and apply allowed changes exactly", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.tuple(projectRolesArb, projectRolesArb),
        fc.array(stepArb, { minLength: 1, maxLength: 15 }),
        async (initialRoles, steps) => {
          const users: Record<string, { name: string; email: string }> = {};
          const initial: MemoryMember[] = [];
          let n = 0;
          projects.forEach((projectId, p) => {
            for (const role of initialRoles[p] ?? []) {
              const userId = uuid("11111111", n);
              users[userId] = { name: `User ${n}`, email: `u${n}@example.test` };
              initial.push({
                id: uuid("aaaaaaaa", n),
                projectId,
                userId,
                role: toDbRole(role),
                createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)),
              });
              n += 1;
            }
          });
          const repo = memoryMembershipRepo(projects, users);
          repo.memberships.push(...initial.map((m) => ({ ...m })));
          // Every Membership ID ever created per Project, so steps can name removed ones.
          const everIds = projects.map((pid) =>
            initial.filter((m) => m.projectId === pid).map((m) => m.id),
          );

          let sessionUser: string | null = null;
          const deps: Partial<RouteDeps> = {
            appUrl: () => appUrl,
            sessionUserId: async () => sessionUser,
            readMembership: async (pid, uid) => {
              const m = repo.memberships.find((x) => x.projectId === pid && x.userId === uid);
              return m === undefined
                ? null
                : { role: m.role, project: { id: pid, archivedAt: null } };
            },
            readResource: async (pid, kind, id) =>
              kind === "membership" &&
              repo.memberships.some((m) => m.id === id && m.projectId === pid),
            logError: () => undefined,
          };
          const routes = membershipRoutes(repo, deps);

          for (const step of steps) {
            const pid = projects[step.project];
            const ids = everIds[step.project] ?? [];
            const membershipId = ids[step.target % ids.length] ?? uuid("bbbbbbbb", 0);
            const before = repo.memberships.map((m) => ({ ...m }));
            const facts: MembershipRoleFact[] = before
              .filter((m) => m.projectId === pid)
              .map((m) => ({
                id: m.id,
                role: ROLES.find((r) => toDbRole(r) === m.role) as Role,
              }));

            // Sign in as a current Owner of the target Project, so the Role check passes.
            const actor = before.find((m) => m.projectId === pid && m.role === "OWNER");
            if (actor === undefined) throw new Error("invariant broken before step");
            sessionUser = actor.userId;

            const change: MembershipChange =
              "remove" in step.change
                ? { kind: "remove", membershipId }
                : { kind: "changeRole", membershipId, role: step.change.role };
            const url = `${appUrl}/api/projects/${pid}/memberships/${membershipId}`;
            const ctx = { params: Promise.resolve({ projectId: pid, membershipId }) };
            const res =
              change.kind === "remove"
                ? await routes.remove(new Request(url, { method: "DELETE" }), ctx)
                : await routes.changeRole(
                    new Request(url, {
                      method: "PATCH",
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify({ role: change.role }),
                    }),
                    ctx,
                  );

            const exists = facts.some((f) => f.id === membershipId);
            if (!exists) {
              expect(res.status).toBe(404);
              expect(repo.memberships).toEqual(before);
            } else if (ownersAfter(facts, change) === 0) {
              expect(res.status).toBe(409);
              expect(((await res.json()) as ErrorResponse).error.code).toBe("last_owner");
              expect(repo.memberships).toEqual(before);
            } else {
              expect(res.status).toBe(change.kind === "remove" ? 204 : 200);
              const expected =
                change.kind === "remove"
                  ? before.filter((m) => m.id !== membershipId)
                  : before.map((m) =>
                      m.id === membershipId ? { ...m, role: toDbRole(change.role) } : m,
                    );
              expect(repo.memberships).toEqual(expected);
            }

            for (const p of projects) {
              expect(repo.memberships.some((m) => m.projectId === p && m.role === "OWNER")).toBe(
                true,
              );
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
