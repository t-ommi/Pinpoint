// Feature: pinpoint-mvp, Property 8: Permission matrix follows the Role order
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  can,
  PERMISSIONS,
  ROLES,
  roleMeets,
  roleRank,
  type Operation,
  type Role,
} from "../src/index";

/** Independent model of the Role order: position in a list ordered lowest to highest (Req 6.12). */
const ORDER_LOW_TO_HIGH: readonly Role[] = ["Reviewer", "Member", "Owner"];
const modelRank = (r: Role): number => ORDER_LOW_TO_HIGH.indexOf(r);

/** Expected minimum Role per operation, written out from Requirements 6.1 to 6.3. */
const EXPECTED_MIN: Record<string, Role> = {
  // 6.1: every Role may view and create Feedback and Replies.
  "feedback.view": "Reviewer",
  "feedback.create": "Reviewer",
  "reply.view": "Reviewer",
  "reply.create": "Reviewer",
  // 6.2: Owners and Members may change Status.
  "feedback.status": "Member",
  // 6.3: Owner only for invites, role changes, membership removal, settings, archive.
  "invite.create": "Owner",
  "membership.changeRole": "Owner",
  "membership.remove": "Owner",
  "project.settings": "Owner",
  "project.archive": "Owner",
};

const roleArb = fc.constantFrom(...ROLES);
const opArb = fc.constantFrom(...(Object.keys(PERMISSIONS) as Operation[]));

describe("Property 8: permission matrix follows the Role order", () => {
  /** **Validates: Requirements 6.1, 6.2, 6.3, 6.11, 6.12** */
  it("can(r, op) holds exactly when r ranks at or above PERMISSIONS[op]", () => {
    fc.assert(
      fc.property(roleArb, opArb, (r, op) => {
        expect(can(r, op)).toBe(modelRank(r) >= modelRank(PERMISSIONS[op]));
      }),
      { numRuns: 200 },
    );
  });

  /** **Validates: Requirements 6.12** */
  it("roleRank agrees with the model order Owner > Member > Reviewer", () => {
    fc.assert(
      fc.property(roleArb, roleArb, (a, b) => {
        expect(Math.sign(roleRank(a) - roleRank(b))).toBe(Math.sign(modelRank(a) - modelRank(b)));
        expect(roleMeets(a, b)).toBe(modelRank(a) >= modelRank(b));
      }),
      { numRuns: 200 },
    );
  });

  /** **Validates: Requirements 6.12** */
  it("roleMeets is reflexive and transitive", () => {
    fc.assert(
      fc.property(roleArb, roleArb, roleArb, (a, b, c) => {
        expect(roleMeets(a, a)).toBe(true);
        if (roleMeets(a, b) && roleMeets(b, c)) {
          expect(roleMeets(a, c)).toBe(true);
        }
      }),
      { numRuns: 200 },
    );
  });

  /** **Validates: Requirements 6.1, 6.2, 6.3, 6.11** */
  it("operations from 6.1 to 6.3 have the expected minimum Role", () => {
    fc.assert(
      fc.property(fc.constantFrom(...Object.keys(EXPECTED_MIN)), roleArb, (op, r) => {
        expect(op in PERMISSIONS).toBe(true);
        const min = EXPECTED_MIN[op]!;
        expect(PERMISSIONS[op as Operation]).toBe(min);
        expect(can(r, op as Operation)).toBe(modelRank(r) >= modelRank(min));
      }),
      { numRuns: 200 },
    );
  });
});
