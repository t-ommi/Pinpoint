import type { Role } from "./enums";

/** Minimum Role required for each operation (Req 6.1 to 6.3, 6.11, 8.1, 28.5). */
export const PERMISSIONS = {
  "feedback.view": "Reviewer",
  "feedback.create": "Reviewer",
  "feedback.reattach": "Reviewer",
  "reply.view": "Reviewer",
  "reply.create": "Reviewer",
  "reviewToken.create": "Reviewer",
  "feedback.status": "Member",
  "invite.create": "Owner",
  "invite.revoke": "Owner",
  "invite.list": "Owner",
  "membership.list": "Owner",
  "membership.changeRole": "Owner",
  "membership.remove": "Owner",
  "project.settings": "Owner",
  "project.archive": "Owner",
} as const satisfies Record<string, Role>;

export type Operation = keyof typeof PERMISSIONS;

/** Role order, highest first: Owner > Member > Reviewer (Req 6.12). */
const RANK = { Owner: 3, Member: 2, Reviewer: 1 } as const satisfies Record<Role, number>;

export const roleRank = (role: Role): number => RANK[role];

export const roleMeets = (role: Role, min: Role): boolean => RANK[role] >= RANK[min];

export const can = (role: Role, op: Operation): boolean => roleMeets(role, PERMISSIONS[op]);

/**
 * Whether a User may change the Markup of a Feedback item: a non-null `area` or any `group` on
 * `PATCH` (Req 17.1, 17.9). The Feedback author may, and so may Owners and Members (assumed).
 * The API check and the `canEditMarkup` DTO field both use this function, so they cannot
 * disagree. `PERMISSIONS` is unchanged: the route minimum stays `feedback.reattach` and the
 * service applies this check after loading the Feedback, so 404 still comes before 403.
 */
export const canEditMarkup = (role: Role, isAuthor: boolean): boolean =>
  isAuthor || roleMeets(role, "Member");
