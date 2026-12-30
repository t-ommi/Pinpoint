import { describe, expect, it } from "vitest";
import {
  PRIORITIES,
  PrioritySchema,
  priorityRank,
  SELECTABLE_PRIORITIES,
  SelectablePrioritySchema,
} from "../src/index";

describe("Priority enums", () => {
  it("lists the Priorities from lowest to highest", () => {
    expect(PRIORITIES).toEqual(["None", "Low", "Medium", "High", "Urgent"]);
  });

  it("lists every Priority except None as selectable", () => {
    expect(SELECTABLE_PRIORITIES).toEqual(["Low", "Medium", "High", "Urgent"]);
  });

  it("ranks None < Low < Medium < High < Urgent", () => {
    expect(priorityRank("None")).toBeLessThan(priorityRank("Low"));
    expect(priorityRank("Low")).toBeLessThan(priorityRank("Medium"));
    expect(priorityRank("Medium")).toBeLessThan(priorityRank("High"));
    expect(priorityRank("High")).toBeLessThan(priorityRank("Urgent"));
    expect(PRIORITIES.map(priorityRank)).toEqual([0, 1, 2, 3, 4]);
  });

  it("PrioritySchema accepts every Priority and rejects other values", () => {
    for (const p of PRIORITIES) expect(PrioritySchema.safeParse(p).success).toBe(true);
    for (const bad of ["urgent", "Critical", "", null, 3]) {
      expect(PrioritySchema.safeParse(bad).success).toBe(false);
    }
  });

  it("SelectablePrioritySchema rejects None", () => {
    expect(SelectablePrioritySchema.safeParse("None").success).toBe(false);
    for (const p of SELECTABLE_PRIORITIES) {
      expect(SelectablePrioritySchema.safeParse(p).success).toBe(true);
    }
  });
});
