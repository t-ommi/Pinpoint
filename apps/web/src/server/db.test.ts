// Unit test for db.ts (Req 2.2). Constructing the client does not open a connection.
// Assertions avoid passing the client itself to `expect`, because printing it on failure
// overflows the stack.
import { describe, expect, it } from "vitest";

describe("db", () => {
  it("exports one Prisma client built from DATABASE_URL", async () => {
    Object.assign(process.env, {
      APP_URL: "https://app.example.test",
      DATABASE_URL: "postgresql://u:p@db.example.test:5432/app",
      DIRECT_URL: "postgresql://u:p@direct.example.test:5432/app",
      AUTH_SECRET: "secret",
    });
    const { prisma, createPrismaClient } = await import("./db");
    expect(typeof prisma.$connect).toBe("function");
    expect(typeof prisma.user.findMany).toBe("function");
    const global = globalThis as unknown as { pinpointPrisma?: unknown };
    expect(global.pinpointPrisma === prisma).toBe(true);
    const other = createPrismaClient("postgresql://u:p@other.example.test:5432/app");
    expect(other === prisma).toBe(false);
    expect(typeof other.$disconnect).toBe("function");
  });
});
