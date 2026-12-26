// Server-side checks of the `/widget-auth` sign-in popup (design "Dashboard and Review_Workspace
// pages"; Req 8.8, 8.9).
//
// For a signed-in User the popup may hand a Review_Token only to the website origin named by the
// `origin` query parameter, and only when that origin is the Project Base_URL origin or one of
// its Allowed_Origins. The decision is made here, before the page renders the client part that
// requests the token and posts it to `window.opener` with that origin as the target.
import { UuidSchema, isOriginAllowed, normalizeOrigin } from "@pinpoint/shared";
import { NotFound } from "./errors";
import { prismaMembershipReader, requireMember } from "./guard";
import type { MembershipReader } from "./guard";

export type WidgetAuthProject = {
  baseUrl: string;
  allowedOrigins: string[];
  archivedAt: Date | null;
};

export type WidgetAuthDecision =
  | { kind: "ok"; projectId: string; targetOrigin: string }
  | { kind: "invalid_request" }
  | { kind: "not_found" }
  | { kind: "origin_not_allowed" }
  | { kind: "archived" };

export type WidgetAuthDeps = {
  readMembership: MembershipReader;
  readProject: (projectId: string) => Promise<WidgetAuthProject | null>;
};

const prismaProject: WidgetAuthDeps["readProject"] = async (projectId) => {
  const { prisma } = await import("./db");
  return prisma.project.findUnique({
    where: { id: projectId },
    select: { baseUrl: true, allowedOrigins: true, archivedAt: true },
  });
};

const defaultDeps: WidgetAuthDeps = {
  readMembership: prismaMembershipReader,
  readProject: prismaProject,
};

/**
 * Decides what the popup does for `userId` and the raw `projectId` and `origin` query values.
 * Membership is checked first, so a non-member learns nothing about the Project's origins.
 * The returned `targetOrigin` is the normalized origin, which is what `location.origin` of the
 * reviewed website gives.
 */
export async function decideWidgetAuth(
  userId: string,
  rawProjectId: unknown,
  rawOrigin: unknown,
  deps: Partial<WidgetAuthDeps> = {},
): Promise<WidgetAuthDecision> {
  const d: WidgetAuthDeps = { ...defaultDeps, ...deps };
  if (typeof rawProjectId !== "string" || typeof rawOrigin !== "string") {
    return { kind: "invalid_request" };
  }
  const projectId = UuidSchema.safeParse(rawProjectId);
  const origin = normalizeOrigin(rawOrigin);
  if (!projectId.success || !origin.ok) return { kind: "invalid_request" };

  try {
    await requireMember({ userId, via: "session" }, projectId.data, "Reviewer", d.readMembership);
  } catch (err) {
    if (err instanceof NotFound) return { kind: "not_found" };
    throw err;
  }
  const project = await d.readProject(projectId.data);
  if (project === null) return { kind: "not_found" };
  if (!isOriginAllowed(origin.value, project.baseUrl, project.allowedOrigins)) {
    return { kind: "origin_not_allowed" };
  }
  if (project.archivedAt !== null) return { kind: "archived" };
  return { kind: "ok", projectId: projectId.data, targetOrigin: origin.value };
}
