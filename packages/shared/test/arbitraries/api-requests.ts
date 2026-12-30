// fast-check generators for valid request objects of every Shared_Package request schema and
// for single-field mutations of them (Property 4).
//
// Each `RequestSpec` lists the schema's fields with whether the field is required and an
// arbitrary of values the field must reject: wrong types, out-of-bounds values and invalid enum
// values. `mutationArb` combines a valid object with one mutation: removing a required field,
// replacing one field with a rejected value, or adding one unknown key.
import * as fc from "fast-check";
import type { z } from "zod";
import {
  CATEGORIES,
  ChangeRoleInput,
  ComposerInputSchema,
  CreateFeedbackInput,
  CreateInviteInput,
  CreateProjectInput,
  CreateReplyInput,
  DeletedListQuery,
  EditReplyInput,
  FeedbackListQuery,
  FeedbackParams,
  InviteParams,
  LIMITS,
  MAX_PAGE_URL_LENGTH,
  MembershipParams,
  PatchFeedbackInput,
  PRIORITIES,
  ProjectParams,
  RegisterInput,
  ReplyItemParams,
  ROLES,
  SELECTABLE_PRIORITIES,
  STATUSES,
  UpdateAccountInput,
  UpdateProjectInput,
} from "../../src/index";
import { anchorArb, boundedTextArb } from "./anchor";
import { environmentArb, invalidEnvironmentArb } from "./environment";
import { invalidOriginArb, invalidPageUrlArb, originArb, pageUrlArb } from "./url";

type Fields = Record<string, unknown>;

export interface FieldSpec {
  required: boolean;
  /** Values the field rejects. Never `undefined`, which an optional field accepts. */
  invalid: fc.Arbitrary<unknown>;
}

export interface RequestSpec {
  name: string;
  schema: z.ZodType;
  valid: fc.Arbitrary<Fields>;
  fields: Record<string, FieldSpec>;
  /** Keys the schema accepts without declaring them as fields (dropped author keys). */
  acceptedExtraKeys?: readonly string[];
}

export type MutationKind = "remove" | "invalid" | "extra";

export interface Mutation {
  kind: MutationKind;
  /** The removed, replaced or added field name. */
  field: string;
  input: Fields;
}

// ---------------------------------------------------------------------------------------------
// Rejected values

const nonStringArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.integer(),
  fc.double({ noNaN: true }),
  fc.boolean(),
  fc.constant(null),
  fc.constant({}),
  fc.array(fc.string({ maxLength: 4 }), { maxLength: 3 }),
);

const nonArrayArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.integer(),
  fc.boolean(),
  fc.constant(null),
  fc.constant({}),
  fc.string({ maxLength: 10 }),
);

const nonObjectArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.integer(),
  fc.boolean(),
  fc.constant(null),
  fc.string({ maxLength: 10 }),
  fc.array(fc.integer(), { maxLength: 3 }),
);

/** Non-whitespace characters, so trimming does not change the length. */
const solidCharArb = fc.constantFrom("a", "Z", "0", "é", "中", "-");

const tooLongArb = (max: number): fc.Arbitrary<string> =>
  fc.string({ unit: solidCharArb, minLength: max + 1, maxLength: max + 40 });

/** Empty or whitespace-only strings, which are empty after trimming. */
const blankArb: fc.Arbitrary<string> = fc.string({
  unit: fc.constantFrom(" ", "\t", "\n", "\r", "\u00a0", "\u3000"),
  maxLength: 6,
});

const invalidTrimmedTextArb = (max: number): fc.Arbitrary<unknown> =>
  fc.oneof(nonStringArb, blankArb, tooLongArb(max));
/** As `invalidTrimmedTextArb`, for fields that accept blank strings (minimum 0). */
const invalidBlankableTextArb = (max: number): fc.Arbitrary<unknown> =>
  fc.oneof(nonStringArb, tooLongArb(max));

/** Strings outside `values`, including case variants and padded copies of the members. */
const notInEnumArb = (values: readonly string[]): fc.Arbitrary<string> =>
  fc
    .oneof(
      fc.string({ maxLength: 12 }),
      fc.constantFrom(...values).map((v) => v.toLowerCase()),
      fc.constantFrom(...values).map((v) => v.toUpperCase()),
      fc.constantFrom(...values).map((v) => ` ${v}`),
    )
    .filter((s) => !values.includes(s));

const invalidEnumArb = (values: readonly string[]): fc.Arbitrary<unknown> =>
  fc.oneof(nonStringArb, notInEnumArb(values));

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const invalidUuidArb: fc.Arbitrary<unknown> = fc.oneof(
  nonStringArb,
  fc.constantFrom("", "not-a-uuid", "123", "00000000-0000-0000-0000-00000000000g"),
  fc.uuid().map((u) => u.slice(1)),
  fc.uuid().map((u) => `${u}0`),
  fc.string({ maxLength: 40 }).filter((s) => !UUID_RE.test(s)),
);

const invalidEmailArb: fc.Arbitrary<unknown> = fc.oneof(
  nonStringArb,
  fc.string({ unit: solidCharArb, maxLength: 20 }),
  fc.constantFrom("@example.test", "ann@", "@", "a@@b.test", "a@b@c.test", "  @  "),
  fc.constant(`${"a".repeat(250)}@b.test`),
);

const invalidPasswordArb: fc.Arbitrary<unknown> = fc.oneof(
  nonStringArb,
  fc.string({ maxLength: LIMITS.password.min - 1 }),
  fc.string({ minLength: LIMITS.password.max + 1, maxLength: LIMITS.password.max + 40 }),
);

const invalidBaseUrlArb: fc.Arbitrary<unknown> = fc.oneof(nonStringArb, invalidPageUrlArb);

const invalidAllowedOriginsArb: fc.Arbitrary<unknown> = fc.oneof(
  nonArrayArb,
  fc.constant([]),
  fc.array(originArb, {
    minLength: LIMITS.allowedOrigins.max + 1,
    maxLength: LIMITS.allowedOrigins.max + 5,
  }),
  fc
    .tuple(fc.array(originArb, { maxLength: 5 }), invalidOriginArb, fc.nat())
    .map(([origins, bad, at]) => {
      const out: unknown[] = [...origins];
      out.splice(at % (origins.length + 1), 0, bad);
      return out;
    }),
  fc.array(nonStringArb, { minLength: 1, maxLength: 3 }),
);

const invalidPageUrlFieldArb: fc.Arbitrary<unknown> = fc.oneof(
  nonStringArb,
  fc.constant(""),
  fc.string({
    unit: solidCharArb,
    minLength: MAX_PAGE_URL_LENGTH + 1,
    maxLength: MAX_PAGE_URL_LENGTH + 20,
  }),
);

const invalidAnchorArb: fc.Arbitrary<unknown> = fc.oneof(
  nonObjectArb,
  anchorArb.map((a) => ({ ...a, version: 2 })),
  anchorArb.map(({ selector: _selector, ...rest }) => rest),
  anchorArb.map((a) => ({ ...a, relativeX: 1.5 })),
  anchorArb.map((a) => ({ ...a, tagName: "" })),
  anchorArb.map((a) => ({ ...a, extra: true })),
);

const invalidEnvironmentFieldArb: fc.Arbitrary<unknown> = fc.oneof(
  nonObjectArb,
  invalidEnvironmentArb.map(({ value }) => value),
);

/** Priority values a creator or triager may not set: None and every non-Priority (Req 5.7, 6.3). */
const invalidSelectablePriorityArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.constant("None"),
  invalidEnumArb(PRIORITIES),
);

/** Anything but a positive safe integer. */
const invalidExpectedVersionArb: fc.Arbitrary<unknown> = fc.oneof(
  nonStringArb.filter((v) => !(Number.isSafeInteger(v) && (v as number) >= 1)),
  fc.integer({ max: 0 }),
  fc.double({ min: 1.01, max: 1e6, noNaN: true }).filter((v) => !Number.isInteger(v)),
  fc.constant(Number.MAX_SAFE_INTEGER + 1),
  fc.nat().map(String),
);

/** A query parameter repeated in the URL arrives as an array of strings (Req 21.4). */
const repeatedParamArb: fc.Arbitrary<string[]> = fc.array(fc.string({ maxLength: 8 }), {
  minLength: 2,
  maxLength: 4,
});

// ---------------------------------------------------------------------------------------------
// Valid values

/** Strings of `min` to `max` code points whose trimmed length is still at least `min` code points. */
const validTrimmedTextArb = ({ min, max }: { min: number; max: number }): fc.Arbitrary<string> =>
  boundedTextArb(min, max).filter((s) => Array.from(s.trim()).length >= min);

const validNameArb = validTrimmedTextArb(LIMITS.name);

const emailPartArb = fc.string({
  unit: fc.constantFrom(..."abcxyzABC019._-+".split("")),
  minLength: 1,
  maxLength: 20,
});

const validEmailArb: fc.Arbitrary<string> = fc
  .tuple(emailPartArb, emailPartArb, fc.boolean())
  .map(([local, domain, padded]) => {
    const email = `${local}@${domain}.test`;
    return padded ? `  ${email} ` : email;
  });

const validPasswordArb: fc.Arbitrary<string> = fc.oneof(
  fc.string({ minLength: LIMITS.password.min, maxLength: LIMITS.password.max }),
  fc.constant(" ".repeat(LIMITS.password.min)),
);

const validBaseUrlArb = pageUrlArb;
const validAllowedOriginsArb = fc.array(originArb, {
  minLength: LIMITS.allowedOrigins.min,
  maxLength: LIMITS.allowedOrigins.max,
});
const categoryArb = fc.constantFrom(...CATEGORIES);
const statusArb = fc.constantFrom(...STATUSES);
const roleArb = fc.constantFrom(...ROLES);
const priorityArb = fc.constantFrom(...PRIORITIES);
const selectablePriorityArb = fc.constantFrom(...SELECTABLE_PRIORITIES);
const expectedVersionArb = fc.oneof(
  fc.constant(1),
  fc.constant(Number.MAX_SAFE_INTEGER),
  fc.integer({ min: 1, max: 1000 }),
);
const inviteRoleArb = fc.constantFrom(...ROLES.filter((r) => r !== "Owner"));

// ---------------------------------------------------------------------------------------------
// Request specs

const req = (invalid: fc.Arbitrary<unknown>): FieldSpec => ({ required: true, invalid });
const opt = (invalid: fc.Arbitrary<unknown>): FieldSpec => ({ required: false, invalid });

const nameField = req(invalidTrimmedTextArb(LIMITS.name.max));
const uuidField = req(invalidUuidArb);
const authorKeys = ["authorId", "author"] as const;

export const requestSpecs: readonly RequestSpec[] = [
  {
    name: "RegisterInput",
    schema: RegisterInput,
    valid: fc.record({ name: validNameArb, email: validEmailArb, password: validPasswordArb }),
    fields: { name: nameField, email: req(invalidEmailArb), password: req(invalidPasswordArb) },
  },
  {
    name: "UpdateAccountInput",
    schema: UpdateAccountInput,
    valid: fc.record({ name: validNameArb }),
    fields: { name: nameField },
  },
  {
    name: "CreateProjectInput",
    schema: CreateProjectInput,
    valid: fc.record({ name: validNameArb, baseUrl: validBaseUrlArb }),
    fields: { name: nameField, baseUrl: req(invalidBaseUrlArb) },
  },
  {
    name: "UpdateProjectInput",
    schema: UpdateProjectInput,
    valid: fc.record({
      name: validNameArb,
      baseUrl: validBaseUrlArb,
      allowedOrigins: validAllowedOriginsArb,
    }),
    fields: {
      name: nameField,
      baseUrl: req(invalidBaseUrlArb),
      allowedOrigins: req(invalidAllowedOriginsArb),
    },
  },
  {
    name: "CreateFeedbackInput",
    schema: CreateFeedbackInput,
    valid: fc
      .record({
        pageUrl: pageUrlArb,
        title: validTrimmedTextArb(LIMITS.feedbackTitle),
        body: validTrimmedTextArb(LIMITS.feedbackBody),
        category: categoryArb,
        anchor: anchorArb,
        priority: selectablePriorityArb,
        environment: fc.option(environmentArb, { nil: undefined }),
      })
      .map(({ environment, ...rest }) =>
        environment === undefined ? rest : { ...rest, environment },
      ),
    fields: {
      pageUrl: req(invalidPageUrlFieldArb),
      title: req(invalidTrimmedTextArb(LIMITS.feedbackTitle.max)),
      body: req(invalidBlankableTextArb(LIMITS.feedbackBody.max)),
      category: req(invalidEnumArb(CATEGORIES)),
      anchor: req(invalidAnchorArb),
      priority: req(invalidSelectablePriorityArb),
      environment: opt(invalidEnvironmentFieldArb),
    },
    acceptedExtraKeys: authorKeys,
  },
  {
    // Triage patch shape. Adding a content field as an "unknown key" makes a mixed body, which
    // must name that field (Req 9.11).
    name: "PatchFeedbackInput (triage)",
    schema: PatchFeedbackInput,
    valid: fc
      .record(
        { status: statusArb, priority: selectablePriorityArb, anchor: anchorArb },
        { requiredKeys: [] },
      )
      .filter((v) => Object.keys(v).length > 0),
    fields: {
      status: opt(invalidEnumArb(STATUSES)),
      priority: opt(invalidSelectablePriorityArb),
      anchor: opt(invalidAnchorArb),
    },
  },
  {
    // Content_Edit shape. Adding a triage field makes a mixed body, which must name that field.
    name: "PatchFeedbackInput (content edit)",
    schema: PatchFeedbackInput,
    valid: fc.record({
      title: validTrimmedTextArb(LIMITS.feedbackTitle),
      body: validTrimmedTextArb(LIMITS.feedbackBody),
      category: categoryArb,
      expectedVersion: expectedVersionArb,
    }),
    fields: {
      title: req(invalidTrimmedTextArb(LIMITS.feedbackTitle.max)),
      body: req(invalidBlankableTextArb(LIMITS.feedbackBody.max)),
      category: req(invalidEnumArb(CATEGORIES)),
      expectedVersion: req(invalidExpectedVersionArb),
    },
  },
  {
    name: "CreateReplyInput",
    schema: CreateReplyInput,
    valid: fc.record({ body: validTrimmedTextArb(LIMITS.replyBody) }),
    fields: { body: req(invalidTrimmedTextArb(LIMITS.replyBody.max)) },
    acceptedExtraKeys: authorKeys,
  },
  {
    name: "EditReplyInput",
    schema: EditReplyInput,
    valid: fc.record({
      body: validTrimmedTextArb(LIMITS.replyBody),
      expectedVersion: expectedVersionArb,
    }),
    fields: {
      body: req(invalidTrimmedTextArb(LIMITS.replyBody.max)),
      expectedVersion: req(invalidExpectedVersionArb),
    },
  },
  {
    name: "CreateInviteInput",
    schema: CreateInviteInput,
    valid: fc.record({ email: validEmailArb, role: inviteRoleArb }),
    fields: {
      email: req(invalidEmailArb),
      // Owner is a Role but never an Invite Role (Req 22.10).
      role: req(fc.oneof(fc.constant("Owner"), invalidEnumArb(ROLES))),
    },
  },
  {
    name: "ChangeRoleInput",
    schema: ChangeRoleInput,
    valid: fc.record({ role: roleArb }),
    fields: { role: req(invalidEnumArb(ROLES)) },
  },
  {
    name: "ComposerInputSchema",
    schema: ComposerInputSchema,
    valid: fc.record({
      title: validTrimmedTextArb(LIMITS.feedbackTitle),
      body: validTrimmedTextArb(LIMITS.feedbackBody),
      category: categoryArb,
    }),
    fields: {
      title: req(invalidTrimmedTextArb(LIMITS.feedbackTitle.max)),
      body: req(invalidBlankableTextArb(LIMITS.feedbackBody.max)),
      category: req(invalidEnumArb(CATEGORIES)),
    },
  },
  {
    name: "ProjectParams",
    schema: ProjectParams,
    valid: fc.record({ projectId: fc.uuid() }),
    fields: { projectId: uuidField },
  },
  {
    name: "FeedbackParams",
    schema: FeedbackParams,
    valid: fc.record({ projectId: fc.uuid(), feedbackId: fc.uuid() }),
    fields: { projectId: uuidField, feedbackId: uuidField },
  },
  {
    name: "ReplyItemParams",
    schema: ReplyItemParams,
    valid: fc.record({ projectId: fc.uuid(), feedbackId: fc.uuid(), replyId: fc.uuid() }),
    fields: { projectId: uuidField, feedbackId: uuidField, replyId: uuidField },
  },
  {
    name: "InviteParams",
    schema: InviteParams,
    valid: fc.record({ projectId: fc.uuid(), inviteId: fc.uuid() }),
    fields: { projectId: uuidField, inviteId: uuidField },
  },
  {
    name: "MembershipParams",
    schema: MembershipParams,
    valid: fc.record({ projectId: fc.uuid(), membershipId: fc.uuid() }),
    fields: { projectId: uuidField, membershipId: uuidField },
  },
  {
    name: "FeedbackListQuery",
    schema: FeedbackListQuery,
    valid: fc.record(
      {
        pageUrl: fc.oneof(pageUrlArb, fc.string({ maxLength: 20 })),
        status: statusArb,
        category: categoryArb,
        authorId: fc.uuid(),
        pageId: fc.uuid(),
        priority: priorityArb,
        cursor: fc.string({ maxLength: 40 }),
      },
      { requiredKeys: [] },
    ),
    fields: {
      pageUrl: opt(
        fc.oneof(
          repeatedParamArb,
          fc.string({ minLength: MAX_PAGE_URL_LENGTH + 1, maxLength: MAX_PAGE_URL_LENGTH + 20 }),
        ),
      ),
      status: opt(fc.oneof(repeatedParamArb, notInEnumArb(STATUSES))),
      category: opt(fc.oneof(repeatedParamArb, notInEnumArb(CATEGORIES))),
      authorId: opt(fc.oneof(repeatedParamArb, invalidUuidArb)),
      pageId: opt(fc.oneof(repeatedParamArb, invalidUuidArb)),
      priority: opt(fc.oneof(repeatedParamArb, notInEnumArb(PRIORITIES))),
      cursor: opt(repeatedParamArb),
    },
  },
  {
    name: "DeletedListQuery",
    schema: DeletedListQuery,
    valid: fc.record({ cursor: fc.string({ maxLength: 40 }) }, { requiredKeys: [] }),
    fields: { cursor: opt(repeatedParamArb) },
  },
];

// ---------------------------------------------------------------------------------------------
// Mutations

/** Key names that are neither fields of `spec` nor keys it accepts and drops. */
const unknownKeyArb = (spec: RequestSpec): fc.Arbitrary<string> => {
  const known = new Set([...Object.keys(spec.fields), ...(spec.acceptedExtraKeys ?? [])]);
  return fc
    .oneof(
      fc.string({ minLength: 1, maxLength: 16 }),
      fc.constantFrom("id", "projectId", "role", "status", "constructor", "toString", "__proto__"),
      fc.constantFrom(...Object.keys(spec.fields)).map((k) => k.toUpperCase()),
    )
    .filter((k) => !known.has(k));
};

/** Sets `key` as an own data property, including keys such as `__proto__`. */
function withKey(base: Fields, key: string, value: unknown): Fields {
  const out: Fields = { ...base };
  Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
  return out;
}

/** A valid object of `spec` with exactly one mutation applied. */
export const mutationArb = (spec: RequestSpec): fc.Arbitrary<Mutation> => {
  const names = Object.keys(spec.fields);
  const required = names.filter((n) => spec.fields[n]?.required);

  const invalid = fc.constantFrom(...names).chain((field) =>
    fc
      .tuple(spec.valid, (spec.fields[field] as FieldSpec).invalid)
      .map(([valid, value]): Mutation => ({
        kind: "invalid",
        field,
        input: withKey(valid, field, value),
      })),
  );
  const extra = fc
    .tuple(spec.valid, unknownKeyArb(spec), fc.oneof(nonStringArb, fc.string({ maxLength: 8 })))
    .map(([valid, field, value]): Mutation => ({
      kind: "extra",
      field,
      input: withKey(valid, field, value),
    }));

  if (required.length === 0) return fc.oneof(invalid, extra);
  const remove = fc
    .tuple(spec.valid, fc.constantFrom(...required))
    .map(([valid, field]): Mutation => {
      const { [field]: _removed, ...rest } = valid;
      return { kind: "remove", field, input: rest };
    });
  return fc.oneof(remove, invalid, extra);
};
