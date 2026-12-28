import * as z from "zod";

export const ROLES = ["Owner", "Member", "Reviewer"] as const;
export const STATUSES = ["Open", "In progress", "Resolved"] as const;
export const CATEGORIES = [
  "Bug",
  "Design",
  "Suggestion",
  "Accessibility",
  "Content",
  "Other",
] as const;

export const RoleSchema = z.enum(ROLES);
export const StatusSchema = z.enum(STATUSES);
export const CategorySchema = z.enum(CATEGORIES);

export type Role = z.infer<typeof RoleSchema>;
export type Status = z.infer<typeof StatusSchema>;
export type Category = z.infer<typeof CategorySchema>;
