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

/** Ordered from lowest to highest. `None` means no Priority has been chosen. */
export const PRIORITIES = ["None", "Low", "Medium", "High", "Urgent"] as const;
/** Every Priority except `None`; the only values a creator or triager may set. */
export const SELECTABLE_PRIORITIES = ["Low", "Medium", "High", "Urgent"] as const;

export const PrioritySchema = z.enum(PRIORITIES);
export const SelectablePrioritySchema = z.enum(SELECTABLE_PRIORITIES);

export type Priority = z.infer<typeof PrioritySchema>;
export type SelectablePriority = z.infer<typeof SelectablePrioritySchema>;

/** Rank of a Priority: None = 0, Low = 1, Medium = 2, High = 3, Urgent = 4. */
export function priorityRank(priority: Priority): number {
  return PRIORITIES.indexOf(priority);
}
