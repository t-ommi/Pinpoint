// Feature: pinpoint-mvp, Property 3: Bounded text inputs are accepted exactly within their limits
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  type Anchor,
  ComposerInputSchema,
  CreateFeedbackInput,
  CreateProjectInput,
  CreateReplyInput,
  EmailSchema,
  FeedbackBodySchema,
  FeedbackTitleSchema,
  LIMITS,
  NameSchema,
  normalizeEmail,
  PasswordSchema,
  RegisterInput,
  ReplyBodySchema,
  UpdateAccountInput,
  UpdateProjectInput,
} from "../src/index";
import { anchorArb } from "./arbitraries/anchor";
import { boundedCandidateArb, emailCandidateArb } from "./arbitraries/text";

const NUM_RUNS = 200;

/**
 * Characters as Zod 4 counts them for string `.min` and `.max`: Unicode code points, so a
 * surrogate pair counts once and a lone surrogate counts once.
 */
const characterCount = (s: string): number => Array.from(s).length;
const MAX_EMAIL_LENGTH = 254;

/** Parses `s` in the context of a request whose other fields are valid; returns the field. */
type RequestCase = {
  request: string;
  parse: (s: string, anchor: Anchor) => { success: boolean; value?: string };
};

function field<S extends z.ZodType>(
  schema: S,
  build: (s: string, anchor: Anchor) => unknown,
  key: string,
) {
  return (s: string, anchor: Anchor) => {
    const result = schema.safeParse(build(s, anchor));
    return result.success
      ? { success: true, value: (result.data as Record<string, string>)[key] }
      : { success: false };
  };
}

const valid = {
  name: "Ada",
  email: "ada@example.com",
  password: "correct horse",
  baseUrl: "https://example.com",
  allowedOrigins: ["https://example.com"],
  pageUrl: "https://example.com/page",
  title: "Title",
  body: "Body",
  category: "Bug",
};

type FieldCase = {
  name: string;
  bounds: { min: number; max: number };
  trim: boolean;
  schema: z.ZodType<string, string>;
  requests: RequestCase[];
};

const fieldCases: FieldCase[] = [
  {
    name: "user and Project name",
    bounds: LIMITS.name,
    trim: true,
    schema: NameSchema,
    requests: [
      {
        request: "RegisterInput",
        parse: field(
          RegisterInput,
          (s) => ({ ...pick("name", "email", "password"), name: s }),
          "name",
        ),
      },
      {
        request: "UpdateAccountInput",
        parse: field(UpdateAccountInput, (s) => ({ name: s }), "name"),
      },
      {
        request: "CreateProjectInput",
        parse: field(CreateProjectInput, (s) => ({ ...pick("baseUrl"), name: s }), "name"),
      },
      {
        request: "UpdateProjectInput",
        parse: field(
          UpdateProjectInput,
          (s) => ({ ...pick("baseUrl", "allowedOrigins"), name: s }),
          "name",
        ),
      },
    ],
  },
  {
    name: "Feedback title",
    bounds: LIMITS.feedbackTitle,
    trim: true,
    schema: FeedbackTitleSchema,
    requests: [
      {
        request: "CreateFeedbackInput",
        parse: field(
          CreateFeedbackInput,
          (s, anchor) => ({
            ...pick("pageUrl", "body", "category"),
            anchor,
            priority: "Low",
            title: s,
          }),
          "title",
        ),
      },
      {
        request: "ComposerInputSchema",
        parse: field(
          ComposerInputSchema,
          (s) => ({ ...pick("body", "category"), title: s }),
          "title",
        ),
      },
    ],
  },
  {
    name: "Feedback body",
    bounds: LIMITS.feedbackBody,
    trim: true,
    schema: FeedbackBodySchema,
    requests: [
      {
        request: "CreateFeedbackInput",
        parse: field(
          CreateFeedbackInput,
          (s, anchor) => ({
            ...pick("pageUrl", "title", "category"),
            anchor,
            priority: "Low",
            body: s,
          }),
          "body",
        ),
      },
      {
        request: "ComposerInputSchema",
        parse: field(
          ComposerInputSchema,
          (s) => ({ ...pick("title", "category"), body: s }),
          "body",
        ),
      },
    ],
  },
  {
    name: "Reply body",
    bounds: LIMITS.replyBody,
    trim: true,
    schema: ReplyBodySchema,
    requests: [
      {
        request: "CreateReplyInput",
        parse: field(CreateReplyInput, (s) => ({ body: s }), "body"),
      },
    ],
  },
  {
    name: "password",
    bounds: LIMITS.password,
    trim: false,
    schema: PasswordSchema,
    requests: [
      {
        request: "RegisterInput",
        parse: field(RegisterInput, (s) => ({ ...pick("name", "email"), password: s }), "password"),
      },
    ],
  },
];

function pick<K extends keyof typeof valid>(...keys: K[]): Pick<typeof valid, K> {
  const out = {} as Pick<typeof valid, K>;
  for (const key of keys) out[key] = valid[key];
  return out;
}

describe("Property 3: bounded text inputs are accepted exactly within their limits", () => {
  for (const c of fieldCases) {
    /** **Validates: Requirements 4.1, 4.9, 4.10, 4.11, 5.1, 5.3, 16.2, 16.9, 19.2, 19.3** */
    it(`${c.name}: accepted iff ${c.trim ? "trimmed " : ""}length is in [${c.bounds.min}, ${c.bounds.max}]`, () => {
      fc.assert(
        fc.property(boundedCandidateArb(c.bounds.min, c.bounds.max), anchorArb, (s, anchor) => {
          const expected = c.trim ? s.trim() : s;
          const length = characterCount(expected);
          const within = length >= c.bounds.min && length <= c.bounds.max;

          const result = c.schema.safeParse(s);
          expect(result.success).toBe(within);
          if (result.success) expect(result.data).toBe(expected);

          for (const r of c.requests) {
            const parsed = r.parse(s, anchor);
            expect(parsed.success, r.request).toBe(within);
            if (parsed.success) expect(parsed.value, r.request).toBe(expected);
          }
        }),
        { numRuns: NUM_RUNS },
      );
    });
  }

  /** **Validates: Requirements 4.1, 4.10** */
  it(`email: a well-formed address is accepted iff its normalized length is at most ${MAX_EMAIL_LENGTH}`, () => {
    fc.assert(
      fc.property(emailCandidateArb(MAX_EMAIL_LENGTH), (s) => {
        const expected = normalizeEmail(s);
        const within = characterCount(expected) <= MAX_EMAIL_LENGTH;

        const result = EmailSchema.safeParse(s);
        expect(result.success).toBe(within);
        if (result.success) expect(result.data).toBe(expected);

        const request = RegisterInput.safeParse({ ...pick("name", "password"), email: s });
        expect(request.success).toBe(within);
        if (request.success) expect(request.data.email).toBe(expected);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
