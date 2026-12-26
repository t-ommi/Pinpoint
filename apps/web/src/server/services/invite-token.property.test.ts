// Feature: pinpoint-mvp, Property 40: Invite token storage
//
// For any created Invite, the stored token hash equals the SHA-256 hex of the token in the
// Invite_Link, the token has at least 32 random bytes, and no stored field contains the
// plaintext token.
//
// **Validates: Requirements 3.10, 22.1**
//
// Invites are created through the real `POST /projects/:projectId/invites` route with random
// emails (mixed case, surrounding whitespace), every non-Owner Role, random creation times, and
// tokens that are either injected (32 random bytes) or drawn from the default generator. The
// model hashes with `node:crypto` directly rather than through `hashInviteToken`. After each
// batch the list endpoint is read to check the plaintext link is returned only by creation.
import { createHash } from "node:crypto";
import type { ListResponse } from "@pinpoint/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { memoryInviteRepo } from "../../../test/helpers/invite-repo";
import type { MemoryInviteRepo } from "../../../test/helpers/invite-repo";
import type { RouteDeps } from "../http";
import { unlimitedRateLimiter } from "../../../test/helpers/rate-limiter";
import { inviteRoutes } from "../routes/invites";
import { INVITE_TOKEN_BYTES, generateInviteToken } from "./invites";
import type { CreatedInviteDTO, InviteDTO } from "./invites";

const appUrl = "https://app.example.test";
const ownerId = "11111111-1111-4111-8111-111111111111";
const projectId = "44444444-4444-4444-8444-444444444444";
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const linkPrefix = `${appUrl}/invite/`;

const DB_ROLE = { Member: "MEMBER", Reviewer: "REVIEWER" } as const;

// ---------------------------------------------------------------------------------------------
// Generators

const randomCase = (s: string) =>
  fc
    .array(fc.boolean(), { minLength: s.length, maxLength: s.length })
    .map((flags) => [...s].map((c, i) => (flags[i] ? c.toUpperCase() : c)).join(""));

const label = fc.stringMatching(/^[a-z0-9]{1,12}$/);
const padding = fc.constantFrom("", " ", "  ", "\t", " \n ");

/** A valid email with random casing and whitespace, paired with its normalized form. */
const emailArb = fc
  .tuple(label, label, fc.constantFrom("test", "io", "com"))
  .map(([local, domain, tld]) => `${local}@${domain}.${tld}`)
  .chain((normalized) =>
    fc
      .tuple(padding, randomCase(normalized), padding)
      .map(([pre, body, post]) => ({ raw: `${pre}${body}${post}`, normalized })),
  );

/** An injected token (32 random bytes, base64url) or null for the default generator. */
const tokenSourceArb = fc.option(
  fc
    .uint8Array({ minLength: INVITE_TOKEN_BYTES, maxLength: INVITE_TOKEN_BYTES })
    .map((bytes) => Buffer.from(bytes).toString("base64url")),
  { nil: null },
);

const inviteInputArb = fc.record({
  email: emailArb,
  role: fc.constantFrom("Member" as const, "Reviewer" as const),
  token: tokenSourceArb,
});

const nowArb = fc.date({
  min: new Date("2020-01-01T00:00:00Z"),
  max: new Date("2035-01-01T00:00:00Z"),
  noInvalidDate: true,
});

// ---------------------------------------------------------------------------------------------
// Setup

function setup(now: Date, tokens: (string | null)[]) {
  const repo: MemoryInviteRepo = memoryInviteRepo(
    { [projectId]: "Marketing site" },
    { [ownerId]: "owner@example.test" },
    undefined,
    () => now,
  );
  repo.memberships.push({ projectId, userId: ownerId, role: "OWNER" });
  const queue = [...tokens];
  const deps: Partial<RouteDeps> = {
    rateLimit: unlimitedRateLimiter,
    now: () => now,
    appUrl: () => appUrl,
    sessionUserId: async () => ownerId,
    readMembership: async (pid, uid) => {
      const m = repo.memberships.find((x) => x.projectId === pid && x.userId === uid);
      return m === undefined ? null : { role: m.role, project: { id: pid, archivedAt: null } };
    },
    readResource: async () => false,
    logError: () => undefined,
  };
  const routes = inviteRoutes(repo, deps, {
    newToken: () => {
      const next = queue.shift();
      return next === undefined || next === null ? generateInviteToken() : next;
    },
  });
  return { repo, routes };
}

const ctx = { params: Promise.resolve({ projectId }) };

const sha256Hex = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

// ---------------------------------------------------------------------------------------------
// Property

describe("Property 40: Invite token storage", () => {
  it("stores only the SHA-256 hash of a 32-byte token and returns the link once", async () => {
    await fc.assert(
      fc.asyncProperty(
        nowArb,
        fc.uniqueArray(inviteInputArb, {
          minLength: 1,
          maxLength: 4,
          selector: (i) => i.token ?? Symbol(),
        }),
        async (now, inputs) => {
          const { repo, routes } = setup(
            now,
            inputs.map((i) => i.token),
          );
          const tokens: string[] = [];

          for (const [index, input] of inputs.entries()) {
            const res = await routes.create(
              new Request(`${appUrl}/api/projects/${projectId}/invites`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ email: input.email.raw, role: input.role }),
              }),
              ctx,
            );
            expect(res.status).toBe(201);
            expect(res.headers.get("cache-control")).toBe("no-store");
            const dto = (await res.json()) as CreatedInviteDTO;

            // The link is on APP_URL and carries the token unencoded.
            expect(dto.inviteLink.startsWith(linkPrefix)).toBe(true);
            const token = dto.inviteLink.slice(linkPrefix.length);
            if (input.token !== null) expect(token).toBe(input.token);
            expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
            expect(Buffer.from(token, "base64url")).toHaveLength(INVITE_TOKEN_BYTES);
            tokens.push(token);

            // The stored row: hash of the token, normalized email, Role, 7-day expiry.
            const record = repo.created[index];
            const row = repo.invites[index];
            expect(record).toBeDefined();
            expect(row).toBeDefined();
            expect(record?.tokenHash).toBe(sha256Hex(token));
            expect(record?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
            expect(record?.invitedEmail).toBe(input.email.normalized);
            expect(record?.role).toBe(DB_ROLE[input.role]);
            expect(record?.expiresAt.getTime()).toBe(now.getTime() + SEVEN_DAYS_MS);
            expect(record?.projectId).toBe(projectId);

            // The plaintext appears in the response only inside the Invite_Link.
            const { inviteLink: _link, ...rest } = dto;
            expect(JSON.stringify(rest)).not.toContain(token);
            expect(dto.email).toBe(input.email.normalized);
          }

          // No stored field of any Invite contains any plaintext token.
          const stored = JSON.stringify([repo.created, repo.invites]);
          for (const token of tokens) expect(stored).not.toContain(token);

          // The list endpoint never exposes a token, a hash or a link.
          const listed = await routes.list(
            new Request(`${appUrl}/api/projects/${projectId}/invites`),
            ctx,
          );
          expect(listed.status).toBe(200);
          const body = await listed.text();
          const { items } = JSON.parse(body) as ListResponse<InviteDTO>;
          expect(items).toHaveLength(inputs.length);
          expect(body).not.toContain(linkPrefix);
          for (const token of tokens) {
            expect(body).not.toContain(token);
            expect(body).not.toContain(sha256Hex(token));
          }
          for (const item of items) {
            expect(Object.keys(item).sort()).toEqual([
              "createdAt",
              "email",
              "expiresAt",
              "id",
              "projectId",
              "role",
            ]);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
