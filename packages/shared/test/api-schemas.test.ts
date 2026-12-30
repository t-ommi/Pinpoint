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
  DeletedListQuery,
  EditReplyInput,
  type EnvironmentSnapshot,
  FeedbackListQuery,
  fieldErrors,
  isContentEdit,
  PatchFeedbackInput,
  RegisterInput,
  ReplyItemParams,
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
  priority: "High",
};

const environment: EnvironmentSnapshot = {
  version: 1,
  browserName: "Chrome",
  browserVersion: "126.0.6478.61",
  osName: "Windows",
  osVersion: "10.0",
  userAgent: "Mozilla/5.0",
  viewportWidth: 1280,
  viewportHeight: 720,
  screenWidth: 1920,
  screenHeight: 1080,
  devicePixelRatio: 1.5,
  scrollX: 0,
  scrollY: 640,
  language: "en-GB",
  timeZone: "Europe/London",
  colorScheme: "dark",
  touchSupport: false,
};

const contentEdit = {
  title: " New title ",
  body: "New body",
  category: "Design",
  expectedVersion: 3,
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
  it("requires a Selectable_Priority", () => {
    const { priority: _priority, ...withoutPriority } = feedback;
    expect(errorFields(CreateFeedbackInput, withoutPriority)).toEqual(["priority"]);
    for (const priority of ["None", "high", "Critical", 3]) {
      expect(errorFields(CreateFeedbackInput, { ...feedback, priority })).toEqual(["priority"]);
    }
  });
  it("accepts an optional Environment_Snapshot and names an invalid one", () => {
    expect(CreateFeedbackInput.parse({ ...feedback, environment }).environment).toEqual(
      environment,
    );
    expect("environment" in CreateFeedbackInput.parse(feedback)).toBe(false);
    for (const bad of [null, "x", { ...environment, version: 2 }, { ...environment, extra: 1 }]) {
      expect(errorFields(CreateFeedbackInput, { ...feedback, environment: bad })).toEqual([
        "environment",
      ]);
    }
  });
});

describe("PatchFeedbackInput", () => {
  it("accepts any non-empty subset of status, priority and anchor", () => {
    expect(PatchFeedbackInput.parse({ status: "In progress" })).toEqual({ status: "In progress" });
    expect(PatchFeedbackInput.parse({ anchor })).toEqual({ anchor });
    const triage = PatchFeedbackInput.parse({ status: "Open", priority: "Urgent" });
    expect(triage).toEqual({ status: "Open", priority: "Urgent" });
    expect(isContentEdit(triage)).toBe(false);
  });
  it("rejects an empty body and invalid Status and Priority values", () => {
    expect(errorFields(PatchFeedbackInput, {})).toEqual(["status", "priority", "anchor"]);
    expect(errorFields(PatchFeedbackInput, { status: "open" })).toEqual(["status"]);
    expect(errorFields(PatchFeedbackInput, { priority: "None" })).toEqual(["priority"]);
  });
  it("accepts a complete Content_Edit and trims its text", () => {
    const parsed = PatchFeedbackInput.parse(contentEdit);
    expect(parsed).toEqual({ ...contentEdit, title: "New title" });
    expect(isContentEdit(parsed)).toBe(true);
  });
  it("names missing and invalid Content_Edit fields", () => {
    const { expectedVersion: _v, ...withoutVersion } = contentEdit;
    expect(errorFields(PatchFeedbackInput, withoutVersion)).toEqual(["expectedVersion"]);
    expect(errorFields(PatchFeedbackInput, { title: "Only a title" }).sort()).toEqual([
      "body",
      "category",
      "expectedVersion",
    ]);
    for (const expectedVersion of [0, -1, 1.5, "3"]) {
      expect(errorFields(PatchFeedbackInput, { ...contentEdit, expectedVersion })).toEqual([
        "expectedVersion",
      ]);
    }
  });
  it("names every field of a body that mixes content and triage fields", () => {
    expect(
      errorFields(PatchFeedbackInput, { ...contentEdit, status: "Open", priority: "Low" }).sort(),
    ).toEqual(["body", "category", "expectedVersion", "priority", "status", "title"]);
    expect(errorFields(PatchFeedbackInput, { status: "Open", title: "x" }).sort()).toEqual([
      "body",
      "category",
      "expectedVersion",
      "status",
      "title",
    ]);
  });
  it("rejects an environment field in either shape", () => {
    expect(errorFields(PatchFeedbackInput, { status: "Open", environment })).toEqual([
      "environment",
    ]);
    expect(errorFields(PatchFeedbackInput, { ...contentEdit, environment })).toEqual([
      "environment",
    ]);
    expect(errorFields(PatchFeedbackInput, { environment })).toContain("environment");
  });
  it("reports a non-object body as the root", () => {
    expect(errorFields(PatchFeedbackInput, null)).toEqual(["body"]);
  });
});

describe("CreateReplyInput", () => {
  it("trims, bounds the body and drops author fields", () => {
    expect(CreateReplyInput.parse({ body: " ok ", authorId: uuid })).toEqual({ body: "ok" });
    expect(errorFields(CreateReplyInput, { body: "   " })).toEqual(["body"]);
    expect(errorFields(CreateReplyInput, { body: "a".repeat(5001) })).toEqual(["body"]);
  });
});

describe("EditReplyInput and ReplyItemParams", () => {
  it("requires a trimmed body and a positive expectedVersion", () => {
    expect(EditReplyInput.parse({ body: " ok ", expectedVersion: 1 })).toEqual({
      body: "ok",
      expectedVersion: 1,
    });
    expect(errorFields(EditReplyInput, { body: "ok" })).toEqual(["expectedVersion"]);
    expect(errorFields(EditReplyInput, { body: " ", expectedVersion: 0 })).toEqual([
      "body",
      "expectedVersion",
    ]);
  });
  it("requires three UUIDs in the path", () => {
    const params = { projectId: uuid, feedbackId: uuid, replyId: uuid };
    expect(ReplyItemParams.parse(params)).toEqual(params);
    expect(errorFields(ReplyItemParams, { ...params, replyId: "x" })).toEqual(["replyId"]);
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
  it("accepts every Priority, including None, as a filter", () => {
    for (const priority of ["None", "Low", "Medium", "High", "Urgent"]) {
      const result = parse(`priority=${priority}&status=Open`);
      expect(result.success && result.data).toEqual({ priority, status: "Open" });
    }
  });
  it("names a repeated or unknown Priority", () => {
    for (const query of ["priority=Low&priority=High", "priority=urgent", "priority="]) {
      const result = parse(query);
      expect(result.success).toBe(false);
      if (!result.success) expect(fieldErrors(result.error, "query")).toEqual(["priority"]);
    }
  });
});

describe("DeletedListQuery", () => {
  it("accepts an optional cursor only", () => {
    expect(DeletedListQuery.parse({})).toEqual({});
    expect(DeletedListQuery.parse({ cursor: "abc" })).toEqual({ cursor: "abc" });
    const result = DeletedListQuery.safeParse({ cursor: ["a", "b"], page: "2" });
    expect(result.success).toBe(false);
    if (!result.success)
      expect(fieldErrors(result.error, "query").sort()).toEqual(["cursor", "page"]);
  });
});
