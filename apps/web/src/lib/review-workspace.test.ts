// Basic Review_Workspace helper behavior (Req 24.5, 25.1, 25.2, 25.6, 27.2). Bridge and
// workspace tests are in task 14.14.
import { STATUSES, type FeedbackDTO } from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import {
  VIEWPORT_PRESETS,
  buildSidebarEntries,
  countOpen,
  fallbackUrl,
  initialFrameUrl,
} from "./review-workspace";

const BASE = "https://site.test/";

const feedback = (id: string, createdAt: string, status: FeedbackDTO["status"]): FeedbackDTO => ({
  id,
  projectId: "p",
  pageId: "page",
  canonicalUrl: "https://site.test/pricing",
  authorId: "a",
  authorName: "Ada",
  title: `Title ${id}`,
  body: "Body",
  category: "Bug",
  status,
  anchor: null,
  createdAt,
  resolvedAt: null,
  priority: "None",
  environment: null,
  pinNumber: 1,
  contentVersion: 1,
  editedAt: null,
});

describe("initialFrameUrl", () => {
  it("uses the Base_URL without a page parameter", () => {
    expect(initialFrameUrl(null, BASE, [])).toBe(BASE);
    expect(initialFrameUrl("", BASE, [])).toBe(BASE);
  });

  it("uses the canonical page URL on an allowed origin", () => {
    expect(initialFrameUrl("https://SITE.test/pricing?utm_source=x#top", BASE, [])).toBe(
      "https://site.test/pricing",
    );
    expect(initialFrameUrl("https://staging.test/a", BASE, ["https://staging.test"])).toBe(
      "https://staging.test/a",
    );
  });

  it("falls back to the Base_URL for other origins and invalid URLs", () => {
    expect(initialFrameUrl("https://evil.test/", BASE, [])).toBe(BASE);
    expect(initialFrameUrl("javascript:alert(1)", BASE, [])).toBe(BASE);
    expect(initialFrameUrl("not a url", BASE, [])).toBe(BASE);
  });
});

describe("buildSidebarEntries", () => {
  const items = [
    feedback("b", "2026-01-02T00:00:00.000Z", "Open"),
    feedback("a", "2026-01-01T00:00:00.000Z", "Resolved"),
  ];

  it("numbers by creation order before the Widget reports", () => {
    const entries = buildSidebarEntries(items, null);
    expect(entries.map((e) => [e.feedback.id, e.pinNumber, e.located])).toEqual([
      ["a", 1, null],
      ["b", 2, null],
    ]);
  });

  it("uses the Widget's Pin numbers and located state", () => {
    const entries = buildSidebarEntries(items, [
      { id: "a", pinNumber: 1, located: false },
      { id: "b", pinNumber: 2, located: true },
    ]);
    expect(entries.map((e) => [e.feedback.id, e.located])).toEqual([
      ["a", false],
      ["b", true],
    ]);
  });

  it("adds moved and per-item unlocated state from feedback.markupState", () => {
    const entries = buildSidebarEntries(
      items,
      [
        { id: "a", pinNumber: 1, located: false },
        { id: "b", pinNumber: 2, located: true },
      ],
      [
        { id: "a", moved: false, groupItems: [{ located: false }] },
        { id: "b", moved: true, groupItems: [{ located: true }, { located: false }] },
      ],
    );
    // Unlocated_Feedback ("a") uses the whole-Feedback reattach, so it lists no items.
    expect(entries.map((e) => [e.feedback.id, e.moved, e.unlocatedItems])).toEqual([
      ["a", false, []],
      ["b", true, [2]],
    ]);
  });
});

describe("toolbar and fallback helpers", () => {
  it("counts Open Feedback only", () => {
    expect(countOpen([{ status: "Open" }, { status: STATUSES[1] }, { status: "Open" }])).toBe(2);
    expect(countOpen([])).toBe(0);
  });

  it("opens the last loaded URL, else the Base_URL", () => {
    expect(fallbackUrl("https://site.test/a", BASE)).toBe("https://site.test/a");
    expect(fallbackUrl(null, BASE)).toBe(BASE);
  });

  it("offers 1280, 768 and 375 pixel presets", () => {
    expect(VIEWPORT_PRESETS.map((p) => p.width).filter((w) => w !== null)).toEqual([
      1280, 768, 375,
    ]);
  });
});
