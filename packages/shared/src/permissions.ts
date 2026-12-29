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
  "deleted.view": "Owner",
} as const satisfies Record<string, Role>;

export type Operation = keyof typeof PERMISSIONS;

/** Role order, highest first: Owner > Member > Reviewer (Req 6.12). */
const RANK = { Owner: 3, Member: 2, Reviewer: 1 } as const satisfies Record<Role, number>;

export const roleRank = (role: Role): number => RANK[role];

export const roleMeets = (role: Role, min: Role): boolean => RANK[role] >= RANK[min];

export const can = (role: Role, op: Operation): boolean => roleMeets(role, PERMISSIONS[op]);

/**
 * Operations on a single Feedback or Reply that also depend on authorship (Req 16.1).
 * `minRole: null` means no Role grants the operation on its own, so only the
 * author may perform it (Req 9.9, 10.7).
 */
export const ITEM_RULES = {
  "feedback.priority": { minRole: "Member", author: true },
  "feedback.edit": { minRole: null, author: true },
  "reply.edit": { minRole: null, author: true },
  "feedback.delete": { minRole: "Owner", author: true },
  "reply.delete": { minRole: "Owner", author: true },
  "feedback.history": { minRole: "Owner", author: true },
  "reply.history": { minRole: "Owner", author: true },
} as const satisfies Record<string, { minRole: Role | null; author: boolean }>;

export type ItemOperation = keyof typeof ITEM_RULES;

/** Allowed when the Role meets the rule's minimum Role, or the caller is the author and the rule admits authors. */
export const canOnItem = (role: Role, op: ItemOperation, isAuthor: boolean): boolean => {
  const rule: { minRole: Role | null; author: boolean } = ITEM_RULES[op];
  return (rule.minRole !== null && roleMeets(role, rule.minRole)) || (rule.author && isAuthor);
};

/**
 * Whether a User may change the Markup of a Feedback item: a non-null `area` or any `group` on
 * `PATCH` (Req 17.1, 17.9). The Feedback author may, and so may Owners and Members (assumed).
 * The API check and the `canEditMarkup` DTO field both use this function, so they cannot
 * disagree. `PERMISSIONS` is unchanged: the route minimum stays `feedback.reattach` and the
 * service applies this check after loading the Feedback, so 404 still comes before 403.
 */
export const canEditMarkup = (role: Role, isAuthor: boolean): boolean =>
  isAuthor || roleMeets(role, "Member");
