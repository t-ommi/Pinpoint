import { CATEGORIES, PRIORITIES, ROLES, STATUSES } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import {
  Category as DbCategory,
  Priority as DbPriority,
  Role as DbRole,
  Status as DbStatus,
} from "../generated/prisma/enums";
import {
  fromDbCategory,
  fromDbPriority,
  fromDbRole,
  fromDbStatus,
  toDbCategory,
  toDbPriority,
  toDbRole,
  toDbStatus,
} from "./enum-map";

describe("enum-map", () => {
  it("round trips every shared Role, Status, Category and Priority through the Prisma key", () => {
    for (const r of ROLES) expect(fromDbRole(toDbRole(r))).toBe(r);
    for (const s of STATUSES) expect(fromDbStatus(toDbStatus(s))).toBe(s);
    for (const c of CATEGORIES) expect(fromDbCategory(toDbCategory(c))).toBe(c);
    for (const p of PRIORITIES) expect(fromDbPriority(toDbPriority(p))).toBe(p);
  });

  it("maps shared values onto every Prisma key exactly once", () => {
    expect(ROLES.map(toDbRole).sort()).toEqual(Object.values(DbRole).sort());
    expect(STATUSES.map(toDbStatus).sort()).toEqual(Object.values(DbStatus).sort());
    expect(CATEGORIES.map(toDbCategory).sort()).toEqual(Object.values(DbCategory).sort());
    expect(PRIORITIES.map(toDbPriority).sort()).toEqual(Object.values(DbPriority).sort());
  });

  it("maps every Prisma key back to a shared value", () => {
    for (const k of Object.values(DbStatus)) expect(STATUSES).toContain(fromDbStatus(k));
    for (const k of Object.values(DbRole)) expect(ROLES).toContain(fromDbRole(k));
    for (const k of Object.values(DbCategory)) expect(CATEGORIES).toContain(fromDbCategory(k));
    for (const k of Object.values(DbPriority)) expect(PRIORITIES).toContain(fromDbPriority(k));
  });

  it("maps None to the NONE key used as the column default", () => {
    expect(toDbPriority("None")).toBe(DbPriority.NONE);
    expect(fromDbPriority(DbPriority.URGENT)).toBe("Urgent");
  });
});
