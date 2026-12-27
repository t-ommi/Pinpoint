// Unit tests for the Dashboard reads (Req 8.1, 8.3, 8.6, 13.7). The repository is an in-memory
// stand-in that returns what the database query would; the filtering and ordering under test
// are the real `selectUrgent`, `loadUrgent` and `loadStatusCounts`.
import type { Status } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import { URGENT_LIMIT, loadStatusCounts, loadUrgent, selectUrgent } from "./dashboard";
import type { DashboardRepo, UrgentCandidate } from "./dashboard";

const projectId = "22222222-2222-4222-8222-222222222222";

function candidate(n: number, overrides: Partial<UrgentCandidate> = {}): UrgentCandidate {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    title: `Feedback ${n}`,
    status: "Open",
    category: "Bug",
    priority: "Urgent",
    pageUrl: "https://site.example.test/pricing",
    authorName: "Ada",
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, n)),
    deletedAt: null,
    ...overrides,
  };
}

function repoWith(candidates: UrgentCandidate[], statuses: Status[] = []): DashboardRepo {
  return {
    listMemberProjects: async () => ({ projects: [], memberships: [] }),
    findProject: async () => null,
    listFeedbackStatuses: async () => statuses,
    listUrgentCandidates: async () => candidates,
  };
}

describe("selectUrgent", () => {
  it("keeps only non-deleted Urgent Feedback that is Open or In progress", () => {
    const keep = [candidate(1), candidate(2, { status: "In progress" })];
    const drop = [
      candidate(3, { status: "Resolved" }),
      candidate(4, { status: "Won't fix" }),
      candidate(5, { priority: "High" }),
      candidate(6, { priority: "None" }),
      candidate(7, { deletedAt: new Date("2026-02-01T00:00:00Z") }),
    ];
    const result = selectUrgent([...drop, ...keep]);
    expect(result.total).toBe(2);
    expect(result.items.map((i) => i.id)).toEqual([keep[1]!.id, keep[0]!.id]);
  });

  it("orders newest first and breaks createdAt ties by id descending", () => {
    const tie = new Date("2026-03-01T00:00:00Z");
    const a = candidate(1, { createdAt: tie });
    const b = candidate(2, { createdAt: tie });
    const older = candidate(3, { createdAt: new Date("2025-12-01T00:00:00Z") });
    expect(selectUrgent([a, older, b]).items.map((i) => i.id)).toEqual([b.id, a.id, older.id]);
  });

  it("limits items to 10 by default while total counts every match", () => {
    const all = Array.from({ length: 13 }, (_, i) => candidate(i + 1));
    const result = selectUrgent(all);
    expect(URGENT_LIMIT).toBe(10);
    expect(result.total).toBe(13);
    expect(result.items).toHaveLength(10);
    expect(result.items[0]!.id).toBe(all[12]!.id);
    expect(result.items[9]!.id).toBe(all[3]!.id);
  });

  it("returns the Req 8.2 fields without priority or deletedAt", () => {
    const [item] = selectUrgent([candidate(1)]).items;
    expect(item).toEqual({
      id: candidate(1).id,
      title: "Feedback 1",
      status: "Open",
      category: "Bug",
      pageUrl: "https://site.example.test/pricing",
      authorName: "Ada",
      createdAt: candidate(1).createdAt,
    });
  });

  it("returns an empty section when nothing matches", () => {
    expect(selectUrgent([candidate(1, { status: "Resolved" })])).toEqual({ total: 0, items: [] });
    expect(selectUrgent([])).toEqual({ total: 0, items: [] });
  });

  it("does not mutate its input", () => {
    const input = [candidate(1), candidate(2)];
    const copy = [...input];
    selectUrgent(input, 1);
    expect(input).toEqual(copy);
  });
});

describe("loadUrgent", () => {
  it("applies selectUrgent to the repository candidates with the given limit", async () => {
    const repo = repoWith([candidate(1), candidate(2), candidate(3, { deletedAt: new Date() })]);
    const result = await loadUrgent(repo, projectId, 1);
    expect(result.total).toBe(2);
    expect(result.items.map((i) => i.title)).toEqual(["Feedback 2"]);
  });

  it("reads the repository on every call (Req 8.6)", async () => {
    const stored = [candidate(1)];
    const repo = repoWith(stored);
    expect((await loadUrgent(repo, projectId)).total).toBe(1);
    stored.push(candidate(2));
    expect((await loadUrgent(repo, projectId)).total).toBe(2);
  });
});

describe("loadStatusCounts", () => {
  it("counts the Statuses the repository returns", async () => {
    const counts = await loadStatusCounts(repoWith([], ["Open", "Open", "Resolved"]), projectId);
    expect(counts.total).toBe(3);
    expect(counts.byStatus.Open).toBe(2);
    expect(counts.byStatus.Resolved).toBe(1);
  });
});
