// Feature: pinpoint-mvp, Property 41: Invite acceptance decision
//
// **Validates: Requirements 22.3, 22.5, 22.6, 22.9**
//
// Checked at two levels against one reference model written independently of invites.ts:
//   1. the pure `decideInviteAccept`, `classifyInvite` and `isPendingInvite`, plus
//      `listPendingInvites` returning exactly the pending Invites;
//   2. `POST /invites/:token/accept` through `defineRoute` with the in-memory repository: the
//      decision maps to 200 / 410 / 403, every invalid reason gives the identical 410 body, a
//      refused accept changes nothing, an accept keeps an existing member's Role or creates the
//      Membership with the Invite Role, and a second accept gives 410.
import { ROLES } from "@pinpoint/shared";
import type { Role } from "@pinpoint/shared";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { memoryInviteRepo } from "../../../test/helpers/invite-repo";
import { toDbRole } from "../enum-map";
import type { RouteDeps } from "../http";
import { inviteRoutes } from "../routes/invites";
import {
  classifyInvite,
  decideInviteAccept,
  generateInviteToken,
  hashInviteToken,
  isPendingInvite,
  listPendingInvites,
} from "./invites";
import type { InviteRow } from "./invites";

const RUNS = { numRuns: 100 };

const appUrl = "https://app.example.test";
const userId = "22222222-2222-4222-8222-222222222222";
const projectId = "44444444-4444-4444-8444-444444444444";
const now = new Date("2026-01-01T00:00:00Z");

const INVALID_BODY = {
  error: { code: "invite_invalid", message: "This invite link is invalid or has expired." },
};

// ---------------------------------------------------------------------------------------------
// Reference model

type ModelInvite = { acceptedAt: Date | null; expiresAt: Date; invitedEmail: string } | null;
type ModelDecision = "accept" | "invalid" | "email_mismatch";

const WHITESPACE = new Set([" ", "\t", "\n", "\r"]);

/** Strips the whitespace the generators add, then lowercases ASCII letters. */
function modelNormalize(email: string): string {
  let start = 0;
  let end = email.length;
  while (start < end && WHITESPACE.has(email[start] ?? "")) start++;
  while (end > start && WHITESPACE.has(email[end - 1] ?? "")) end--;
  let out = "";
  for (const ch of email.slice(start, end)) {
    const code = ch.charCodeAt(0);
    out += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : ch;
  }
  return out;
}

function modelPending(invite: ModelInvite, at: Date): boolean {
  return invite !== null && invite.acceptedAt === null && invite.expiresAt > at;
}

function modelDecide(invite: ModelInvite, userEmail: string, at: Date): ModelDecision {
  if (!modelPending(invite, at) || invite === null) return "invalid";
  return modelNormalize(userEmail) === modelNormalize(invite.invitedEmail)
    ? "accept"
    : "email_mismatch";
}

// ---------------------------------------------------------------------------------------------
// Generators

const label = fc.stringMatching(/^[a-z0-9]{1,8}$/);
/** Lowercase, already-normalized email. */
const baseEmail = fc.tuple(label, label).map(([l, d]) => `${l}@${d}.test`);
const pad = fc
  .array(fc.constantFrom(" ", "\t", "\n", "\r"), { maxLength: 3 })
  .map((a) => a.join(""));

/** The same address with random letter case and surrounding whitespace. */
function variantOf(email: string): fc.Arbitrary<string> {
  return fc
    .tuple(pad, fc.array(fc.boolean(), { minLength: email.length, maxLength: email.length }), pad)
    .map(([before, upper, after]) => {
      const body = [...email].map((ch, i) => (upper[i] ? ch.toUpperCase() : ch)).join("");
      return `${before}${body}${after}`;
    });
}

/** Offsets around `now`, weighted toward the boundary so expiry equal to now is common. */
const expiryOffset = fc.oneof(
  fc.integer({ min: -2, max: 2 }),
  fc.integer({ min: -10_000_000, max: 10_000_000 }),
);

const acceptedAt = fc.option(
  fc.integer({ min: -10_000_000, max: 0 }).map((ms) => new Date(now.getTime() + ms)),
  { nil: null },
);

/** An Invite email and a User email that matches after normalization or differs. */
const emailPair = baseEmail.chain((invited) =>
  fc.record({
    invitedEmail: fc.oneof(fc.constant(invited), variantOf(invited)),
    userEmail: fc.oneof(
      variantOf(invited),
      baseEmail.filter((other) => other !== invited).chain(variantOf),
    ),
  }),
);

const modelInvite: fc.Arbitrary<{ invite: ModelInvite; userEmail: string }> = fc
  .tuple(fc.boolean(), acceptedAt, expiryOffset, emailPair)
  .map(([exists, accepted, offset, emails]) => ({
    invite: exists
      ? {
          acceptedAt: accepted,
          expiresAt: new Date(now.getTime() + offset),
          invitedEmail: emails.invitedEmail,
        }
      : null,
    userEmail: emails.userEmail,
  }));

const INVITE_ROLES = ROLES.filter((r): r is Exclude<Role, "Owner"> => r !== "Owner");

// ---------------------------------------------------------------------------------------------
// Level 1: pure decisions

describe("Property 41: pure Invite acceptance decision", () => {
  it("decideInviteAccept matches the reference model", () => {
    fc.assert(
      fc.property(modelInvite, ({ invite, userEmail }) => {
        const expected = modelDecide(invite, userEmail, now);
        expect(decideInviteAccept(invite, userEmail, now)).toBe(expected);
        expect(classifyInvite(invite, now)).toBe(modelPending(invite, now) ? "valid" : "invalid");
        if (invite !== null) expect(isPendingInvite(invite, now)).toBe(modelPending(invite, now));
      }),
      RUNS,
    );
  });

  it("every invalid Invite gives invalid whatever the email", () => {
    fc.assert(
      fc.property(modelInvite, baseEmail, ({ invite, userEmail }, otherEmail) => {
        fc.pre(!modelPending(invite, now));
        expect(decideInviteAccept(invite, userEmail, now)).toBe("invalid");
        expect(decideInviteAccept(invite, otherEmail, now)).toBe("invalid");
      }),
      RUNS,
    );
  });

  it("listPendingInvites returns exactly the not-accepted, unexpired Invites (Req 22.9)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.tuple(acceptedAt, expiryOffset, fc.constantFrom(...INVITE_ROLES)), {
          maxLength: 8,
        }),
        async (specs) => {
          const repo = memoryInviteRepo({ [projectId]: "P" }, {});
          specs.forEach(([accepted, offset, role], i) => {
            repo.invites.push({
              id: `invite-${i}`,
              projectId,
              invitedEmail: `u${i}@example.test`,
              role: toDbRole(role),
              tokenHash: `hash-${i}`,
              expiresAt: new Date(now.getTime() + offset),
              acceptedAt: accepted,
              createdAt: new Date(now.getTime() - 1000 + i),
            });
          });
          const listed = await listPendingInvites(repo, projectId, now);
          const expected = repo.invites
            .filter((row) => modelPending({ ...row }, now))
            .map((row) => row.id)
            .sort();
          expect(listed.map((dto) => dto.id).sort()).toEqual(expected);
        },
      ),
      RUNS,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Level 2: through the accept route

type InviteState = "missing" | "malformed" | "accepted" | "expired" | "valid";

const routeScenario = fc.record({
  state: fc.constantFrom<InviteState>("missing", "malformed", "accepted", "expired", "valid"),
  emails: emailPair,
  inviteRole: fc.constantFrom(...INVITE_ROLES),
  existingRole: fc.option(fc.constantFrom(...ROLES), { nil: null }),
  /** Expiry at or before now for expired; strictly after now for the other states. */
  expiredBy: fc.integer({ min: 0, max: 10_000_000 }),
  validFor: fc.integer({ min: 1, max: 10_000_000 }),
  acceptedAgo: fc.integer({ min: 0, max: 10_000_000 }),
});

function setupRoute(storedUserEmail: string) {
  const repo = memoryInviteRepo({ [projectId]: "Marketing site" }, { [userId]: storedUserEmail });
  const deps: Partial<RouteDeps> = {
    now: () => now,
    appUrl: () => appUrl,
    sessionUserId: async () => userId,
    readMembership: async (pid, uid) => {
      const m = repo.memberships.find((x) => x.projectId === pid && x.userId === uid);
      return m === undefined ? null : { role: m.role, project: { id: pid, archivedAt: null } };
    },
    readResource: async () => false,
    logError: () => undefined,
  };
  const routes = inviteRoutes(repo, deps);
  const accept = (token: string) =>
    routes.accept(new Request(`${appUrl}/api/invites/${token}/accept`, { method: "POST" }), {
      params: Promise.resolve({ token }),
    });
  return { repo, accept };
}

describe("Property 41: accept route outcomes", () => {
  it("maps the decision to 200 / 410 / 403 with identical 410 bodies and correct Memberships", async () => {
    await fc.assert(
      fc.asyncProperty(routeScenario, async (s) => {
        const { repo, accept } = setupRoute(s.emails.userEmail);
        if (s.existingRole !== null) {
          repo.memberships.push({ projectId, userId, role: toDbRole(s.existingRole) });
        }

        const token = generateInviteToken();
        const row: InviteRow = {
          id: "invite-1",
          projectId,
          invitedEmail: s.emails.invitedEmail,
          role: toDbRole(s.inviteRole),
          tokenHash: hashInviteToken(token),
          expiresAt: new Date(now.getTime() + (s.state === "expired" ? -s.expiredBy : s.validFor)),
          acceptedAt: s.state === "accepted" ? new Date(now.getTime() - s.acceptedAgo) : null,
          createdAt: new Date(now.getTime() - 1000),
        };
        if (s.state !== "missing" && s.state !== "malformed") repo.invites.push(row);
        const requestToken =
          s.state === "missing" ? generateInviteToken() : s.state === "malformed" ? "x" : token;

        const modelRow: ModelInvite = repo.invites.length === 0 ? null : row;
        const expected = modelDecide(modelRow, s.emails.userEmail, now);
        const membershipsBefore = repo.memberships.map((m) => ({ ...m }));
        const invitesBefore = repo.invites.map((i) => ({ ...i }));

        const res = await accept(requestToken);
        const body: unknown = await res.json();

        if (expected === "invalid") {
          expect(res.status).toBe(410);
          expect(body).toEqual(INVALID_BODY);
        } else if (expected === "email_mismatch") {
          expect(res.status).toBe(403);
          expect((body as { error: { code: string } }).error.code).toBe("forbidden");
        }
        if (expected !== "accept") {
          expect(repo.memberships).toEqual(membershipsBefore);
          expect(repo.invites).toEqual(invitesBefore);
          return;
        }

        const heldRole = s.existingRole ?? s.inviteRole;
        expect(res.status).toBe(200);
        expect(body).toEqual({ projectId, role: heldRole });
        expect(repo.memberships).toEqual([{ projectId, userId, role: toDbRole(heldRole) }]);
        expect(repo.invites[0]?.acceptedAt).toEqual(now);

        // A second accept of the same link is invalid and changes nothing.
        const again = await accept(requestToken);
        expect(again.status).toBe(410);
        expect(await again.json()).toEqual(INVALID_BODY);
        expect(repo.memberships).toEqual([{ projectId, userId, role: toDbRole(heldRole) }]);
        expect(repo.invites[0]?.acceptedAt).toEqual(now);
      }),
      RUNS,
    );
  });
});
