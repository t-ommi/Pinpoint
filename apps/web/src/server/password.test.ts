import { hash as argon2Hash } from "@node-rs/argon2";
import bcrypt from "bcryptjs";
import { describe, expect, it } from "vitest";
import { hashPassword, isArgon2Hash, verifyPassword } from "./password";

describe("password hashing", () => {
  it("stores an argon2id hash that differs from the password and verifies it", async () => {
    const stored = await hashPassword("correct horse battery");
    expect(stored).not.toContain("correct horse battery");
    expect(stored.startsWith("$argon2id$")).toBe(true);
    expect(await verifyPassword(stored, "correct horse battery")).toBe(true);
    expect(await verifyPassword(stored, "wrong horse battery")).toBe(false);
  });

  it("verifies hashes written by the seed (argon2id defaults)", async () => {
    const seeded = await argon2Hash("pinpoint-dev-password");
    expect(isArgon2Hash(seeded)).toBe(true);
    expect(await verifyPassword(seeded, "pinpoint-dev-password")).toBe(true);
  });

  it("verifies bcrypt hashes from the fallback path", async () => {
    const stored = await bcrypt.hash("fallback-password", 4);
    expect(await verifyPassword(stored, "fallback-password")).toBe(true);
    expect(await verifyPassword(stored, "other-password")).toBe(false);
  });

  it("treats an unrecognized or malformed hash as a mismatch", async () => {
    expect(await verifyPassword("plaintext", "plaintext")).toBe(false);
    expect(await verifyPassword("$argon2id$garbage", "x")).toBe(false);
  });
});
