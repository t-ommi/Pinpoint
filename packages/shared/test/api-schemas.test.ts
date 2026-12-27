import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  type Anchor,
  ChangeRoleInput,
  ComposerInputSchema,
  CreateFeedbackInput,
  CreateInviteInput,
  CreateProjectInput,
  CreateReplyInput,
  FeedbackListQuery,
  fieldErrors,
  PatchFeedbackInput,
  RegisterInput,
  searchParamsToRecord,
  UpdateProjectInput,
} from "../src/index";

const anchor: Anchor = {
  version: 1,
  tagName: "button",
  selector: "main > button:nth-of-type(1)",
  stableAttributes: { id: "cta" },
  ariaLabel: null,
  textExcerpt: "Get started",
  relativeX: 0.5,
  relativeY: 0.5,
  viewportWidth: 1280,
  viewportHeight: 720,
};

const feedback = {
  pageUrl: "https://example.test/a?b=1",
  title: "  Button overlaps  ",
  body: "  It covers the footer. ",
  category: "Bug",
  anchor,
};

const uuid = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";

function errorFields(schema: z.ZodType, input: unknown): string[] {
  const result = schema.safeParse(input);
  if (result.success) throw new Error("expected validation to fail");
  return fieldErrors(result.error);
}

describe("RegisterInput", () => {
  it("trims the name and normalizes the email but not the password", () => {
    expect(
      RegisterInput.parse({ name: " Ann ", email: " A@B.co ", password: " secret1 " }),
    ).toEqual({ name: "Ann", email: "a@b.co", password: " secret1 " });
  });
  it("names each invalid field", () => {
    expect(errorFields(RegisterInput, { name: "  ", email: "a@@b", password: "short" })).toEqual([
      "name",
      "email",
      "password",
    ]);
  });
});

describe("Project inputs", () => {
  it("requires an absolute http(s) Base_URL", () => {
    expect(CreateProjectInput.safeParse({ name: "Site", baseUrl: "https://x.test" }).success).toBe(
      true,
    );
    for (const baseUrl of ["/relative", "ftp://x.test", `https://x.test/${"a".repeat(2040)}`]) {
      expect(errorFields(CreateProjectInput, { name: "Site", baseUrl })).toEqual(["baseUrl"]);
    }
  });
  it("normalizes and deduplicates Allowed_Origins", () => {
    const parsed = UpdateProjectInput.parse({
      name: "Site",
      baseUrl: "https://x.test",
      allowedOrigins: ["HTTPS://X.test:443/", "https://x.test", "http://localhost:3000"],
    });
    expect(parsed.allowedOrigins).toEqual(["https://x.test", "http://localhost:3000"]);
  });
  it("rejects bad origins and bad counts", () => {
    const base = { name: "Site", baseUrl: "https://x.test" };
    for (const allowedOrigins of [[], ["https://x.test/path"], ["https://*.x.test"]]) {
      expect(errorFields(UpdateProjectInput, { ...base, allowedOrigins })).toEqual([
        "allowedOrigins",
      ]);
    }
    const many = Array.from({ length: 21 }, (_, i) => `https://h${i}.test`);
    expect(errorFields(UpdateProjectInput, { ...base, allowedOrigins: many })).toEqual([
      "allowedOrigins",
    ]);
  });
});

describe("CreateFeedbackInput", () => {
  it("trims text and parses the Anchor", () => {
    const parsed = CreateFeedbackInput.parse(feedback);
    expect(parsed).toEqual({
      ...feedback,
      title: "Button overlaps",
      body: "It covers the footer.",
    });
  });
  it("accepts and drops author fields", () => {
    const parsed = CreateFeedbackInput.parse({ ...feedback, authorId: uuid, author: { id: uuid } });
    expect("authorId" in parsed).toBe(false);
    expect("author" in parsed).toBe(false);
  });
  it("names unknown keys, missing fields and invalid Anchors", () => {
    expect(errorFields(CreateFeedbackInput, { ...feedback, extra: 1 })).toEqual(["extra"]);
    const { anchor: _anchor, ...withoutAnchor } = feedback;
    expect(errorFields(CreateFeedbackInput, withoutAnchor)).toEqual(["anchor"]);
    expect(errorFields(CreateFeedbackInput, { ...feedback, anchor: { version: 2 } })).toEqual([
      "anchor",
    ]);
    expect(errorFields(CreateFeedbackInput, { ...feedback, category: "Typo" })).toEqual([
      "category",
    ]);
  });
  it("reports a non-object body as the root", () => {
    expect(errorFields(CreateFeedbackInput, [])).toEqual(["body"]);
  });
});

describe("PatchFeedbackInput", () => {
  it("accepts status, anchor or both", () => {
    expect(PatchFeedbackInput.parse({ status: "In progress" })).toEqual({ status: "In progress" });
    expect(PatchFeedbackInput.parse({ anchor })).toEqual({ anchor });
  });
  it("rejects an empty body and invalid Status values", () => {
    expect(errorFields(PatchFeedbackInput, {})).toEqual(["status", "anchor"]);
    expect(errorFields(PatchFeedbackInput, { status: "open" })).toEqual(["status"]);
  });
});

describe("CreateReplyInput", () => {
  it("trims, bounds the body and drops author fields", () => {
    expect(CreateReplyInput.parse({ body: " ok ", authorId: uuid })).toEqual({ body: "ok" });
    expect(errorFields(CreateReplyInput, { body: "   " })).toEqual(["body"]);
    expect(errorFields(CreateReplyInput, { body: "a".repeat(5001) })).toEqual(["body"]);
  });
});

describe("Invite and Role inputs", () => {
  it("rejects an Owner invite", () => {
    expect(CreateInviteInput.parse({ email: "X@y.z", role: "Reviewer" })).toEqual({
      email: "x@y.z",
      role: "Reviewer",
    });
    expect(errorFields(CreateInviteInput, { email: "x@y.z", role: "Owner" })).toEqual(["role"]);
  });
  it("accepts only known Roles on change", () => {
    expect(ChangeRoleInput.safeParse({ role: "Owner" }).success).toBe(true);
    expect(errorFields(ChangeRoleInput, { role: "Admin" })).toEqual(["role"]);
  });
});

describe("ComposerInputSchema", () => {
  it("applies the title and body limits", () => {
    expect(
      errorFields(ComposerInputSchema, { title: "a".repeat(121), body: "", category: "Other" }),
    ).toEqual(["title"]);
    expect(
      errorFields(ComposerInputSchema, { title: "a", body: "b".repeat(5001), category: "Other" }),
    ).toEqual(["body"]);
  });
  it("accepts an empty body", () => {
    expect(ComposerInputSchema.safeParse({ title: "a", body: "", category: "Other" }).success).toBe(
      true,
    );
  });
});

describe("FeedbackListQuery", () => {
  const parse = (query: string) =>
    FeedbackListQuery.safeParse(searchParamsToRecord(new URLSearchParams(query)));

  it("accepts single filters", () => {
    const result = parse(`status=In+progress&category=Bug&authorId=${uuid}&cursor=abc`);
    expect(result.success && result.data).toEqual({
      status: "In progress",
      category: "Bug",
      authorId: uuid,
      cursor: "abc",
    });
  });
  it("names repeated, invalid and unknown parameters", () => {
    const result = parse("status=Open&status=Resolved&pageId=nope&category=Typo&sort=asc");
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(fieldErrors(result.error, "query").sort()).toEqual([
        "category",
        "pageId",
        "sort",
        "status",
      ]);
    }
  });
});
