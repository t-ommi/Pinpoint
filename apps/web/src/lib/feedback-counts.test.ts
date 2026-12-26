import { STATUSES } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import { countByStatus } from "./feedback-counts";

describe("countByStatus", () => {
  it("gives zero for every Status of an empty list", () => {
    const counts = countByStatus([]);
    expect(counts.total).toBe(0);
    for (const status of STATUSES) expect(counts.byStatus[status]).toBe(0);
  });

  it("counts each Status and a total equal to their sum", () => {
    const [open, inProgress, resolved] = STATUSES;
    const counts = countByStatus([
      { status: open },
      { status: open },
      { status: inProgress },
      { status: resolved },
    ]);
    expect(counts.byStatus).toEqual({ [open]: 2, [inProgress]: 1, [resolved]: 1 });
    expect(counts.total).toBe(4);
  });
});
