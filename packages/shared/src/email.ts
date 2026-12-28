import * as z from "zod";

export function normalizeEmail(s: string): string {
  return s.trim().toLowerCase();
}

function hasValidParts(s: string): boolean {
  const parts = s.split("@");
  return parts.length === 2 && parts[0] !== "" && parts[1] !== "";
}

/** Normalizes, then requires at most 254 characters, exactly one `@`, and non-empty local and domain parts. */
export const EmailSchema = z
  .string()
  .transform(normalizeEmail)
  .pipe(z.string().max(254).refine(hasValidParts, { message: "Invalid email address" }));
