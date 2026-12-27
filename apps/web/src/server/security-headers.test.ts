import { describe, expect, it } from "vitest";
import { appContentSecurityPolicy, securityHeaderRules } from "./security-headers";

const PROD = { NODE_ENV: "production", APP_URL: "https://app.example.test" };

/** Headers that apply to `path`, for the two source patterns this module uses. */
function headersFor(env: Record<string, string | undefined>, path: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const rule of securityHeaderRules(env)) {
    const applies = rule.source === "/:path*" || rule.source === path;
    if (applies) for (const { key, value } of rule.headers) result.set(key.toLowerCase(), value);
  }
  return result;
}

describe("securityHeaderRules", () => {
  it("only uses source patterns the test matcher understands", () => {
    for (const rule of securityHeaderRules(PROD)) {
      expect(["/:path*", "/widget.js"]).toContain(rule.source);
    }
  });

  it.each(["/projects", "/projects/p1/review", "/login", "/api/projects", "/widget-auth"])(
    "sends frame-ancestors 'none', frame-src and nosniff on %s",
    (path) => {
      const headers = headersFor(PROD, path);
      const csp = headers.get("content-security-policy") ?? "";
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toMatch(/frame-src https:/);
      expect(headers.get("x-content-type-options")).toBe("nosniff");
      expect(headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    },
  );

  it("never sends Cross-Origin-Opener-Policy, so the /widget-auth popup keeps window.opener", () => {
    for (const env of [PROD, { NODE_ENV: "development", APP_URL: "http://localhost:3000" }]) {
      const keys = securityHeaderRules(env).flatMap((r) => r.headers.map((h) => h.key));
      expect(keys.map((k) => k.toLowerCase())).not.toContain("cross-origin-opener-policy");
      expect(headersFor(env, "/widget-auth").has("cross-origin-opener-policy")).toBe(false);
    }
  });

  it("lets other sites load /widget.js and caches it briefly", () => {
    const headers = headersFor(PROD, "/widget.js");
    expect(headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(headers.get("cache-control")).toBe("public, max-age=300, must-revalidate");
    expect(headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("sends no Cross-Origin-Embedder-Policy on widget.js", () => {
    const headers = headersFor(PROD, "/widget.js");
    expect(headers.has("cross-origin-embedder-policy")).toBe(false);
  });
});

describe("appContentSecurityPolicy", () => {
  it("allows only https frames for a production App on a public host", () => {
    expect(appContentSecurityPolicy({ nodeEnv: "production", appUrl: PROD.APP_URL })).toBe(
      "frame-ancestors 'none'; frame-src https:",
    );
  });

  it("adds loopback frame sources in development", () => {
    const csp = appContentSecurityPolicy({ nodeEnv: "development", appUrl: PROD.APP_URL });
    expect(csp).toBe(
      "frame-ancestors 'none'; frame-src https: http://localhost:* http://127.0.0.1:*",
    );
  });

  it("adds loopback frame sources for a production build served from localhost", () => {
    const csp = appContentSecurityPolicy({
      nodeEnv: "production",
      appUrl: "http://localhost:3000",
    });
    expect(csp).toContain("http://localhost:*");
  });
});
