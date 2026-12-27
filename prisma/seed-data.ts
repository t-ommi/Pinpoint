// Pure builders for the development seed (Req 3.12, 3.13).
//
// Nothing here touches the database, so the data can be unit tested. `seed.ts` writes it with
// upserts keyed by natural keys (User email, Membership (projectId, userId), Page
// (projectId, canonicalUrl)) or the fixed UUIDs below (Project, Feedback), so a second run
// creates no new rows.
import { AnchorV1Schema, normalizeEmail, normalizePageUrl, printAnchor } from "@pinpoint/shared";
import type {
  Anchor,
  CanonicalUrl,
  Category,
  Role,
  SelectablePriority,
  Status,
} from "@pinpoint/shared";
import type { Prisma } from "../apps/web/src/generated/prisma/client";
import {
  toDbCategory,
  toDbPriority,
  toDbRole,
  toDbStatus,
} from "../apps/web/src/server/enum-map";
import type { DbCategory, DbPriority, DbRole, DbStatus } from "../apps/web/src/server/enum-map";

/** Fixed ids, so upserts by id find the same rows on every run. */
export const SEED_PROJECT_ID = "5eed0000-0000-4000-8000-000000000001";
export const SEED_FEEDBACK_IDS = [
  "5eed0000-0000-4000-8000-0000000000f1",
  "5eed0000-0000-4000-8000-0000000000f2",
  "5eed0000-0000-4000-8000-0000000000f3",
] as const;

/**
 * Development-only sign-in password for every seeded User. `SEED_PASSWORD` overrides it. Only
 * the argon2id hash is stored, and the value is never logged.
 */
export const DEFAULT_DEV_PASSWORD = "pinpoint-dev-password";

export interface SeedUser {
  readonly key: "owner" | "member" | "reviewer";
  readonly name: string;
  readonly email: string;
  readonly role: Role;
}

export interface SeedMembership {
  readonly userKey: SeedUser["key"];
  readonly role: DbRole;
}

export interface SeedFeedback {
  readonly id: string;
  readonly authorKey: SeedUser["key"];
  readonly title: string;
  readonly body: string;
  readonly category: DbCategory;
  readonly status: DbStatus;
  /** Always a Selectable_Priority, never None. */
  readonly priority: DbPriority;
  readonly anchor: Prisma.InputJsonObject;
  /** Set exactly when `status` is Resolved (CHECK in the init migration, Req 20.4). */
  readonly resolvedAt: Date | null;
}

export interface SeedData {
  readonly users: readonly SeedUser[];
  readonly project: {
    readonly id: string;
    readonly name: string;
    readonly baseUrl: CanonicalUrl;
    readonly allowedOrigins: readonly string[];
    readonly ownerKey: SeedUser["key"];
  };
  readonly memberships: readonly SeedMembership[];
  readonly page: { readonly canonicalUrl: CanonicalUrl; readonly title: string };
  readonly feedback: readonly SeedFeedback[];
}

/** One User per Role, on the reserved `example.test` domain. */
export const SEED_USERS: readonly SeedUser[] = [
  {
    key: "owner",
    name: "Olivia Owner",
    email: normalizeEmail("owner@example.test"),
    role: "Owner",
  },
  {
    key: "member",
    name: "Milo Member",
    email: normalizeEmail("member@example.test"),
    role: "Member",
  },
  {
    key: "reviewer",
    name: "Riley Reviewer",
    email: normalizeEmail("reviewer@example.test"),
    role: "Reviewer",
  },
];

/** Validates the Anchor v1 and returns it in printed key order as a JSON column value. */
function anchorJson(anchor: Anchor): Prisma.InputJsonObject {
  const valid = AnchorV1Schema.parse(anchor);
  return JSON.parse(printAnchor(valid)) as Prisma.InputJsonObject;
}

interface FeedbackSpec {
  readonly authorKey: SeedUser["key"];
  readonly title: string;
  readonly body: string;
  readonly category: Category;
  readonly status: Status;
  readonly priority: SelectablePriority;
  readonly anchor: Anchor;
}

const FEEDBACK_SPECS: readonly FeedbackSpec[] = [
  {
    authorKey: "reviewer",
    title: "Call to action is hard to read",
    body: "The button text has low contrast against the hero background.",
    category: "Design",
    status: "Open",
    priority: "High",
    anchor: {
      version: 1,
      tagName: "a",
      selector: 'a[data-review-id="hero-cta"]',
      stableAttributes: { "data-review-id": "hero-cta" },
      ariaLabel: null,
      textExcerpt: "Meet the team",
      relativeX: 0.5,
      relativeY: 0.5,
      viewportWidth: 1280,
      viewportHeight: 800,
    },
  },
  {
    authorKey: "member",
    title: "Headline wording",
    body: "Consider a headline that names the services offered.",
    category: "Content",
    status: "Open",
    priority: "Low",
    anchor: {
      version: 1,
      tagName: "h1",
      selector: "main > section.hero > h1",
      stableAttributes: {},
      ariaLabel: null,
      textExcerpt: "Design that ships on time",
      relativeX: 0.25,
      relativeY: 0.4,
      viewportWidth: 1280,
      viewportHeight: 800,
    },
  },
  {
    authorKey: "reviewer",
    title: "Contact heading spacing",
    body: "The contact heading sits too close to the services section.",
    category: "Design",
    status: "Resolved",
    priority: "Medium",
    anchor: {
      version: 1,
      tagName: "h2",
      selector: "#contact-heading",
      stableAttributes: { id: "contact-heading" },
      ariaLabel: null,
      textExcerpt: "Get in touch",
      relativeX: 0.1,
      relativeY: 0.6,
      viewportWidth: 1280,
      viewportHeight: 800,
    },
  },
];

/**
 * Builds the seed rows for the Demo_Site at `demoUrl`. Throws when `demoUrl` is not an absolute
 * http(s) URL. `now` is the `resolvedAt` for Resolved items.
 */
export function buildSeedData(demoUrl: string, now: Date): SeedData {
  const normalized = normalizePageUrl(demoUrl);
  if (!normalized.ok) {
    throw new Error(`DEMO_URL is not a valid page URL (${normalized.error.reason})`);
  }
  const baseUrl = normalized.value;
  return {
    users: SEED_USERS,
    project: {
      id: SEED_PROJECT_ID,
      name: "Northwind Studio",
      baseUrl,
      allowedOrigins: [],
      ownerKey: "owner",
    },
    memberships: SEED_USERS.map((user) => ({ userKey: user.key, role: toDbRole(user.role) })),
    page: { canonicalUrl: baseUrl, title: "Northwind Studio" },
    feedback: FEEDBACK_SPECS.map((spec, index) => ({
      id: SEED_FEEDBACK_IDS[index] as string,
      authorKey: spec.authorKey,
      title: spec.title,
      body: spec.body,
      category: toDbCategory(spec.category),
      status: toDbStatus(spec.status),
      priority: toDbPriority(spec.priority),
      anchor: anchorJson(spec.anchor),
      resolvedAt: spec.status === "Resolved" ? now : null,
    })),
  };
}
