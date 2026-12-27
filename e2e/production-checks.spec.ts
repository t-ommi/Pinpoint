// Production checks (Req 34.13): the Dashboard, the API and `widget.js` are served over HTTPS;
// Widget routes echo the Demo_Site origin in `Access-Control-Allow-Origin` and omit it for a
// foreign origin; the Session cookie is `Secure` and `HttpOnly`.
//
// The suite reads its targets from E2E_APP_URL and E2E_DEMO_URL only; no domain is written here.
// Run these checks alone with `pnpm test:e2e --grep @production`.
//
// Local runs (http) still check the CORS echo and the `HttpOnly` and `SameSite` cookie
// attributes. The HTTPS checks and the `Secure` attribute need https on both URLs, so they are
// skipped locally and run against the deployment.
import { randomUUID } from "node:crypto";
import { e2eUrls } from "../playwright.config";
import { ApiClient, expect, test } from "./support/fixtures";

const isHttps = (url: string) => new URL(url).protocol === "https:";
const deployed = isHttps(e2eUrls.appUrl) && isHttps(e2eUrls.demoUrl);
const NOT_DEPLOYED =
  "Production-only: needs https E2E_APP_URL and E2E_DEMO_URL (run against the deployment).";

const appOrigin = new URL(e2eUrls.appUrl).origin;
const demoOrigin = new URL(e2eUrls.demoUrl).origin;
/** An origin that is in no Project's Allowed_Origins (`.example` is reserved, RFC 2606). */
const FOREIGN_ORIGIN = "https://foreign.example";

/** Session cookie names set by Auth.js, plain or `__Secure-`, possibly chunked. */
const SESSION_COOKIE = /^(__Secure-)?authjs\.session-token(\.\d+)?$/;

test.describe("production checks", { tag: "@production" }, () => {
  test("the Dashboard, the API and widget.js are served over HTTPS without redirects", async ({
    request,
  }) => {
    test.skip(!deployed, NOT_DEPLOYED);

    const checks = [
      { label: "Dashboard", path: "/login", status: 200 },
      // A signed-out API call: 401, but still answered over https (Req 6.10).
      { label: "API", path: `/api/projects/${randomUUID()}/me`, status: 401 },
      { label: "widget.js", path: "/widget.js", status: 200 },
    ];
    for (const { label, path, status } of checks) {
      const res = await request.get(path, { maxRedirects: 0 });
      expect(res.status(), `${label} status`).toBe(status);
      const url = new URL(res.url());
      expect(url.protocol, `${label} protocol`).toBe("https:");
      expect(url.origin, `${label} origin`).toBe(appOrigin);
      // Vercel normally sends HSTS on its domains; it is reported, not required.
      expect
        .soft(res.headers()["strict-transport-security"], `${label} Strict-Transport-Security`)
        .toBeTruthy();
    }

    // The Demo_Site loads widget.js from the Pinpoint_App over https.
    const html = await (await request.get(e2eUrls.demoUrl)).text();
    const snippet = /<script\b[^>]*\bdata-project-id=[^>]*>/i.exec(html)?.[0] ?? "";
    const src = /\bsrc="([^"]+)"/i.exec(snippet)?.[1];
    expect(src, "Demo_Site Widget_Snippet src").toBeDefined();
    const widgetUrl = new URL(src ?? "", e2eUrls.demoUrl);
    expect(widgetUrl.protocol).toBe("https:");
    expect(widgetUrl.origin).toBe(appOrigin);
  });

  test("Widget routes echo the Demo_Site origin and omit ACAO for a foreign origin", async ({
    request,
    owner,
    createDemoProject,
  }) => {
    const project = await createDemoProject(owner, "cors");
    const { reviewToken } = await owner.api.reviewToken(project.id);
    const path = `/api/projects/${project.id}/feedback`;
    const params = { pageUrl: e2eUrls.demoUrl };

    const preflight = (origin: string) =>
      request.fetch(path, {
        method: "OPTIONS",
        params,
        headers: {
          Origin: origin,
          "Access-Control-Request-Method": "GET",
          "Access-Control-Request-Headers": "authorization",
        },
      });
    const get = (origin: string) =>
      request.get(path, {
        params,
        headers: { Origin: origin, Authorization: `Bearer ${reviewToken}` },
      });

    // Demo_Site origin: the preflight and the real request echo it exactly (Req 9.3, 9.6).
    const allowedPreflight = await preflight(demoOrigin);
    expect(allowedPreflight.status()).toBe(204);
    const allowedPreflightHeaders = allowedPreflight.headers();
    expect(allowedPreflightHeaders["access-control-allow-origin"]).toBe(demoOrigin);
    expect(allowedPreflightHeaders["access-control-allow-methods"]).toContain("GET");
    expect(allowedPreflightHeaders["access-control-allow-headers"]?.toLowerCase()).toContain(
      "authorization",
    );
    expect(allowedPreflightHeaders["access-control-allow-credentials"]).toBeUndefined();

    const allowedGet = await get(demoOrigin);
    expect(allowedGet.status()).toBe(200);
    const allowedGetHeaders = allowedGet.headers();
    expect(allowedGetHeaders["access-control-allow-origin"]).toBe(demoOrigin);
    expect(allowedGetHeaders["vary"]?.toLowerCase()).toContain("origin");
    expect(allowedGetHeaders["access-control-allow-credentials"]).toBeUndefined();
    expect(((await allowedGet.json()) as { items: unknown[] }).items).toEqual([]);

    // Foreign origin: no ACAO on the preflight or on the rejected request (Req 9.4, 9.7).
    const foreignPreflight = await preflight(FOREIGN_ORIGIN);
    expect(foreignPreflight.status()).toBe(204);
    expect(foreignPreflight.headers()["access-control-allow-origin"]).toBeUndefined();
    expect(foreignPreflight.headers()["access-control-allow-methods"]).toBeUndefined();

    const foreignGet = await get(FOREIGN_ORIGIN);
    expect(foreignGet.status()).toBe(403);
    expect(foreignGet.headers()["access-control-allow-origin"]).toBeUndefined();
  });

  test("the Session cookie is HttpOnly and SameSite, and Secure over https", async ({ owner }) => {
    const api = await ApiClient.signIn(owner.account.email, owner.account.password);
    try {
      const { cookies } = await api.storageState();
      const session = cookies.filter((c) => SESSION_COOKIE.test(c.name));
      expect(session.length).toBeGreaterThan(0);
      for (const cookie of session) {
        expect(cookie.httpOnly, `${cookie.name} HttpOnly`).toBe(true);
        expect(["Lax", "Strict"], `${cookie.name} SameSite`).toContain(cookie.sameSite);
        expect(cookie.path).toBe("/");
        if (deployed) {
          expect(cookie.secure, `${cookie.name} Secure`).toBe(true);
          expect(cookie.name.startsWith("__Secure-"), `${cookie.name} prefix`).toBe(true);
        }
      }
    } finally {
      await api.dispose();
    }
    if (!deployed) {
      test.info().annotations.push({
        type: "skip",
        description: `Secure attribute not checked. ${NOT_DEPLOYED}`,
      });
    }
  });
});
