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
