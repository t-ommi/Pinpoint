import { CATEGORIES, ROLES, STATUSES } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import {
  Category as DbCategory,
  Role as DbRole,
  Status as DbStatus,
} from "../generated/prisma/enums";
import {
  fromDbCategory,
  fromDbRole,
  fromDbStatus,
  toDbCategory,
  toDbRole,
  toDbStatus,
} from "./enum-map";

describe("enum-map", () => {
  it("round trips every shared Role, Status and Category through the Prisma key", () => {
    for (const r of ROLES) expect(fromDbRole(toDbRole(r))).toBe(r);
    for (const s of STATUSES) expect(fromDbStatus(toDbStatus(s))).toBe(s);
    for (const c of CATEGORIES) expect(fromDbCategory(toDbCategory(c))).toBe(c);
  });

  it("maps shared values onto every Prisma key exactly once", () => {
    expect(ROLES.map(toDbRole).sort()).toEqual(Object.values(DbRole).sort());
    expect(STATUSES.map(toDbStatus).sort()).toEqual(Object.values(DbStatus).sort());
    expect(CATEGORIES.map(toDbCategory).sort()).toEqual(Object.values(DbCategory).sort());
  });

  it("maps every Prisma key back to a shared value", () => {
    for (const k of Object.values(DbStatus)) expect(STATUSES).toContain(fromDbStatus(k));
    for (const k of Object.values(DbRole)) expect(ROLES).toContain(fromDbRole(k));
    for (const k of Object.values(DbCategory)) expect(CATEGORIES).toContain(fromDbCategory(k));
  });
});
