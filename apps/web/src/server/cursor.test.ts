// Unit tests for list cursors (Req 17.4, 17.8).
import { describe, expect, it } from "vitest";
import { MAX_CURSOR_LENGTH, decodeCursor, encodeCursor } from "./cursor";

const secret = "cursor-test-secret";
const pid = "22222222-2222-4222-8222-222222222222";
const position = {
  createdAt: new Date("2026-01-01T00:00:00.123Z"),
  id: "33333333-3333-4333-8333-333333333333",
};

describe("cursor", () => {
  it("round-trips the position for the issuing Project", () => {
    const cursor = encodeCursor({ ...position, pid }, { secret });
    expect(decodeCursor(cursor, pid, { secret })).toEqual({ ok: true, value: position });
  });

  it("rejects the cursor for another Project", () => {
    const cursor = encodeCursor({ ...position, pid }, { secret });
    const other = "44444444-4444-4444-8444-444444444444";
    expect(decodeCursor(cursor, other, { secret })).toEqual({
      ok: false,
      error: { reason: "wrong_project" },
    });
  });

  it("rejects a cursor signed with another secret", () => {
    const cursor = encodeCursor({ ...position, pid }, { secret: "other" });
    expect(decodeCursor(cursor, pid, { secret }).ok).toBe(false);
  });

  it("rejects every single-character change", () => {
    const cursor = encodeCursor({ ...position, pid }, { secret });
    for (let i = 0; i < cursor.length; i++) {
      const replacement = cursor[i] === "A" ? "B" : "A";
      const changed = cursor.slice(0, i) + replacement + cursor.slice(i + 1);
      expect(decodeCursor(changed, pid, { secret }).ok).toBe(false);
    }
  });

  it.each(["", "abc", "a.b.c", "x".repeat(MAX_CURSOR_LENGTH + 1), "a+b.c/d"])(
    "rejects the malformed cursor %j",
    (cursor) => {
      expect(decodeCursor(cursor, pid, { secret }).ok).toBe(false);
    },
  );
});
