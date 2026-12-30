// Route inventory audit (Req 31.1, 31.2, 31.3, 31.7, 31.8). Imports every route file under
// `app/api` and checks that each exported handler was built by `defineRoute` or
// `definePreflight`, so every request gets the 64 KB body cap, Zod validation, X-Request-Id and
// the generic 500. The one exception is the Auth.js catch-all, whose handlers come from
// `NextAuth()`. Importing the modules reads no environment and opens no database connection:
// the Prisma client and Auth.js config load lazily on the first request.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as shared from "@pinpoint/shared";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { pipelineRouteInfo } from "./http";
import { CreateFeedbackBody, PatchFeedbackBody } from "./services/feedback";

const apiDir = fileURLToPath(new URL("../../app/api", import.meta.url));
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]);
const AUTH_JS_ROUTE = "auth/[...nextauth]";

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return routeFiles(path);
    return name === "route.ts" ? [path] : [];
  });
}

/** `projects/[projectId]/feedback` for `.../app/api/projects/[projectId]/feedback/route.ts`. */
function routeName(file: string): string {
  return relative(apiDir, file).split(sep).slice(0, -1).join("/");
}

/** Dynamic segment names, such as `projectId`, from a route name. */
function dynamicSegments(name: string): string[] {
  return [...name.matchAll(/\[([^\].]+)\]/g)].map((m) => m[1] as string);
}

const sharedSchemas = new Set<unknown>(Object.values(shared));
/**
 * Body schemas built in the server from a Shared_Package schema. `CreateFeedbackBody` is
 * `CreateFeedbackInput` with the Anchor left to the Anchor_Parser (design "Feedback create").
 * `PatchFeedbackBody` is `PatchFeedbackInput` with `area` and `group` left to their parsers
 * (annotation-tools design, "API errors added").
 */
const derivedBodySchemas = new Set<unknown>([CreateFeedbackBody, PatchFeedbackBody]);

const files = routeFiles(apiDir);

/**
 * Handlers that count toward the write rate limit (MVP Req 31.4). Feedback and Reply edit and
 * delete count too (Req 16.7).
 */
const RATE_LIMITED = new Set([
  "POST projects/[projectId]/feedback",
  "PATCH projects/[projectId]/feedback/[feedbackId]",
  "DELETE projects/[projectId]/feedback/[feedbackId]",
  "POST projects/[projectId]/feedback/[feedbackId]/replies",
  "PATCH projects/[projectId]/feedback/[feedbackId]/replies/[replyId]",
  "DELETE projects/[projectId]/feedback/[feedbackId]/replies/[replyId]",
  "POST projects/[projectId]/invites",
  "DELETE projects/[projectId]/invites/[inviteId]",
  "POST projects/[projectId]/review-token",
]);

/**
 * Widget routes: they answer preflight requests, so a Review_Token caller from the Widget reaches
 * the same handlers as a Session caller (MVP Req 9, Req 16.5). The Deleted_View is Session only.
 */
const WIDGET_ROUTES = new Set([
  "projects/[projectId]/feedback",
  "projects/[projectId]/feedback/[feedbackId]",
  "projects/[projectId]/feedback/[feedbackId]/history",
  "projects/[projectId]/feedback/[feedbackId]/replies",
  "projects/[projectId]/feedback/[feedbackId]/replies/[replyId]",
  "projects/[projectId]/feedback/[feedbackId]/replies/[replyId]/history",
  "projects/[projectId]/me",
]);

/** Exported HTTP methods of a route module other than `OPTIONS`, sorted. */
function implementedMethods(mod: Record<string, unknown>): string[] {
  return Object.keys(mod)
    .filter((key) => METHODS.has(key) && key !== "OPTIONS")
    .sort();
}

describe("API route inventory", () => {
  it("finds the route files", () => {
    expect(files.map(routeName).sort()).toEqual([
      "account",
      "auth/[...nextauth]",
      "auth/register",
      "invites/[token]",
      "invites/[token]/accept",
      "projects",
      "projects/[projectId]",
      "projects/[projectId]/archive",
      "projects/[projectId]/deleted",
      "projects/[projectId]/feedback",
      "projects/[projectId]/feedback/[feedbackId]",
      "projects/[projectId]/feedback/[feedbackId]/history",
      "projects/[projectId]/feedback/[feedbackId]/replies",
      "projects/[projectId]/feedback/[feedbackId]/replies/[replyId]",
      "projects/[projectId]/feedback/[feedbackId]/replies/[replyId]/history",
      "projects/[projectId]/invites",
      "projects/[projectId]/invites/[inviteId]",
      "projects/[projectId]/me",
      "projects/[projectId]/memberships",
      "projects/[projectId]/memberships/[membershipId]",
      "projects/[projectId]/review-token",
    ]);
  });

  it.each(files.map(routeName))(
    "%s exports only pipeline handlers with Shared_Package schemas",
    async (name) => {
      const specifier = `../../app/api/${name}/route.ts`;
      const mod = (await import(/* @vite-ignore */ specifier)) as Record<string, unknown>;
      const exported = Object.entries(mod).filter(([key]) => METHODS.has(key));
      expect(exported.length).toBeGreaterThan(0);

      if (name === AUTH_JS_ROUTE) {
        // Auth.js validates its own requests; it is the one route outside `defineRoute`.
        const { handlers } = await import("./auth");
        expect(mod.GET).toBe(handlers.GET);
        expect(mod.POST).toBe(handlers.POST);
        return;
      }

      const implemented = implementedMethods(mod);
      // Widget routes, and only those, answer preflight requests (MVP Req 9, Req 16.5).
      expect("OPTIONS" in mod, `${name} OPTIONS`).toBe(WIDGET_ROUTES.has(name));
      // A Revision is never changed or deleted through the API (Req 12.10).
      if (name.endsWith("/history")) expect(implemented).toEqual(["GET"]);

      const segments = dynamicSegments(name);
      for (const [method, handler] of exported) {
        const info = pipelineRouteInfo(handler);
        expect(info, `${method} ${name}`).toBeDefined();
        if (info === undefined || info.kind === "preflight") {
          expect(method).toBe("OPTIONS");
          // `Access-Control-Allow-Methods` lists exactly the methods the file implements.
          expect([...(info?.methods ?? [])].sort(), `${name} preflight`).toEqual(implemented);
          continue;
        }
        expect(method).not.toBe("OPTIONS");
        // Write routes count toward the write rate limit (MVP Req 31.4, Req 16.7).
        expect(info.rateLimit, `${method} ${name} rateLimit`).toBe(
          RATE_LIMITED.has(`${method} ${name}`),
        );

        // Every path parameter has a schema, and the schema comes from the Shared_Package.
        if (segments.length > 0) {
          expect(info.params, `${method} ${name} params`).toBeDefined();
          expect(sharedSchemas.has(info.params), `${method} ${name} params`).toBe(true);
          const params = info.params as z.ZodType;
          // Each id segment rejects a non-UUID, so a malformed id never reaches a query.
          for (const segment of segments.filter((s) => s.endsWith("Id"))) {
            const sample = Object.fromEntries(
              segments.map((s) => [s, s === segment ? "not-a-uuid" : crypto.randomUUID()]),
            );
            expect(params.safeParse(sample).success, `${method} ${name} ${segment}`).toBe(false);
          }
        } else {
          expect(info.params, `${method} ${name} params`).toBeUndefined();
        }
        if (info.query !== undefined) {
          expect(sharedSchemas.has(info.query), `${method} ${name} query`).toBe(true);
        }
        if (info.body !== undefined) {
          const fromShared = sharedSchemas.has(info.body) || derivedBodySchemas.has(info.body);
          expect(fromShared, `${method} ${name} body`).toBe(true);
        }
      }
    },
  );
});

// Revision writers (Req 12.1, 12.10). Revisions are append-only: the only writes are
// `revision.create` in the Feedback and Reply repos, called from the create and edit services.
const webDir = fileURLToPath(new URL("../..", import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    // The generated Prisma client defines the delegate methods; it calls none of them.
    if (statSync(path).isDirectory()) return name === "generated" ? [] : sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const sources = ["src", "app"]
  .flatMap((dir) => sourceFiles(join(webDir, dir)))
  .map((file) => ({
    file: relative(webDir, file).split(sep).join("/"),
    text: readFileSync(file, "utf8"),
  }));

/** Name of the top-level function declared last before `index` in `text`. */
function enclosingFunction(text: string, index: number): string | undefined {
  const declarations = [
    ...text.slice(0, index).matchAll(/^(?:export )?(?:async )?function (\w+)/gm),
  ];
  return declarations.at(-1)?.[1];
}

describe("Revision writers", () => {
  it("writes Revisions only with revision.create in the Feedback and Reply repos", () => {
    const writes = sources.flatMap(({ file, text }) =>
      [
        ...text.matchAll(
          /\.revision\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(/g,
        ),
      ].map((m) => `${file} ${m[1]}`),
    );
    expect(writes.sort()).toEqual([
      "src/server/services/feedback.ts create",
      "src/server/services/replies.ts create",
    ]);
  });

  it("creates Revisions only from the create and edit services", () => {
    const callers = sources.flatMap(({ file, text }) =>
      [...text.matchAll(/\.createRevision\(/g)].map(
        (m) => `${file} ${enclosingFunction(text, m.index)}`,
      ),
    );
    expect(callers.sort()).toEqual([
      "src/server/services/feedback.ts createFeedback",
      "src/server/services/feedback.ts saveContentEdit",
      "src/server/services/replies.ts createReply",
      "src/server/services/replies.ts editReply",
    ]);
  });
});
