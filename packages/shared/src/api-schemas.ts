// Zod schemas for API request bodies, path and query parameters, and the response DTO types
// (Req 31.1). Every object schema is strict, so unknown keys fail validation (Req 31.2).
import * as z from "zod";
import { type Anchor, parseAnchorValue } from "./anchor";
import { AreaFieldSchema } from "./area";
import { EmailSchema } from "./email";
import { type Category, CategorySchema, RoleSchema, type Status, StatusSchema } from "./enums";
import { GroupFieldSchema } from "./group";
import { MAX_PAGE_URL_LENGTH, normalizeOrigin, originOf } from "./url";

// ---------------------------------------------------------------------------------------------
// Field schemas

/** Bounds of the text fields, counted after trimming (no trimming for passwords). */
export const LIMITS = {
  name: { min: 1, max: 100 },
  password: { min: 8, max: 128 },
  feedbackTitle: { min: 1, max: 120 },
  // The body may be empty: one-line Feedback is all title (see splitFeedbackText).
  feedbackBody: { min: 0, max: 5000 },
  replyBody: { min: 1, max: 5000 },
  allowedOrigins: { min: 1, max: 20 },
} as const;

const trimmed = ({ min, max }: { min: number; max: number }) => z.string().trim().min(min).max(max);

/** User name and Project name: 1 to 100 characters after trimming (Req 4.1, 4.9, 5.1). */
export const NameSchema = trimmed(LIMITS.name);

/** Password: 8 to 128 characters, not trimmed (Req 4.1). */
export const PasswordSchema = z.string().min(LIMITS.password.min).max(LIMITS.password.max);

export const FeedbackTitleSchema = trimmed(LIMITS.feedbackTitle);
export const FeedbackBodySchema = trimmed(LIMITS.feedbackBody);
export const ReplyBodySchema = trimmed(LIMITS.replyBody);

/** Absolute `http` or `https` URL of at most 2,048 characters after trimming (Req 5.1, 5.3). */
export const BaseUrlSchema = z
  .string()
  .trim()
  .max(MAX_PAGE_URL_LENGTH)
  .refine((s) => originOf(s) !== null, { message: "Must be an absolute http or https URL" });

/** An Allowed_Origins entry, output in normalized form (Req 5.4, 5.5). */
export const OriginSchema = z.string().transform((raw, ctx) => {
  const result = normalizeOrigin(raw);
  if (result.ok) return result.value;
  ctx.addIssue({ code: "custom", message: `Invalid origin (${result.error.reason})`, input: raw });
  return z.NEVER;
});

/** 1 to 20 origins, deduplicated after normalization (Req 5.4, 5.5). */
export const AllowedOriginsSchema = z
  .array(OriginSchema)
  .min(LIMITS.allowedOrigins.min)
  .max(LIMITS.allowedOrigins.max)
  .transform((origins) => [...new Set(origins)]);

/** Any value, validated and output by the Anchor_Parser (Req 14.7, 14.8). */
export const AnchorFieldSchema = z.unknown().transform((value, ctx): Anchor => {
  const result = parseAnchorValue(value);
  if (result.ok) return result.value;
  ctx.addIssue({
    code: "custom",
    message: `Invalid anchor (${result.error.reason})`,
    input: value,
  });
  return z.NEVER;
});

export const UuidSchema = z.uuid();

/** Invite Roles: every Role except Owner (Req 22.10). */
export const InviteRoleSchema = RoleSchema.exclude(["Owner"]);

/**
 * Author keys a client may send on Feedback and Reply bodies. They are accepted so the strict
 * schema does not reject them, then dropped, so the author always comes from the principal
 * (Req 6.9).
 */
const ignoredAuthorKeys = {
  authorId: z.unknown().optional(),
  author: z.unknown().optional(),
};

function omitAuthor<T extends { authorId?: unknown; author?: unknown }>(
  value: T,
): Omit<T, "authorId" | "author"> {
  const { authorId: _authorId, author: _author, ...rest } = value;
  return rest;
}

// ---------------------------------------------------------------------------------------------
// Request bodies

export const RegisterInput = z.strictObject({
  name: NameSchema,
  email: EmailSchema,
  password: PasswordSchema,
});
export type RegisterInput = z.infer<typeof RegisterInput>;

export const UpdateAccountInput = z.strictObject({ name: NameSchema });
export type UpdateAccountInput = z.infer<typeof UpdateAccountInput>;

export const CreateProjectInput = z.strictObject({
  name: NameSchema,
  baseUrl: BaseUrlSchema,
});
export type CreateProjectInput = z.infer<typeof CreateProjectInput>;

export const UpdateProjectInput = z.strictObject({
  name: NameSchema,
  baseUrl: BaseUrlSchema,
  allowedOrigins: AllowedOriginsSchema,
});
export type UpdateProjectInput = z.infer<typeof UpdateProjectInput>;

/**
 * `pageUrl` is the raw host page URL; the API normalizes it afterwards (Req 17.1). The output
 * never contains `authorId` or `author`. `area` and `group` are optional, so a body without them
 * parses exactly as before (annotation-tools Req 6.1, 6.2, 16.14).
 */
export const CreateFeedbackInput = z
  .strictObject({
    pageUrl: z.string().min(1).max(MAX_PAGE_URL_LENGTH),
    title: FeedbackTitleSchema,
    body: FeedbackBodySchema,
    category: CategorySchema,
    anchor: AnchorFieldSchema,
    area: AreaFieldSchema.optional(),
    group: GroupFieldSchema.optional(),
    ...ignoredAuthorKeys,
  })
  .transform(omitAuthor);
export type CreateFeedbackInput = z.output<typeof CreateFeedbackInput>;

/**
 * `status`, `anchor`, or both (Req 20.1, 20.7, 28.5). `area` and `group` (each may be `null`) are
 * accepted only together with `anchor` and `expectedMarkupVersion` (annotation-tools Req 6.3,
 * 20.5). A present key counts, so `area: null` without `anchor` is rejected too. Each failure
 * names its field, so `fieldErrors` gives the usual `validation_failed` body (Req 6.4).
 */
export const PatchFeedbackFieldsSchema = z.strictObject({
  status: StatusSchema.optional(),
  anchor: AnchorFieldSchema.optional(),
  area: AreaFieldSchema.nullable().optional(),
  group: GroupFieldSchema.nullable().optional(),
  expectedMarkupVersion: z.number().int().min(1).optional(),
});

/**
 * The cross-field rules of `PatchFeedbackInput`. Exported so the API can apply the same rules to
 * a body schema that leaves `area` and `group` unvalidated and reports them as `invalid_area` and
 * `invalid_group` (annotation-tools design, "API errors added").
 */
export function refinePatchFeedback(
  value: {
    status?: unknown;
    anchor?: unknown;
    area?: unknown;
    group?: unknown;
    expectedMarkupVersion?: unknown;
  },
  ctx: z.RefinementCtx,
): void {
  if (value.status === undefined && value.anchor === undefined) {
    for (const key of ["status", "anchor"] as const) {
      ctx.addIssue({ code: "custom", message: "Provide status or anchor", path: [key] });
    }
  }
  const markupKeys = (["area", "group"] as const).filter((key) => value[key] !== undefined);
  if (value.anchor === undefined) {
    for (const key of markupKeys) {
      ctx.addIssue({ code: "custom", message: `Provide anchor with ${key}`, path: [key] });
    }
  }
  if (markupKeys.length > 0 && value.expectedMarkupVersion === undefined) {
    ctx.addIssue({
      code: "custom",
      message: `Provide expectedMarkupVersion with ${markupKeys.join(" and ")}`,
      path: ["expectedMarkupVersion"],
    });
  }
}

export const PatchFeedbackInput = PatchFeedbackFieldsSchema.superRefine(refinePatchFeedback);
export type PatchFeedbackInput = z.output<typeof PatchFeedbackInput>;

export const CreateReplyInput = z
  .strictObject({ body: ReplyBodySchema, ...ignoredAuthorKeys })
  .transform(omitAuthor);
export type CreateReplyInput = z.output<typeof CreateReplyInput>;

export const CreateInviteInput = z.strictObject({
  email: EmailSchema,
  role: InviteRoleSchema,
});
export type CreateInviteInput = z.infer<typeof CreateInviteInput>;

export const ChangeRoleInput = z.strictObject({ role: RoleSchema });
export type ChangeRoleInput = z.infer<typeof ChangeRoleInput>;

/** Client-side Composer form validation (Req 16.2, 16.9). */
export const ComposerInputSchema = z.strictObject({
  title: FeedbackTitleSchema,
  body: FeedbackBodySchema,
  category: CategorySchema,
});
export type ComposerInput = z.infer<typeof ComposerInputSchema>;

// ---------------------------------------------------------------------------------------------
// Path parameters

export const ProjectParams = z.strictObject({ projectId: UuidSchema });
export const FeedbackParams = z.strictObject({ projectId: UuidSchema, feedbackId: UuidSchema });
export const InviteParams = z.strictObject({ projectId: UuidSchema, inviteId: UuidSchema });
export const MembershipParams = z.strictObject({
  projectId: UuidSchema,
  membershipId: UuidSchema,
});
/**
 * Path of `/invites/:token`. Any string is accepted; a token of the wrong shape matches no Invite
 * and gets the generic 410, the same as an unknown one (Req 22.6). The server looks it up only by
 * its SHA-256 hash, so the raw value never reaches a query.
 */
export const InviteTokenParams = z.strictObject({ token: z.string() });

// ---------------------------------------------------------------------------------------------
// Query parameters

/** The part of `URLSearchParams` used here; the package compiles without DOM types. */
export interface SearchParamsLike {
  keys(): Iterable<string>;
  getAll(name: string): string[];
}

/**
 * Converts query parameters to a record. A key that appears once maps to its string; a key that
 * appears more than once maps to the array of its values, which the string field schemas reject,
 * so a repeated parameter is reported by name (Req 21.4).
 */
export function searchParamsToRecord(params: SearchParamsLike): Record<string, string | string[]> {
  const record: Record<string, string | string[]> = {};
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    record[key] = values.length === 1 ? (values[0] as string) : values;
  }
  return record;
}

/** Parse with `FeedbackListQuery.safeParse(searchParamsToRecord(url.searchParams))`. */
export const FeedbackListQuery = z.strictObject({
  pageUrl: z.string().max(MAX_PAGE_URL_LENGTH).optional(),
  status: StatusSchema.optional(),
  category: CategorySchema.optional(),
  authorId: UuidSchema.optional(),
  pageId: UuidSchema.optional(),
  cursor: z.string().optional(),
});
export type FeedbackListQuery = z.infer<typeof FeedbackListQuery>;

/**
 * Query of `GET /api/projects`. Without `archived`, or with `archived=false`, only active
 * Projects are listed; `archived=true` lists only archived Projects (Req 5.8).
 */
export const ProjectListQuery = z.strictObject({
  archived: z.enum(["true", "false"]).optional(),
});
export type ProjectListQuery = z.infer<typeof ProjectListQuery>;

// ---------------------------------------------------------------------------------------------
// Validation errors

/**
 * Returns the names of the invalid top-level fields in first-seen order, without duplicates.
 * Unknown keys are reported by their own names. An issue about the whole input is reported as
 * `rootName`.
 */
export function fieldErrors(error: z.ZodError, rootName = "body"): string[] {
  const names = new Set<string>();
  for (const issue of error.issues) {
    const head = issue.path[0];
    if (issue.code === "unrecognized_keys" && issue.path.length === 0) {
      for (const key of issue.keys) names.add(key);
    } else if (head === undefined) {
      names.add(rootName);
    } else {
      names.add(String(head));
    }
  }
  return [...names];
}

// ---------------------------------------------------------------------------------------------
// Response DTOs

export type FeedbackDTO = {
  id: string;
  projectId: string;
  pageId: string;
  canonicalUrl: string;
  authorId: string;
  authorName: string;
  title: string;
  body: string;
  category: Category;
  status: Status;
  /** Parsed client-side with `parseAnchorValue` (Req 14.9). */
  anchor: unknown;
  createdAt: string;
  resolvedAt: string | null;
  replyCount?: number;
  // The fields below are optional so existing implementers of this type still compile. The API
  // always sends all five; a client that gets none of them treats every Feedback as element
  // Feedback (annotation-tools Req 11.4).
  /** Area of the Primary_Item or `null`; parsed client-side with `parseAreaValue` (Req 6.5). */
  area?: unknown | null;
  /** Group_Items 2..n or `null`; parsed client-side with `parseGroupValue` (Req 16.13). */
  group?: unknown | null;
  /** Markup_Version, sent back as `expectedMarkupVersion` on a Markup `PATCH` (Req 20.2). */
  markupVersion?: number;
  /** ISO time of the last Markup_Edit, or `null` (Req 17.10, 17.11). */
  markupEditedAt?: string | null;
  /** `canEditMarkup` computed for the requesting principal (Req 17.1, 17.9). */
  canEditMarkup?: boolean;
};

export type ReplyDTO = {
  id: string;
  feedbackId: string;
  authorId: string;
  authorName: string;
  body: string;
  createdAt: string;
};

export type ListResponse<T> = { items: T[]; nextCursor?: string };

export type ErrorResponse = {
  error: {
    code: string;
    message: string;
    fields?: string[];
    /** The current Feedback, sent only with `markup_conflict` (annotation-tools Req 20.7). */
    current?: FeedbackDTO;
  };
};
